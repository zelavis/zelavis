import { randomBytes } from "node:crypto";
import { chmod, chown, cp, mkdir, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { userInfo } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { Deferred, Duration, Effect, Fiber, PubSub } from "effect";
import {
  PlanHost, RecipeError, listSetupValues, makePlanController, parseRecipeManifest, setupSecrets,
  type PlanController, type PlanHostApi, type RecipeContext, type RecipeManifest,
} from "../core/recipe/index.js";
import { evaluate, integration, unwrapFailure, type EffectOperations } from "../core/runtime/effect-boundary.js";
import { objectFields, optional, recordOf, arrayOf, isString, isFiniteNumber, isBoolean, isUnknown, parseJson } from "../core/json-validation.js";
import type { ZelavisAgentProcessRunner } from "../core/agent/process-command.js";
import { createLocalAgentProcessRunner } from "./_agent-process-runner.js";
import { loopbackPortAccepts } from "./_loopback-probe.js";
import { ZelavisProjectRuntimeError } from "../project.js";
import type { ZelavisProjectLogEntry, ZelavisProjectRecipeLock, ZelavisProjectRecord, ZelavisProjectRuntimeDriver, ZelavisProjectRuntimeUpdate } from "../project.js";
import { defineEffectProjectRuntime } from "./project-runtime.js";
import { makeAgentPlanHost } from "./_plan-host.js";
import { RequirementUnavailable, resolveRequirementCommands } from "./_recipe-requirements.js";
import { runRecipePhase, type RecipePhaseName } from "./_recipe-phase.js";
import { adoptionPending, applyAdoption, commitAdoption, detectAdoption, revertAdoption, type AdoptedValues } from "./_recipe-adoption.js";
import { relocateDirectories } from "./_recipe-relocation.js";
import { acquireRuntimes, pruneRuntimeStore, runtimePlatform } from "./_recipe-runtimes.js";
import { clearPlanState, readPlanState, writePlanState } from "./_recipe-plan-state.js";
import { UpgradeKit, type UpgradeKitApi, applyRecipeUpdate, prepareRecipeUpdate, recoverRecipeUpdate, settleRecipeUpdate } from "./_recipe-upgrade.js";
import { preparedProjectRecord } from "./_project-record-validation.js";

/**
 * A Project runtime driven by a recipe's phases.
 *
 * The recipe says what to install and what to run (`defineRecipe`); this driver owns everything
 * about a host: where a Project's files, secrets and sockets live, which executables exist, the
 * ports it may use, the OS account its processes run as, running each phase in a process of its
 * own, supervising the process plan `start` returns, and taking such processes back after the
 * Platform restarts. A recipe therefore carries no process management, no privilege handling and
 * no knowledge of Debian versus macOS.
 *
 * Layout under `<directory>/<project id>`:
 * - `app/`: the application. Its named directories (`site`, `db`) live here under every contract.
 * - The recipe's root, where it writes the files the Platform runs the application with (server
 *   configuration, pid files, logs, temporary space): `app/` itself under manifest contract 1, and
 *   `.zelavis/server/` under contract 2, so that nothing Zelavis writes lands among the application's files.
 * - `.zelavis/secrets/`: generated credentials, outside both so no recipe path reaches them.
 * - `.zelavis/recipe-state.json`: ports, socket identity, resolved executables, install progress.
 * - `project.json`: the descriptor other parts of the Platform read.
 * Unix sockets live in a short directory beside `directory` on Linux, because separate systemd
 * units have separate private temp directories and a socket path has a length limit.
 *
 * Install runs once per Project (progress is recorded only when it completes, so an interrupted
 * install runs again from the start and the recipe's install must be able to resume).
 */

export interface RecipeProjectRuntimeOptions {
  /** The driver's name, shown in capabilities and logs. */
  readonly name: string;
  readonly description: string;
  /** The directory holding every Project's directory. */
  readonly directory: string;
  /** The recipe's package folder, the digest-verified frozen copy. */
  readonly packageDirectory: string;
  readonly agent: ZelavisAgentProcessRunner;
  /** Account the processes run as when the Platform is root; refused, not replaced, when it does not exist. */
  readonly user?: string;
  readonly installTimeoutMs?: number;
  /** Where the recipes' own pinned runtimes are unpacked, shared by digest; defaults beside `directory`. */
  readonly runtimeStore?: string;
  /**
   * Finding and freezing another version of this recipe, which is what upgrading a running Project
   * needs. Absent, a running Project is not upgraded in place.
   */
  readonly recipes?: {
    readonly source: (name: string, version: string) => Promise<string | undefined>;
    readonly stage: (source: string, dataDirectory: string) => Promise<{ readonly digest: string }>;
    readonly digest: (packageDirectory: string) => Promise<string>;
  };
}

interface RecipeState {
  readonly v: 1;
  readonly ports: Readonly<Record<string, number>>;
  readonly socketId: string;
  readonly commands: Readonly<Record<string, string>>;
  readonly method: string;
  readonly software: string;
  readonly installed: boolean;
  /** Digest of the frozen recipe whose install phase last completed. A different lock means install runs again. */
  readonly installedFor?: string;
  /** Where each of the recipe's named data directories is now, relative to the root (see the manifest's `directories`). */
  readonly layout?: Readonly<Record<string, string>>;
}

const stateRecord = objectFields<RecipeState>({
  v: (value): value is 1 => value === 1,
  ports: (value): value is Readonly<Record<string, number>> => value !== null && typeof value === "object" && Object.values(value).every(isFiniteNumber),
  socketId: (value): value is string => isString(value) && /^[A-Za-z0-9_-]{1,40}$/.test(value),
  commands: (value): value is Readonly<Record<string, string>> => value !== null && typeof value === "object" && Object.values(value).every(isString),
  method: isString, software: isString, installed: isBoolean, installedFor: optional(isString), layout: optional(recordOf(isString)),
});

const packageRecord = objectFields<{ zelavis?: { project?: { install?: unknown } } }>({
  zelavis: optional(objectFields<{ project?: { install?: unknown } }>({
    project: optional(objectFields<{ install?: unknown }>({ install: optional(isUnknown) })),
  })),
});

const DEFAULT_INSTALL_TIMEOUT_MS = 15 * 60_000;
const PHASE_TIMEOUT_MS = 2 * 60_000;
const LOG_LIMIT = 500;
/** How long requests already inside a Project are given to finish once its gate closes. */
const INGRESS_DRAIN_MS = 300;
const SECRET_NAME = /^[a-z][a-z0-9-]{0,63}$/;

const failure = (message: string) => new ZelavisProjectRuntimeError(message);
/** Any way a recipe, requirement or phase failed, as the one error a Project start reports. */
const asRuntimeError = (error: unknown): ZelavisProjectRuntimeError => {
  const cause = unwrapFailure(error);
  if (cause instanceof ZelavisProjectRuntimeError) return cause;
  if (cause instanceof RecipeError || cause instanceof RequirementUnavailable) return failure(cause.message);
  return failure(cause instanceof Error ? cause.message : String(cause));
};

const availablePort = () => Effect.callback<number, ZelavisProjectRuntimeError>((resume) => {
  const server = createServer();
  server.once("error", () => resume(Effect.fail(failure("Could not allocate a port for the Project."))));
  server.listen(0, "127.0.0.1", () => {
    const address = server.address();
    if (!address || typeof address === "string") { resume(Effect.fail(failure("Could not allocate a port for the Project."))); return; }
    server.close(() => resume(Effect.succeed(address.port)));
  });
  return Effect.sync(() => { if (server.listening) server.close(); });
});

const output = (executable: string, args: readonly string[]) =>
  Effect.callback<{ code: number; stdout: string }, never>((resume) => {
    const child = spawn(executable, [...args], { stdio: ["ignore", "pipe", "ignore"], shell: false });
    let stdout = "";
    let settled = false;
    child.stdout.on("data", (chunk: Buffer) => { stdout += chunk.toString("utf8"); });
    child.once("error", () => { if (!settled) { settled = true; resume(Effect.succeed({ code: 127, stdout: "" })); } });
    child.once("close", (code) => { if (!settled) { settled = true; resume(Effect.succeed({ code: code ?? 1, stdout })); } });
    return Effect.sync(() => { if (!settled) { settled = true; child.kill("SIGKILL"); } });
  });

/** The numeric id of the account the Project runs as: the configured one, or else this process's own. */
const accountId = (configured: number | undefined, own: number | undefined) => configured ?? own;

interface Account { readonly user: string; readonly group: string; readonly uid?: number; readonly gid?: number; readonly switchUser: boolean }

/** Root runs the daemons as an unprivileged account (named, or the first of the usual ones); anyone else as themselves. */
const resolveAccount = (configured: string | undefined): Effect.Effect<Account, ZelavisProjectRuntimeError> =>
  Effect.gen(function* () {
    if (process.getuid?.() !== 0) {
      const group = yield* output("id", ["-gn"]);
      return { user: userInfo().username, group: group.code === 0 && group.stdout.trim() ? group.stdout.trim() : userInfo().username, switchUser: false };
    }
    for (const name of configured ? [configured] : ["www-data", "mysql", "nobody"]) {
      const uid = yield* output("id", ["-u", name]);
      const gid = yield* output("id", ["-g", name]);
      // The group's name, not the user's: they coincide on Debian and not on macOS, and PHP-FPM wants the name.
      const group = yield* output("id", ["-gn", name]);
      if (uid.code === 0 && gid.code === 0 && group.code === 0) {
        return { user: name, group: group.stdout.trim(), uid: Number(uid.stdout.trim()), gid: Number(gid.stdout.trim()), switchUser: true };
      }
    }
    return yield* Effect.fail(failure(configured
      ? `The Project runtime is configured to run as "${configured}", but no such account exists on this host.`
      : "The Platform is running as root and found no unprivileged account to run Project daemons as (www-data, mysql or nobody). " +
        "Create one, name one with the runtime's `user` option, or run Zelavis as an ordinary user."));
  });

/**
 * Command name to absolute program for a recipe's install method: the host's for its requirements, and the
 * recipe's own pinned runtimes, fetched into the shared store when not there yet.
 */
export const recipeCommands = (method: { readonly id: string; readonly requires: readonly string[] }, parsed: RecipeManifest, runtimeStore: string) => Effect.gen(function* () {
  const requires = method.requires;
  // Programs a method does not use (a database download for the method that runs it in a container) are neither fetched nor required.
  const runtimes = (parsed.runtimes ?? []).filter((runtime) => runtime.methods === undefined || runtime.methods.includes(method.id));
  // A program the recipe brings but has no build of for this platform falls back to the host's, when it says how.
  const platform = runtimePlatform();
  const unbuilt = runtimes.filter((runtime) => (platform === undefined || runtime.downloads[platform] === undefined) && runtime.hostRequirement !== undefined);
  const fallbacks = [...new Set(unbuilt.map((runtime) => runtime.hostRequirement!))];
  const host = yield* resolveRequirementCommands([...new Set([...requires, ...fallbacks])]).pipe(Effect.mapError(asRuntimeError));
  const built = runtimes.filter((runtime) => !unbuilt.includes(runtime));
  const brought = yield* acquireRuntimes({ runtimes: built, store: runtimeStore }).pipe(Effect.mapError(asRuntimeError));
  const clash = Object.keys(brought).find((name) => name in host);
  if (clash !== undefined) return yield* Effect.fail(failure(`"${clash}" is both required from the host and brought by the recipe; a recipe takes one.`));
  return { ...host, ...brought } as Readonly<Record<string, string>>;
});

/**
 * Where a Project's recipe files are and what a phase is handed, for every Project below `projectsDirectory`: the
 * driver and a backup taken from the Project's own integration runtime build both from here, so they cannot differ.
 */
const recipeLayout = (projectsDirectory: string) => {
  const paths = (id: string) => {
    const project = join(projectsDirectory, id);
    return {
      project, app: join(project, "app"), zelavis: join(project, ".zelavis"),
      secrets: join(project, ".zelavis", "secrets"), state: join(project, ".zelavis", "recipe-state.json"),
      planState: join(project, ".zelavis", "plan-state.json"), descriptor: join(project, "project.json"),
    };
  };
  /** The recipe's root for a Project, by the contract of the recipe that runs there; see the layout above. */
  const rootOf = (id: string, parsed: Pick<RecipeManifest, "contract">) =>
    parsed.contract === 2 ? join(paths(id).zelavis, "server") : paths(id).app;
  /** The directories a recipe may write by absolute path besides its root. */
  const areasOf = (id: string, parsed: Pick<RecipeManifest, "contract">) => parsed.contract === 2 ? [paths(id).app] : [];
  /** Short and shared by every unit: separate systemd units have separate private temp directories. */
  const socketDirectory = (state: Pick<RecipeState, "socketId">) =>
    join(process.platform === "linux" ? resolve(projectsDirectory, "..", "runtime-sockets") : "/tmp", `zv-${state.socketId}`);
  /** The manifest's named directories where the Project has them now. */
  const namedDirectories = (id: string, state: RecipeState, parsed: RecipeManifest) =>
    Object.fromEntries((parsed.directories ?? []).map((directory) => [directory.name, join(paths(id).app, state.layout?.[directory.name] ?? directory.path)]));
  const context = (project: { id: string }, state: RecipeState, parsed: RecipeManifest, software: RecipeContext["software"], method: RecipeContext["method"], owner: Account): RecipeContext => ({
    projectId: project.id,
    hostname: "localhost",
    software, method, config: {}, ports: state.ports,
    directories: { root: rootOf(project.id, parsed), sockets: socketDirectory(state), named: namedDirectories(project.id, state, parsed) },
    account: {
      user: owner.user, group: owner.group, switchUser: owner.switchUser,
      ...(accountId(owner.uid, process.getuid?.()) === undefined ? {} : { uid: accountId(owner.uid, process.getuid?.()) }),
      ...(accountId(owner.gid, process.getgid?.()) === undefined ? {} : { gid: accountId(owner.gid, process.getgid?.()) }),
    },
  });
  const allowedNames = (id: string, state: RecipeState, parsed: RecipeManifest) =>
    ({ commands: Object.keys(state.commands), ports: parsed.ports.map((port) => port.name), directories: [...new Set([rootOf(id, parsed), paths(id).app, socketDirectory(state)])] });
  return { paths, rootOf, areasOf, socketDirectory, namedDirectories, context, allowedNames };
};

/** What a managed app's backup captured, written beside it as `recipe.json`. */
export interface RecipeBackupSummary {
  readonly format: "zelavis.recipe-backup.v1";
  readonly recipe: string;
  readonly software: string;
  readonly method: string;
  /** Each named directory, how the manifest says it is backed up, and where its copy is in the component. */
  readonly directories: ReadonlyArray<{ readonly name: string; readonly backup?: "files" | "recipe"; readonly captured: string | null }>;
  readonly createdAt: string;
}

/** How long the recipe's backup phase (a database dump) may take. */
const BACKUP_PHASE_TIMEOUT_MS = 6 * 60 * 60_000;

/**
 * Stage a managed app's own data for a backup into `into`: each named directory the manifest marks `files`, copied
 * as it is (`files/<name>/`), and what the recipe's `backup` phase makes of the directories it marks `recipe`
 * (`recipe/`, a database dump), run exactly as the driver runs any phase — the frozen recipe, the Project's
 * resolved programs and secrets, its account — while the app keeps serving. A directory the manifest does not mark
 * is not captured, and `recipe.json` says so. Reads the Project's files only: nothing in `app/` is written.
 */
export const stageRecipeBackup = (input: { readonly projectDirectory: string; readonly into: string; readonly user?: string }) =>
  Effect.gen(function* () {
    const projectDirectory = resolve(input.projectDirectory);
    const id = basename(projectDirectory);
    const layout = recipeLayout(dirname(projectDirectory));
    const where = layout.paths(id);
    const packageDirectory = join(where.zelavis, "recipe", "package");
    const text = yield* integration(() => readFile(join(packageDirectory, "package.json"), "utf8")).pipe(
      Effect.mapError(() => failure("The Project has no frozen recipe to back up with.")));
    const identity = yield* evaluate(() => parseJson(text, objectFields<{ name?: unknown; version?: unknown }>({ name: isUnknown, version: isUnknown }))).pipe(
      Effect.mapError(() => failure("The frozen recipe's package.json is not valid JSON.")));
    const install = yield* evaluate(() => parseJson(text, packageRecord).zelavis?.project?.install).pipe(
      Effect.mapError(() => failure("The frozen recipe's package.json is not valid JSON.")));
    if (install === undefined) return yield* Effect.fail(failure("The frozen recipe declares no zelavis.project.install."));
    const parsed = yield* evaluate(() => parseRecipeManifest(install)).pipe(Effect.mapError(asRuntimeError));
    const state = yield* integration(() => readFile(where.state, "utf8")).pipe(
      Effect.flatMap((stateText) => evaluate(() => parseJson(stateText, stateRecord))),
      Effect.mapError(() => failure(`Project "${id}" has no recipe state.`)),
    );
    if (!state.installed) return yield* Effect.fail(failure(`Project "${id}" is not installed yet, so it has nothing to back up.`));
    const named = layout.namedDirectories(id, state, parsed);
    const directories = parsed.directories ?? [];
    const captured = new Map<string, string>();
    if (directories.some((directory) => directory.backup === "recipe")) {
      const method = parsed.methods.find((candidate) => candidate.id === state.method && candidate.driver === "js");
      const software = parsed.software.find((candidate) => candidate.version === state.software);
      if (!method || method.driver !== "js" || !software) return yield* Effect.fail(failure("The recipe no longer offers this Project's install method and software version."));
      const owner = yield* resolveAccount(input.user);
      const root = layout.rootOf(id, parsed);
      const result = yield* runRecipePhase({
        phase: "backup", module: resolve(packageDirectory, method.entry), root, secretsDirectory: where.secrets,
        ...(layout.areasOf(id, parsed).length > 0 ? { areas: layout.areasOf(id, parsed) } : {}),
        commands: state.commands, context: layout.context({ id }, state, parsed, software, method, owner),
        allowed: layout.allowedNames(id, state, parsed), timeoutMs: BACKUP_PHASE_TIMEOUT_MS, progress: () => Effect.void,
        ...(owner.uid !== undefined && owner.gid !== undefined ? { uid: owner.uid, gid: owner.gid } : {}),
      }).pipe(Effect.mapError(asRuntimeError));
      if (result.phase !== "backup") return yield* Effect.fail(failure("The recipe's backup phase answered something else."));
      const staged = resolve(root, result.path);
      if (!staged.startsWith(`${resolve(root)}/`)) return yield* Effect.fail(failure("The recipe's backup lies outside its root."));
      yield* integration(() => cp(staged, join(input.into, "recipe"), { recursive: true, verbatimSymlinks: true })).pipe(Effect.mapError(asRuntimeError));
      yield* integration(() => rm(staged, { recursive: true, force: true })).pipe(Effect.mapError(asRuntimeError));
      for (const directory of directories) if (directory.backup === "recipe") captured.set(directory.name, "recipe");
    }
    for (const directory of directories) {
      if (directory.backup !== "files") continue;
      const source = named[directory.name];
      if (source === undefined) continue;
      yield* integration(() => cp(source, join(input.into, "files", directory.name), { recursive: true, verbatimSymlinks: true, errorOnExist: false, force: true }))
        .pipe(Effect.mapError(asRuntimeError));
      captured.set(directory.name, `files/${directory.name}`);
    }
    const summary: RecipeBackupSummary = {
      format: "zelavis.recipe-backup.v1",
      recipe: typeof identity.name === "string" && typeof identity.version === "string" ? `${identity.name}@${identity.version}` : "unknown",
      software: state.software, method: state.method,
      directories: directories.map((directory) => ({
        name: directory.name, ...(directory.backup === undefined ? {} : { backup: directory.backup }), captured: captured.get(directory.name) ?? null,
      })),
      createdAt: new Date().toISOString(),
    };
    yield* integration(() => writeFile(join(input.into, "recipe.json"), `${JSON.stringify(summary, null, 2)}\n`, { mode: 0o600 })).pipe(Effect.mapError(asRuntimeError));
    return summary;
  });

const backupDirectoryEntryRecord = objectFields<{ readonly name: string; readonly backup?: "files" | "recipe"; readonly captured: string | null }>({
  name: isString,
  backup: optional((value): value is "files" | "recipe" => value === "files" || value === "recipe"),
  captured: (value): value is string | null => value === null || (typeof value === "string" && !value.split("/").includes("..")),
});

const recipeBackupSummaryRecord = objectFields<RecipeBackupSummary>({
  format: (value): value is "zelavis.recipe-backup.v1" => value === "zelavis.recipe-backup.v1",
  recipe: isString,
  software: isString,
  method: isString,
  directories: arrayOf(backupDirectoryEntryRecord),
  createdAt: isString,
});

const chownTree = (target: string, owner: Account): Effect.Effect<void, ZelavisProjectRuntimeError> =>
  Effect.gen(function* () {
    if (owner.uid === undefined || owner.gid === undefined) return;
    const { uid, gid } = owner;
    yield* integration(() => chown(target, uid, gid)).pipe(Effect.mapError(asRuntimeError));
    const entries = yield* integration(() => readdir(target, { recursive: true, withFileTypes: true })).pipe(Effect.orElseSucceed(() => []));
    for (const entry of entries) {
      yield* integration(() => chown(join(entry.parentPath, entry.name), uid, gid)).pipe(Effect.mapError(asRuntimeError));
    }
  });

/**
 * Restore a managed app's own data from `from` (an `app/` component directory written by `stageRecipeBackup`) into its
 * stopped Project as one atomic operation: puts each `files/<name>` directory back into `app/` while the Project is
 * stopped (keeping a rollback copy until the whole restore succeeds), then loads `recipe/` through the recipe's
 * `restore` phase (starting only the recipe's `database` process when its plan declares one, and stopping it again
 * before returning). If any step fails, the replaced `files/<name>` directories are rolled back.
 */
export const restoreRecipeBackup = (input: {
  readonly projectDirectory: string;
  readonly from: string;
  readonly user?: string;
  readonly agent?: ZelavisAgentProcessRunner;
}): Effect.Effect<{ readonly recipe: string; readonly restored: ReadonlyArray<string> }, ZelavisProjectRuntimeError> =>
  Effect.gen(function* () {
    const projectDirectory = resolve(input.projectDirectory);
    const fromDirectory = resolve(input.from);
    const id = basename(projectDirectory);
    const layout = recipeLayout(dirname(projectDirectory));
    const where = layout.paths(id);
    const packageDirectory = join(where.zelavis, "recipe", "package");
    const text = yield* integration(() => readFile(join(packageDirectory, "package.json"), "utf8")).pipe(
      Effect.mapError(() => failure("The Project has no frozen recipe to restore with.")));
    const identity = yield* evaluate(() => parseJson(text, objectFields<{ name?: unknown; version?: unknown }>({ name: isUnknown, version: isUnknown }))).pipe(
      Effect.mapError(() => failure("The frozen recipe's package.json is not valid JSON.")));
    const install = yield* evaluate(() => parseJson(text, packageRecord).zelavis?.project?.install).pipe(
      Effect.mapError(() => failure("The frozen recipe's package.json is not valid JSON.")));
    if (install === undefined) return yield* Effect.fail(failure("The frozen recipe declares no zelavis.project.install."));
    const parsed = yield* evaluate(() => parseRecipeManifest(install)).pipe(Effect.mapError(asRuntimeError));
    const state = yield* integration(() => readFile(where.state, "utf8")).pipe(
      Effect.flatMap((stateText) => evaluate(() => parseJson(stateText, stateRecord))),
      Effect.mapError(() => failure(`Project "${id}" has no recipe state.`)),
    );
    if (!state.installed) return yield* Effect.fail(failure(`Project "${id}" is not installed yet, so it cannot be restored into.`));

    const activeController = input.agent ? controllersByAgent.get(input.agent)?.get(id) : undefined;
    if (activeController && (yield* activeController.running)) {
      return yield* Effect.fail(failure(`Project "${id}" is running; stop it before restoring its backup.`));
    }
    for (const port of parsed.ports.filter((entry) => entry.protocol === "http")) {
      const portNumber = state.ports[port.name];
      if (portNumber !== undefined && (yield* loopbackPortAccepts(portNumber))) {
        return yield* Effect.fail(failure(`Project "${id}" is running; stop it before restoring its backup.`));
      }
    }

    const summaryText = yield* integration(() => readFile(join(fromDirectory, "recipe.json"), "utf8")).pipe(
      Effect.mapError(() => failure("This backup holds no managed application data (app/recipe.json is missing).")));
    const summary = yield* evaluate(() => parseJson(summaryText, recipeBackupSummaryRecord, "app backup summary")).pipe(Effect.mapError(asRuntimeError));
    if (typeof identity.name === "string" && summary.recipe !== identity.name && !summary.recipe.startsWith(`${identity.name}@`)) {
      return yield* Effect.fail(failure(`This backup was made by ${summary.recipe}, not ${identity.name}.`));
    }

    const directories = parsed.directories ?? [];
    for (const directory of directories) {
      const entry = summary.directories.find((item) => item.name === directory.name);
      if (directory.backup === "files") {
        if (!entry || entry.captured !== `files/${directory.name}`) {
          return yield* Effect.fail(failure(`The backup does not hold the Project's "${directory.name}" files.`));
        }
        const info = yield* integration(() => stat(join(fromDirectory, "files", directory.name))).pipe(Effect.orElseSucceed(() => undefined));
        if (!info || !info.isDirectory()) {
          return yield* Effect.fail(failure(`The backup's "files/${directory.name}" directory is missing.`));
        }
      } else if (directory.backup === "recipe") {
        if (!entry || entry.captured !== "recipe") {
          return yield* Effect.fail(failure(`The backup does not hold the Project's "${directory.name}" recipe data.`));
        }
        const info = yield* integration(() => stat(join(fromDirectory, "recipe"))).pipe(Effect.orElseSucceed(() => undefined));
        if (!info || !info.isDirectory()) {
          return yield* Effect.fail(failure("The backup's \"recipe\" directory is missing."));
        }
      }
    }

    const owner = yield* resolveAccount(input.user);
    const named = layout.namedDirectories(id, state, parsed);
    const rollbackRoot = join(where.zelavis, `.restore-rollback-${randomBytes(6).toString("hex")}`);
    yield* integration(() => mkdir(rollbackRoot, { recursive: true, mode: 0o700 })).pipe(Effect.mapError(asRuntimeError));
    const swapped: Array<{ readonly target: string; readonly backup: string; readonly hadPrevious: boolean }> = [];
    const restored: string[] = [];

    const rollbackFiles = Effect.gen(function* () {
      for (const entry of [...swapped].reverse()) {
        yield* integration(() => rm(entry.target, { recursive: true, force: true })).pipe(Effect.orElseSucceed(() => undefined));
        if (entry.hadPrevious) {
          yield* integration(() => rename(entry.backup, entry.target)).pipe(Effect.orElseSucceed(() => undefined));
        }
      }
    });

    yield* Effect.gen(function* () {
      for (const directory of directories) {
        if (directory.backup !== "files") continue;
        const target = named[directory.name];
        if (target === undefined) continue;
        const source = join(fromDirectory, "files", directory.name);
        const staged = `${target}.restoring-${randomBytes(4).toString("hex")}`;
        const backup = join(rollbackRoot, directory.name);
        yield* integration(() => mkdir(dirname(target), { recursive: true, mode: 0o700 })).pipe(Effect.mapError(asRuntimeError));
        yield* integration(() => rm(staged, { recursive: true, force: true })).pipe(Effect.mapError(asRuntimeError));
        yield* integration(() => cp(source, staged, { recursive: true, verbatimSymlinks: true })).pipe(Effect.mapError(asRuntimeError));
        yield* chownTree(staged, owner);
        const hadPrevious = yield* integration(() => stat(target)).pipe(Effect.as(true), Effect.orElseSucceed(() => false));
        if (hadPrevious) {
          yield* integration(() => rename(target, backup)).pipe(Effect.mapError(asRuntimeError));
        }
        yield* integration(() => rename(staged, target)).pipe(Effect.mapError(asRuntimeError));
        swapped.push({ target, backup, hadPrevious });
        restored.push(directory.name);
      }

      if (directories.some((directory) => directory.backup === "recipe")) {
        const method = parsed.methods.find((candidate) => candidate.id === state.method && candidate.driver === "js");
        const software = parsed.software.find((candidate) => candidate.version === state.software);
        if (!method || method.driver !== "js" || !software) {
          return yield* Effect.fail(failure("The recipe no longer offers this Project's install method and software version."));
        }
        const root = layout.rootOf(id, parsed);
        const stagedRestore = join(root, "restore");
        yield* integration(() => rm(stagedRestore, { recursive: true, force: true })).pipe(Effect.mapError(asRuntimeError));
        yield* integration(() => cp(join(fromDirectory, "recipe"), stagedRestore, { recursive: true, verbatimSymlinks: true })).pipe(Effect.mapError(asRuntimeError));
        yield* chownTree(stagedRestore, owner);

        yield* Effect.gen(function* () {
          const modulePath = resolve(packageDirectory, method.entry);
          const areas = layout.areasOf(id, parsed);
          const phaseContext = layout.context({ id }, state, parsed, software, method, owner);
          const allowed = layout.allowedNames(id, state, parsed);
          const credentials = owner.uid !== undefined && owner.gid !== undefined ? { uid: owner.uid, gid: owner.gid } : {};

          const startResult = yield* runRecipePhase({
            phase: "start", module: modulePath, root, secretsDirectory: where.secrets,
            ...(areas.length > 0 ? { areas } : {}),
            commands: state.commands, context: phaseContext, allowed, timeoutMs: PHASE_TIMEOUT_MS, progress: () => Effect.void,
            ...credentials,
          }).pipe(Effect.mapError(asRuntimeError));
          if (startResult.phase !== "start") return yield* Effect.fail(failure("The start phase returned no process plan."));

          const databaseProcess = startResult.plan.processes.find((process) => process.name === "database");
          const runRestorePhase = runRecipePhase({
            phase: "restore", module: modulePath, root, secretsDirectory: where.secrets,
            ...(areas.length > 0 ? { areas } : {}),
            commands: state.commands, context: phaseContext, from: { path: "restore" }, allowed,
            timeoutMs: BACKUP_PHASE_TIMEOUT_MS, progress: () => Effect.void,
            ...credentials,
          }).pipe(Effect.mapError(asRuntimeError));

          if (databaseProcess === undefined) {
            yield* runRestorePhase;
          } else {
            yield* integration(() => rm(layout.socketDirectory(state), { recursive: true, force: true })).pipe(Effect.mapError(asRuntimeError));
            yield* integration(() => mkdir(layout.socketDirectory(state), { recursive: true, mode: 0o700 })).pipe(Effect.mapError(asRuntimeError));
            if (owner.uid !== undefined && owner.gid !== undefined) {
              const { uid, gid } = owner;
              yield* integration(() => chown(layout.socketDirectory(state), uid, gid)).pipe(Effect.mapError(asRuntimeError));
            }
            const ownRunner = input.agent === undefined
              ? createLocalAgentProcessRunner({ stateDirectory: join(dirname(projectDirectory), ".agent-processes") })
              : undefined;
            const runner = input.agent ?? ownRunner!;
            const secretOf = (name: string) =>
              SECRET_NAME.test(name)
                ? integration(() => readFile(join(where.secrets, name), "utf8")).pipe(
                    Effect.mapError(() => new RecipeError({ operation: "restore", message: `The secret "${name}" does not exist.` })))
                : Effect.fail(new RecipeError({ operation: "restore", message: "A secret name is not valid." }));
            const host = makeAgentPlanHost({
              runner, workloadId: id, cwd: () => root, commands: () => state.commands, ports: state.ports,
              placement: () => undefined as never,
              baseEnvironment: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: root, LANG: "C.UTF-8" },
              resolveSecret: secretOf,
              onOutput: () => {},
              onStartFailure: () => {},
            });
            const controller = yield* makePlanController.pipe(Effect.provideService(PlanHost, host));
            const stopDatabase = Effect.gen(function* () {
              yield* controller.stop.pipe(Effect.orElseSucceed(() => undefined));
              yield* runRecipePhase({
                phase: "stop", module: modulePath, root, secretsDirectory: where.secrets,
                ...(areas.length > 0 ? { areas } : {}),
                commands: state.commands, context: phaseContext, allowed, timeoutMs: PHASE_TIMEOUT_MS, progress: () => Effect.void,
                ...credentials,
              }).pipe(Effect.orElseSucceed(() => undefined));
              if (ownRunner) yield* integration(() => ownRunner.close()).pipe(Effect.orElseSucceed(() => undefined));
            });
            yield* controller.reconcile({ processes: [databaseProcess] }).pipe(
              Effect.mapError(asRuntimeError),
              Effect.andThen(runRestorePhase),
              Effect.ensuring(stopDatabase),
            );
          }
        }).pipe(
          Effect.ensuring(integration(() => rm(stagedRestore, { recursive: true, force: true })).pipe(Effect.orElseSucceed(() => undefined))),
        );

        for (const directory of directories) {
          if (directory.backup === "recipe") restored.push(directory.name);
        }
      }
    }).pipe(
      Effect.onError(() => rollbackFiles),
      Effect.ensuring(integration(() => rm(rollbackRoot, { recursive: true, force: true })).pipe(Effect.orElseSucceed(() => undefined))),
    );

    return { recipe: summary.recipe, restored };
  });

/**
 * Plan controllers by Agent. Whoever has the Agent sees the Project's running processes, which is
 * what lets an upgraded recipe's driver (a new instance, made from the new package) carry on with
 * processes the old instance started.
 */
const controllersByAgent = new WeakMap<ZelavisAgentProcessRunner, Map<string, PlanController>>();

export function createRecipeProjectRuntime(options: RecipeProjectRuntimeOptions): ZelavisProjectRuntimeDriver {
  const projectsDirectory = resolve(options.directory);
  const agent = options.agent;
  const logs = new Map<string, ZelavisProjectLogEntry[]>();
  const listeners = new Map<string, Fiber.Fiber<void, never>>();
  const controllers = controllersByAgent.get(agent) ?? new Map<string, PlanController>();
  controllersByAgent.set(agent, controllers);
  let accountOnce: Account | undefined;

  const readManifest = (packageDirectory: string): Effect.Effect<RecipeManifest, ZelavisProjectRuntimeError> => Effect.gen(function* () {
    const text = yield* integration(() => readFile(join(packageDirectory, "package.json"), "utf8")).pipe(
      Effect.mapError(() => failure("The recipe package has no readable package.json.")));
    const parsed = yield* evaluate(() => parseJson(text, packageRecord).zelavis?.project?.install).pipe(
      Effect.mapError(() => failure("The recipe package.json is not valid JSON.")));
    if (parsed === undefined) return yield* Effect.fail(failure("The recipe declares no zelavis.project.install."));
    return yield* evaluate(() => parseRecipeManifest(parsed)).pipe(Effect.mapError(asRuntimeError));
  });
  const manifest = readManifest(options.packageDirectory);

  const account = Effect.fn("RecipeRuntime.account")(function* () {
    accountOnce ??= yield* resolveAccount(options.user);
    return accountOnce;
  });

  const { paths, rootOf, areasOf, socketDirectory, namedDirectories, context, allowedNames } = recipeLayout(projectsDirectory);

  const readState = (id: string) => integration(() => readFile(paths(id).state, "utf8")).pipe(
    Effect.flatMap((text) => evaluate(() => parseJson(text, stateRecord))),
    Effect.mapError(() => failure(`Project "${id}" has no recipe state; prepare it first.`)),
  );
  /** Name and version of a recipe package, or nothing when it cannot be read. */
  const packageIdentity = (directory: string) => integration(() => readFile(join(directory, "package.json"), "utf8")).pipe(
    Effect.flatMap((text) => evaluate(() => parseJson(text, objectFields<{ name?: unknown; version?: unknown }>({ name: isUnknown, version: isUnknown })))),
    Effect.map((identity): string | undefined => typeof identity.name === "string" && typeof identity.version === "string" ? `${identity.name}@${identity.version}` : undefined),
    Effect.orElseSucceed((): string | undefined => undefined),
  );
  const readStateIfPresent = (id: string) => readState(id).pipe(Effect.map((state): RecipeState | undefined => state), Effect.orElseSucceed(() => undefined));
  const writeState = (id: string, state: RecipeState) =>
    integration(() => writeFile(paths(id).state, `${JSON.stringify(state, null, 2)}\n`, { mode: 0o600 })).pipe(Effect.mapError(asRuntimeError));

  const log = (id: string, stream: ZelavisProjectLogEntry["stream"], message: string) => {
    const entries = logs.get(id) ?? [];
    for (const line of message.split("\n").filter(Boolean)) entries.push({ timestamp: new Date().toISOString(), stream, message: line });
    if (entries.length > LOG_LIMIT) entries.splice(0, entries.length - LOG_LIMIT);
    logs.set(id, entries);
  };

  /** The account must be able to walk down to its Project; the Platform's parents may be private. */
  const ensureTraversable = (from: string, owner: { uid?: number }) => Effect.gen(function* () {
    let current = resolve(from);
    for (;;) {
      const info = yield* integration(() => stat(current)).pipe(Effect.orElseSucceed(() => undefined));
      if (!info) return;
      if (info.uid !== owner.uid && (info.mode & 0o001) === 0) {
        if (info.uid !== process.getuid?.()) return;
        yield* integration(() => chmod(current, info.mode | 0o001)).pipe(Effect.orElseSucceed(() => undefined));
      }
      const parent = dirname(current);
      if (parent === current) return;
      current = parent;
    }
  });


  /**
   * After a Project first runs a contract 2 recipe: what contract 1 kept in `app/` beside the application
   * (server configuration, pid files, logs, temporary space) is moved to `.zelavis/server/contract-1/`,
   * so `app/` holds the application alone. Moved rather than deleted, and only what is not one of the
   * recipe's named directories.
   */
  const tidyApplication = (id: string, state: RecipeState, parsed: RecipeManifest) => Effect.gen(function* () {
    if (parsed.contract !== 2) return;
    const app = paths(id).app;
    const kept = new Set((parsed.directories ?? []).map((directory) => (state.layout?.[directory.name] ?? directory.path).split("/")[0]));
    const entries = yield* integration(() => readdir(app)).pipe(Effect.orElseSucceed((): string[] => []));
    const leftovers = entries.filter((name) => !kept.has(name));
    if (leftovers.length === 0) return;
    const aside = join(rootOf(id, parsed), "contract-1");
    yield* integration(() => mkdir(aside, { recursive: true, mode: 0o700 }));
    for (const name of leftovers) {
      // A name already set aside by an earlier move keeps both: the later one gets a suffix.
      let target = join(aside, name);
      for (let index = 1; (yield* integration(() => stat(target)).pipe(Effect.as(true), Effect.orElseSucceed(() => false))); index += 1) target = join(aside, `${name}.${index}`);
      yield* integration(() => rename(join(app, name), target));
    }
    log(id, "system", `Moved ${leftovers.length} file(s) the Platform kept beside the application out of app/: ${leftovers.join(", ")}.`);
  }).pipe(Effect.mapError(asRuntimeError));

  /** Where this host's programs and the recipe's own pinned runtimes keep their builds. */
  const runtimeStore = options.runtimeStore ?? join(projectsDirectory, "..", "runtimes");

  /** Command name to absolute program: the host's for the method's requirements, and the manifest's own runtimes. */
  const commandsOf = (method: { readonly id: string; readonly requires: readonly string[] }, parsed: RecipeManifest) =>
    recipeCommands(method, parsed, runtimeStore);

  /** Builds no Project names any more are removed; a failure to prune is logged and never stops anything. */
  const pruneRuntimes = pruneRuntimeStore({ store: runtimeStore, projects: projectsDirectory }).pipe(
    Effect.tap((removed) => removed.length > 0 ? Effect.logInfo(`Removed ${removed.length} unused runtime build(s).`) : Effect.void),
    Effect.catch((error) => Effect.logWarning(`Pruning the runtime store failed: ${String(error)}`)),
    Effect.asVoid,
  );

  /** What each running Project resolves its commands from; a recipe upgrade may swap it. */
  const liveCommands = new Map<string, Readonly<Record<string, string>>>();
  /** The placement each Project runs under, as the Platform last handed it over (a start or an update). */
  const placements = new Map<string, PlacementToken>();
  /** Where each running Project's processes launch: its recipe's root, which an upgrade to another layout moves. */
  const liveRoots = new Map<string, string>();


  /** Runs one phase of a recipe package: the Project's own, or a candidate being staged for an upgrade. */
  const phase = Effect.fn("RecipeRuntime.phase")(function* (
    id: string, name: RecipePhaseName, state: RecipeState, parsed: RecipeManifest, timeoutMs: number, packageDirectory = options.packageDirectory,
  ) {
    const owner = yield* account();
    const method = parsed.methods.find((candidate) => candidate.id === state.method && candidate.driver === "js");
    const software = parsed.software.find((candidate) => candidate.version === state.software);
    if (!method || method.driver !== "js" || !software) return yield* Effect.fail(failure("The recipe no longer offers this Project's install method and software version."));
    const where = paths(id);
    return yield* runRecipePhase({
      phase: name, module: resolve(packageDirectory, method.entry), root: rootOf(id, parsed), secretsDirectory: where.secrets,
      ...(areasOf(id, parsed).length > 0 ? { areas: areasOf(id, parsed) } : {}),
      commands: state.commands, context: context({ id }, state, parsed, software, method, owner),
      allowed: allowedNames(id, state, parsed),
      timeoutMs, progress: (entry) => log(id, "system", `[${entry.phase}] ${entry.message}`),
      ...(owner.uid !== undefined && owner.gid !== undefined ? { uid: owner.uid, gid: owner.gid } : {}),
    }).pipe(Effect.mapError(asRuntimeError));
  });

  const resolveSecret = (id: string) => (name: string) =>
    SECRET_NAME.test(name)
      ? integration(() => readFile(join(paths(id).secrets, name), "utf8")).pipe(
          Effect.mapError(() => new RecipeError({ operation: "start", message: `The secret "${name}" does not exist.` })))
      : Effect.fail(new RecipeError({ operation: "start", message: "A secret name is not valid." }));

  type PlacementToken = Parameters<NonNullable<ZelavisProjectRuntimeDriver["start"]>>[1];

  /**
   * Public requests wait here while the Project's serving processes are replaced: the gate of a Project is
   * closed for exactly the length of the replacement and opened however it ends.
   */
  const gates = new Map<string, Deferred.Deferred<void>>();
  const disruption = (id: string): NonNullable<PlanHostApi["disruption"]> => (work) => Effect.acquireUseRelease(
    Effect.sync(() => { const gate = Deferred.makeUnsafe<void>(); gates.set(id, gate); return gate; }).pipe(
      // Requests already inside the Project finish before anything is stopped; new ones wait at the gate.
      Effect.tap(() => Effect.sleep(Duration.millis(INGRESS_DRAIN_MS)))),
    () => work,
    (gate) => Effect.sync(() => { if (gates.get(id) === gate) gates.delete(id); Deferred.doneUnsafe(gate, Effect.void); }),
  );

  /** A plan controller for a Project, listening to what its processes do so the Project's log tells it. */
  const createController = Effect.fn("RecipeRuntime.controller")(function* (id: string, state: RecipeState, parsed: RecipeManifest) {
    const root = rootOf(id, parsed);
    const host = makeAgentPlanHost({
      runner: agent, workloadId: id, cwd: () => liveRoots.get(id) ?? root, commands: () => liveCommands.get(id) ?? state.commands, ports: state.ports,
      placement: () => placements.get(id) as never,
      baseEnvironment: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: root, LANG: "C.UTF-8" },
      resolveSecret: resolveSecret(id), disruption: disruption(id),
      onOutput: (name, line) => log(id, line.stream, `[${name}] ${line.line}`),
      onStartFailure: (message) => log(id, "system", message),
    });
    liveCommands.set(id, state.commands);
    liveRoots.set(id, root);
    const controller = yield* makePlanController.pipe(Effect.provideService(PlanHost, host));
    const listener = yield* Effect.forkDetach(Effect.scoped(Effect.gen(function* () {
      const events = yield* PubSub.subscribe(controller.events);
      for (;;) {
        const event = yield* PubSub.take(events);
        log(id, "system", event._tag === "Exited"
          ? `[${event.name}] exited unexpectedly (${event.signal ? `signal ${event.signal}` : `code ${event.code}`})`
          : event._tag === "Reloaded" ? `[${event.name}] reloaded (${event.signal})` : `[${event.name}] ${event._tag.toLowerCase()}`);
      }
    })));
    listeners.set(id, listener);
    controllers.set(id, controller);
    return controller;
  });

  const forget = (id: string) => Effect.gen(function* () {
    controllers.delete(id);
    placements.delete(id);
    liveRoots.delete(id);
    liveCommands.delete(id);
    const listener = listeners.get(id);
    listeners.delete(id);
    if (listener) yield* Fiber.interrupt(listener);
  });

  /** Saves the plan the Project now runs and what each process's configuration held, so a restart or a failed upgrade can return to it. */
  const savePlan = (id: string, controller: PlanController, plan: Parameters<PlanController["reconcile"]>[0]) =>
    Effect.gen(function* () {
      const fingerprints = yield* controller.fingerprints;
      yield* writePlanState(paths(id).planState, { plan, configs: Object.fromEntries(fingerprints.map((entry) => [entry.name, entry.config])) });
    }).pipe(Effect.mapError(asRuntimeError));

  const urlOf = (parsed: RecipeManifest, state: RecipeState) => {
    const web = parsed.ports.find((port) => port.protocol === "http");
    return web ? `http://127.0.0.1:${state.ports[web.name]}` : undefined;
  };

  const capabilities = Object.freeze({
    independentRuntimeVersion: false, movable: false, liveMigration: false, secureIsolation: false, resourceLimits: false,
    persistentFilesystem: true, statelessRuntimeReplicas: false, managedStorage: true, managedDatabase: true,
    databaseReplication: false, tenantPlacement: false, databaseSharding: false,
    runtimeOwnership: "platform-process" as const,
    survivesControlPlaneRestart: agent.survivesControlPlaneRestart === true && typeof agent.attach === "function",
    zeroDowntimeUpdates: options.recipes !== undefined,
    description: options.description,
  });

  const stopProject = (id: string) => Effect.gen(function* () {
    const controller = controllers.get(id);
    if (controller) yield* controller.stop.pipe(Effect.mapError(asRuntimeError));
    yield* forget(id);
  });

  /** What the upgrade program needs from this driver. */
  const kit: UpgradeKitApi = {
    layout: (id: string) => { const where = paths(id); return { zelavis: where.zelavis, recipe: join(where.zelavis, "recipe"), descriptor: where.descriptor, planState: where.planState }; },
    recipeSource: (name: string, version: string) => options.recipes
      ? integration(() => options.recipes!.source(name, version)).pipe(Effect.mapError(() => new RecipeError({ operation: "upgrade", message: "The new recipe could not be located." })))
      : Effect.succeed(undefined),
    frozenDigest: (id: string) => options.recipes
      ? integration(() => options.recipes!.digest(join(paths(id).zelavis, "recipe", "package"))).pipe(Effect.mapError(() => new RecipeError({ operation: "upgrade", message: "The running recipe could not be verified." })))
      : Effect.fail(new RecipeError({ operation: "upgrade", message: "This host cannot verify the running recipe." })),
    stageArtifact: (source: string, data: string) => options.recipes
      ? integration(() => options.recipes!.stage(source, data)).pipe(Effect.mapError(() => new RecipeError({ operation: "upgrade", message: "The new recipe could not be frozen." })))
      : Effect.fail(new RecipeError({ operation: "upgrade", message: "This host cannot stage another version of the recipe." })),
    readManifest: (packageDirectory: string) => readManifest(packageDirectory).pipe(Effect.mapError((error) => new RecipeError({ operation: "upgrade", message: error.message }))),
    phase: (input: { id: string; name: RecipePhaseName; packageDirectory: string; timeoutMs: number; commands?: Readonly<Record<string, string>> }) => Effect.gen(function* () {
      const state = { ...(yield* readState(input.id)), ...(input.commands ? { commands: input.commands } : {}) };
      const candidate = yield* readManifest(input.packageDirectory);
      return yield* phase(input.id, input.name, state, candidate, input.timeoutMs, input.packageDirectory);
    }).pipe(Effect.mapError((error) => new RecipeError({ operation: "upgrade", message: error.message }))),
    currentCommands: (id: string) => readState(id).pipe(Effect.map((state) => state.commands), Effect.mapError((error) => new RecipeError({ operation: "upgrade", message: error.message }))),
    commandsFor: (id: string, packageDirectory: string) => Effect.gen(function* () {
      const [state, candidate] = [yield* readState(id), yield* readManifest(packageDirectory)];
      const method = candidate.methods.find((offered) => offered.id === state.method && offered.driver === "js");
      if (!method) return yield* Effect.fail(failure("The new recipe no longer offers this Project's install method."));
      return yield* commandsOf(method, candidate);
    }).pipe(Effect.mapError((error) => new RecipeError({ operation: "upgrade", message: error.message }))),
    useCommands: (id: string, commands: Readonly<Record<string, string>>) => Effect.sync(() => { liveCommands.set(id, commands); }),
    currentRoot: (id: string) => Effect.sync(() => liveRoots.get(id)),
    useRoot: (id: string, root: string | { readonly manifest: RecipeManifest }) => Effect.sync(() => {
      liveRoots.set(id, typeof root === "string" ? root : rootOf(id, root.manifest));
    }),
    saveCommands: (id: string, commands: Readonly<Record<string, string>>) => readState(id).pipe(
      Effect.flatMap((state) => writeState(id, { ...state, commands })),
      Effect.mapError((error) => new RecipeError({ operation: "upgrade", message: error.message })),
    ),
    controller: (id: string) => Effect.sync(() => controllers.get(id)),
    storedPlan: (id: string) => Effect.gen(function* () {
      const state = yield* readState(id).pipe(Effect.mapError((error) => new RecipeError({ operation: "upgrade", message: error.message })));
      return yield* readPlanState(paths(id).planState, allowedNames(id, state, yield* readManifest(options.packageDirectory).pipe(Effect.mapError((error) => new RecipeError({ operation: "upgrade", message: error.message })))));
    }),
    saveStoredPlan: (id: string, stored: Parameters<typeof writePlanState>[1]) => writePlanState(paths(id).planState, stored),
    writeDescriptor: (id: string, recipe: ZelavisProjectRecipeLock) => integration(() => readFile(paths(id).descriptor, "utf8")).pipe(
      Effect.flatMap((text) => evaluate(() => parseJson(text, preparedProjectRecord))),
      Effect.flatMap((descriptor) => integration(() => writeFile(paths(id).descriptor, `${JSON.stringify({ ...descriptor, recipe }, null, 2)}\n`, { mode: 0o600 }))),
      Effect.mapError(() => new RecipeError({ operation: "upgrade", message: "The Project's descriptor could not be updated." })),
    ),
    snapshot: (id: string) => Effect.gen(function* () {
      const [state, parsed] = [yield* readStateIfPresent(id), yield* manifest.pipe(Effect.option)];
      const url = state && parsed._tag === "Some" ? urlOf(parsed.value, state) : undefined;
      return { status: "running" as const, ...(url ? { url } : {}) };
    }),
    log: (id: string, message: string) => Effect.sync(() => log(id, "system", message)),
    markInstalled: (id: string, digest: string) => readState(id).pipe(
      Effect.flatMap((state) => writeState(id, { ...state, installedFor: digest })),
      Effect.tap(() => pruneRuntimes),
      Effect.mapError((error) => new RecipeError({ operation: "upgrade", message: error.message })),
    ),
  };
  const withKit = <A, E>(effect: Effect.Effect<A, E, UpgradeKit>) => effect.pipe(Effect.provideService(UpgradeKit, kit));

  const driver: EffectOperations<ZelavisProjectRuntimeDriver> = {
    name: options.name,
    runtimeKinds: Object.freeze(["native"]),
    defaultRuntimeKind: "native",
    startupConcurrency: 1,
    capabilities: () => capabilities,
    supportsLiveUpdate: (project) => options.recipes !== undefined && project.recipe.install !== undefined && controllers.has(project.id),

    prepare: Effect.fn("RecipeRuntime.prepare")(function* (project: ZelavisProjectRecord, recipe: ZelavisProjectRecipeLock) {
      const install = recipe.install;
      if (!install) return yield* Effect.fail(failure(`Project recipe "${recipe.name}" has no install lock, so it predates the recipe-based runtime; install the current "${recipe.name}" from the Marketplace and create the Project again.`));
      const parsed = yield* manifest;
      const method = parsed.methods.find((candidate) => candidate.id === install.method && candidate.driver === install.driver);
      if (!method || method.driver !== "js") return yield* Effect.fail(failure(`This runtime executes JavaScript install methods; "${install.method}" is not one.`));
      if (!parsed.software.some((candidate) => candidate.version === install.software)) {
        return yield* Effect.fail(failure(`The recipe does not offer software ${install.software}.`));
      }
      const owner = yield* account();
      const where = paths(project.id);
      const previous = yield* readStateIfPresent(project.id);
      // The application's directories are the same under every contract: adoption moves folders into `app/`.
      const locations = { zelavis: where.zelavis, root: where.app, secrets: where.secrets };

      // A Project made by an earlier layout of this recipe is taken over by moving its folders
      // where this layout keeps them. Its files and database are not read or rewritten.
      let adopted: AdoptedValues | undefined;
      if (!previous) {
        const adoption = yield* detectAdoption(parsed.adopt, locations).pipe(Effect.mapError(asRuntimeError));
        if (adoption) {
          log(project.id, "system", "Taking over the Project's existing files.");
          adopted = yield* applyAdoption(adoption, locations).pipe(
            Effect.tapError(() => revertAdoption(locations).pipe(Effect.orElseSucceed(() => undefined))),
            Effect.mapError(asRuntimeError),
          );
        }
      }
      const undoAdoption = adopted
        ? Effect.gen(function* () {
            yield* revertAdoption(locations).pipe(Effect.mapError(asRuntimeError));
            yield* integration(() => rm(where.state, { force: true })).pipe(Effect.mapError(asRuntimeError));
          }).pipe(Effect.orElseSucceed(() => undefined))
        : Effect.void;

      yield* Effect.gen(function* () {
      const prepared = "The Project directories could not be prepared.";
      const make = (path: string) => integration(() => mkdir(path, { recursive: true, mode: 0o700 })).pipe(Effect.mapError(() => failure(prepared)));
      yield* make(where.app);
      yield* make(rootOf(project.id, parsed));
      yield* make(where.secrets);

      // Ports and socket identity are chosen once and kept, so a restart finds the same addresses.
      const ports: Record<string, number> = { ...previous?.ports, ...adopted?.ports };
      for (const port of parsed.ports) {
        if (ports[port.name] !== undefined) continue;
        let candidate = yield* availablePort();
        while (Object.values(ports).includes(candidate)) candidate = yield* availablePort();
        ports[port.name] = candidate;
      }
      const commands = yield* commandsOf(method, parsed);
      const sameInstall = previous?.method === install.method && previous.software === install.software;
      const state: RecipeState = {
        v: 1, ports, commands, method: install.method, software: install.software,
        socketId: previous?.socketId ?? adopted?.socketId ?? randomBytes(12).toString("hex"),
        installed: sameInstall && previous.installed,
        ...(sameInstall && previous.installedFor !== undefined ? { installedFor: previous.installedFor } : {}),
        // Data stays where the Project has it; a different path in this recipe is applied when it next starts from a stop.
        layout: Object.fromEntries((parsed.directories ?? []).map((directory) => [directory.name, previous?.layout?.[directory.name] ?? directory.path])),
      };
      yield* writeState(project.id, state);
      yield* make(socketDirectory(state));

      if (owner.uid !== undefined && owner.gid !== undefined) {
        const { uid, gid } = owner;
        for (const path of [where.project, socketDirectory(state)]) {
          yield* integration(() => chown(path, uid, gid)).pipe(Effect.mapError(() => failure(prepared)));
        }
        yield* ensureTraversable(dirname(where.project), owner);
        // Under contract 2 the account reaches its root inside `.zelavis`, which it may cross but not list.
        if (parsed.contract === 2) yield* ensureTraversable(rootOf(project.id, parsed), owner);
      }

      if (!state.installed) {
        log(project.id, "system", `Installing ${recipe.name} ${install.software}.`);
        yield* phase(project.id, "install", state, parsed, options.installTimeoutMs ?? DEFAULT_INSTALL_TIMEOUT_MS);
        yield* writeState(project.id, { ...state, installed: true, ...(recipe.artifact ? { installedFor: recipe.artifact.digest } : {}) });
        log(project.id, "system", "Installed.");
      }
      // Last, so a preparation that fails leaves the descriptor the earlier recipe wrote.
      // `project.json` is what the rest of the Platform reads to find this Project's recipe.
      yield* integration(() => writeFile(where.descriptor, `${JSON.stringify({ ...project, recipe, runtime: { driver: options.name, capabilities } }, null, 2)}\n`, { mode: 0o600 })).pipe(Effect.mapError(asRuntimeError));
      }).pipe(Effect.onError(() => undoAdoption));
    }),

    start: Effect.fn("RecipeRuntime.start")(function* (project: ZelavisProjectRecord, placement?: PlacementToken) {
      const parsed = yield* manifest;
      let state = yield* readState(project.id);
      if (!state.installed) return yield* Effect.fail(failure(`Project "${project.id}" is not installed; prepare it first.`));
      if (!controllers.has(project.id)) {
        // Nothing of the Project runs, so this is the moment its data can go where the recipe now wants it.
        const owner = yield* account();
        const relocation = yield* relocateDirectories({
          root: paths(project.id).app, layout: state.layout ?? {},
          directories: (parsed.directories ?? []).map((directory) => ({ name: directory.name, wanted: directory.path })),
          ...(owner.uid !== undefined && owner.gid !== undefined ? { owner: { uid: owner.uid, gid: owner.gid } } : {}),
        }).pipe(Effect.mapError(asRuntimeError));
        for (const name of relocation.moved) log(project.id, "system", `Moved "${name}" to ${relocation.layout[name]}.`);
        for (const { name, reason } of relocation.kept) log(project.id, "system", `"${name}" stays where it is: ${reason}.`);
        // A recipe upgraded while the Project was stopped may bring other runtimes: have them before anything starts.
        const method = parsed.methods.find((offered) => offered.id === state.method && offered.driver === "js");
        if (method) {
          const commands = yield* commandsOf(method, parsed);
          if (JSON.stringify(commands) !== JSON.stringify(state.commands)) {
            state = { ...state, commands };
            yield* writeState(project.id, state);
          }
        }
        // A recipe upgraded while the Project was stopped has not prepared the app yet, and a moved directory
        // is named in the configuration its install phase wrote: prepare it again before anything starts.
        // Install is idempotent by contract.
        const locked = project.recipe.artifact?.digest;
        const stale = locked !== undefined && state.installedFor !== locked;
        if (JSON.stringify(relocation.layout) !== JSON.stringify(state.layout ?? {})) {
          state = { ...state, layout: relocation.layout };
          yield* writeState(project.id, state);
        }
        if (relocation.moved.length > 0 || stale) {
          log(project.id, "system", `Preparing the app for recipe ${project.recipe.version ?? locked ?? ""}.`);
          yield* phase(project.id, "install", state, parsed, options.installTimeoutMs ?? DEFAULT_INSTALL_TIMEOUT_MS);
          state = { ...state, ...(locked !== undefined ? { installedFor: locked } : {}) };
          yield* writeState(project.id, state);
        }
        // Nothing runs yet, and the recipe's root is prepared: anything of an earlier layout left in app/ can go.
        yield* tidyApplication(project.id, state, parsed);
      }
      // Running on the new layout means the upgrade was recorded: the way back can close.
      yield* commitAdoption({ zelavis: paths(project.id).zelavis, root: paths(project.id).app, secrets: paths(project.id).secrets }).pipe(Effect.mapError(asRuntimeError));
      const url = urlOf(parsed, state);
      const answer = () => ({ status: "running" as const, ...(url ? { url } : {}), startedAt: new Date().toISOString() });

      // An adopted controller starts whatever is missing under the placement this start carries.
      if (placement) placements.set(project.id, placement);
      let controller = controllers.get(project.id);
      if (controller === undefined) {
        // Nothing of this Project is known to run, so any socket here is a leftover. One left in place
        // would pass a readiness check for a process that has not started.
        yield* integration(() => rm(socketDirectory(state), { recursive: true, force: true })).pipe(Effect.mapError(asRuntimeError));
        yield* integration(() => mkdir(socketDirectory(state), { recursive: true, mode: 0o700 })).pipe(Effect.mapError(asRuntimeError));
        const owner = yield* account();
        if (owner.uid !== undefined && owner.gid !== undefined) {
          const { uid, gid } = owner;
          yield* integration(() => chown(socketDirectory(state), uid, gid)).pipe(Effect.mapError(asRuntimeError));
        }
        controller = yield* createController(project.id, state, parsed);
      }
      const result = yield* phase(project.id, "start", state, parsed, PHASE_TIMEOUT_MS);
      if (result.phase !== "start") return yield* Effect.fail(failure("The start phase returned no process plan."));
      // From nothing this starts the plan; with processes already running (adopted, or one that died)
      // it starts what is missing and leaves the rest alone.
      yield* controller.reconcile(result.plan).pipe(
        Effect.mapError(asRuntimeError),
        Effect.tapError(() => controller!.stop.pipe(Effect.andThen(forget(project.id)), Effect.orElseSucceed(() => undefined))),
      );
      yield* savePlan(project.id, controller, result.plan);
      return answer();
    }),

    stop: Effect.fn("RecipeRuntime.stop")(function* (projectId: string) {
      yield* stopProject(projectId);
      yield* clearPlanState(paths(projectId).planState).pipe(Effect.mapError(asRuntimeError));
      const state = yield* readStateIfPresent(projectId);
      if (state?.installed) {
        const parsed = yield* manifest;
        yield* phase(projectId, "stop", state, parsed, PHASE_TIMEOUT_MS);
      }
      return { status: "stopped" as const, stoppedAt: new Date().toISOString() };
    }),

    status: Effect.fn("RecipeRuntime.status")(function* (projectId: string) {
      const state = yield* readStateIfPresent(projectId);
      const controller = controllers.get(projectId);
      if (!state || !controller || !(yield* controller.running)) return { status: "stopped" as const };
      const url = urlOf(yield* manifest, state);
      return { status: "running" as const, ...(url ? { url } : {}) };
    }),

    logs: Effect.fn("RecipeRuntime.logs")(function* (projectId: string) { return [...(logs.get(projectId) ?? [])]; }),

    destroy: Effect.fn("RecipeRuntime.destroy")(function* (projectId: string) {
      yield* stopProject(projectId);
      const state = yield* readStateIfPresent(projectId);
      if (state?.installed) {
        yield* phase(projectId, "remove", state, yield* manifest, PHASE_TIMEOUT_MS);
      }
      if (state) yield* integration(() => rm(socketDirectory(state), { recursive: true, force: true })).pipe(Effect.mapError(asRuntimeError));
      yield* integration(() => rm(paths(projectId).project, { recursive: true, force: true })).pipe(Effect.mapError(asRuntimeError));
      logs.delete(projectId);
    }),

    commitUpgrade: Effect.fn("RecipeRuntime.commitUpgrade")(function* (projectId: string) {
      const where = paths(projectId);
      yield* commitAdoption({ zelavis: where.zelavis, root: where.app, secrets: where.secrets }).pipe(Effect.mapError(asRuntimeError));
    }),

    abandonUpgrade: Effect.fn("RecipeRuntime.abandonUpgrade")(function* (projectId: string) {
      const where = paths(projectId);
      const locations = { zelavis: where.zelavis, root: where.app, secrets: where.secrets };
      if (!(yield* adoptionPending(locations))) return;
      const state = yield* readStateIfPresent(projectId);
      yield* revertAdoption(locations).pipe(Effect.mapError(asRuntimeError));
      yield* integration(() => rm(where.state, { force: true })).pipe(Effect.mapError(asRuntimeError));
      if (state) yield* integration(() => rm(socketDirectory(state), { recursive: true, force: true })).pipe(Effect.mapError(asRuntimeError));
    }),

    prepareUpdate: Effect.fn("RecipeRuntime.prepareUpdate")(function* (previous: ZelavisProjectRecord, candidate: ZelavisProjectRecord, placement?: PlacementToken) {
      // A controller adopted after a Platform update holds no placement; the processes this update replaces
      // start under the one the Platform holds now.
      if (placement) placements.set(previous.id, placement);
      return yield* withKit(prepareRecipeUpdate(previous, candidate)).pipe(Effect.mapError(asRuntimeError));
    }),

    applyUpdate: Effect.fn("RecipeRuntime.applyUpdate")(function* (
      projectId: string, update: ZelavisProjectRuntimeUpdate, commit: (selection: "previous" | "target") => Promise<void>,
    ) {
      const snapshot = yield* withKit(applyRecipeUpdate(
        projectId, update,
        (choice) => integration(() => commit(choice)).pipe(Effect.mapError((error) => new RecipeError({ operation: "upgrade", message: error.message }))),
      )).pipe(Effect.mapError(asRuntimeError));
      // The new recipe is the Project's and its processes run from its root: under contract 2, what an
      // earlier layout kept in app/ beside the application is set aside. A failure here changes nothing that runs.
      const now = yield* readManifest(join(paths(projectId).zelavis, "recipe", "package")).pipe(Effect.option);
      const state = yield* readStateIfPresent(projectId);
      if (now._tag === "Some" && state) {
        yield* tidyApplication(projectId, state, now.value).pipe(
          Effect.catch((error) => Effect.sync(() => log(projectId, "system", `Earlier layout files were left in app/: ${error.message}`))));
      }
      return snapshot;
    }),

    setupValues: Effect.fn("RecipeRuntime.setupValues")(function* (projectId: string, options: { readonly reveal: boolean }) {
      const [parsed, state, owner] = [yield* manifest, yield* readState(projectId), yield* account()];
      const source = {
        ports: state.ports, directories: namedDirectories(projectId, state, parsed),
        root: rootOf(projectId, parsed), sockets: socketDirectory(state), user: owner.user,
      };
      if (!options.reveal) return listSetupValues(parsed, source);
      const names = [...new Set((parsed.setup ?? []).flatMap(setupSecrets))];
      const secrets = Object.fromEntries(yield* Effect.forEach(names, (name) =>
        resolveSecret(projectId)(name).pipe(Effect.map((value) => [name, value] as const)), { concurrency: 4 }));
      return yield* evaluate(() => listSetupValues(parsed, source, secrets)).pipe(Effect.mapError(asRuntimeError));
    }),

    ingressReady: Effect.fn("RecipeRuntime.ingressReady")(function* (projectId: string) {
      const gate = gates.get(projectId);
      if (gate) yield* Deferred.await(gate);
    }),

    settleUpdate: Effect.fn("RecipeRuntime.settleUpdate")(function* (projectId: string, _update: ZelavisProjectRuntimeUpdate, selection: "previous" | "target", placement?: PlacementToken) {
      if (placement) placements.set(projectId, placement);
      return yield* withKit(settleRecipeUpdate(projectId, selection)).pipe(Effect.mapError(asRuntimeError));
    }),

    recoverUpdate: Effect.fn("RecipeRuntime.recoverUpdate")(function* (projectId: string, _update?: ZelavisProjectRuntimeUpdate, placement?: PlacementToken) {
      // The previous plan's processes may need starting again, under the Project's current placement.
      if (placement) placements.set(projectId, placement);
      return yield* withKit(recoverRecipeUpdate(projectId)).pipe(Effect.mapError(asRuntimeError));
    }),

    close: Effect.fn("RecipeRuntime.close")(function* () {
      yield* Effect.forEach([...controllers.keys()], (id) => stopProject(id), { concurrency: 8, discard: true });
    }),

    adopt: Effect.fn("RecipeRuntime.adopt")(function* () {
      yield* pruneRuntimes;
      if (!agent.survivesControlPlaneRestart || !agent.attach) return;
      const entries = yield* integration(() => readdir(projectsDirectory, { withFileTypes: true }));
      if (entries.length > 4096) return yield* Effect.fail(failure("Recipe Project adoption exceeds its discovery bound."));
      const parsed = yield* manifest;
      // Several recipes share the Projects directory, and each runtime adopts only the Projects it
      // runs: judging another recipe's processes by this recipe's manifest would refuse them.
      const own = yield* packageIdentity(options.packageDirectory);
      yield* Effect.forEach(entries.filter((entry) => entry.isDirectory() && /^[a-z0-9][a-z0-9_-]{0,127}$/.test(entry.name)), (entry) => Effect.gen(function* () {
        const id = entry.name;
        const state = yield* readStateIfPresent(id);
        if (!state?.installed || controllers.has(id)) return;
        const theirs = yield* packageIdentity(join(paths(id).zelavis, "recipe", "package"));
        // Only a Project positively identified as another recipe's is left alone.
        if (own !== undefined && theirs !== undefined && theirs !== own) return;
        const attached = yield* integration(() => agent.attach!(id));
        if (attached.length === 0) return;
        // What the processes were started from was saved; asking the recipe again is the fallback.
        const saved = yield* readPlanState(paths(id).planState, allowedNames(id, state, parsed)).pipe(Effect.mapError(asRuntimeError));
        let plan = saved?.plan;
        if (!plan) {
          const result = yield* phase(id, "start", state, parsed, PHASE_TIMEOUT_MS);
          if (result.phase !== "start") return yield* Effect.fail(failure("The start phase returned no process plan."));
          plan = result.plan;
        }
        const controller = yield* createController(id, state, parsed);
        // Under contract 2, app/ is where contract 1 launched: a process an earlier release replaced while upgrading
        // this Project to the new layout may still run there.
        const formerRoots = rootOf(id, parsed) === paths(id).app ? [] : [paths(id).app];
        yield* controller.adopt(plan, attached, saved?.configs ?? {}, formerRoots).pipe(Effect.mapError(asRuntimeError));
      }), { concurrency: 4, discard: true });
    }),
  };
  return defineEffectProjectRuntime(driver as never);
}
