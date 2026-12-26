import { isRecord, isUnknown, optional, objectFields, parseJson } from "../../core/json-validation.js";
import { compareVersions, isExactVersion } from "../../updates.js";
import { IntegrationFailure, unwrapFailure } from "../../core/runtime/effect-boundary.js";
import type { TaggedFailure } from "../../core/runtime/effect-boundary.js";
import type { ProjectLeaseRole } from "./_project-lease-environment.js";
import type { ProjectPlacementToken } from "../../platform/project-placement-authority.js";
import { defineEffectProjectRuntime } from "../project-runtime.js";
import { Cause, Deferred, Effect } from "effect";
import { integration, singleFlight, type EffectOperations } from "../../core/runtime/effect-boundary.js";
import { chmod, lstat, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { ensureRecipeArtifact } from "../recipes/_recipe-artifact.js";
import { projectProcessEnvironment } from "./_project-process-environment.js";
import { ZELAVIS_VERSION } from "../../version.js";
import { describeInstallation } from "../../cli/installation.js";
import { createNodeRuntimeCatalog, FORMAT_OF_UNLOCKED_PROJECTS } from "../runtime/_node-runtime-catalog.js";
import { engineConvergence } from "../../core/runtime/engine-convergence.js";
import { chooseBoundEngine } from "../runtime/_node-bound-engine.js";
import type { VerifiedRuntimeArtifacts } from "../runtime/_node-runtime-catalog.js";
import { migrateDataLayout } from "../storage/_node-data-migration.js";
import { commitDataSwap, dataFormatOnDisk, dataLayoutOnDisk, listRetainedData, recordDataLayout, removeRetainedData, settleDataSwap, startOnSwappedData, swapInMigratedData, undoDataSwap } from "../storage/_node-data-layout.js";
import { readNodeRuntimeJournalSelection } from "../runtime/_node-runtime-journal.js";
import { CURRENT_FORMAT } from "../../db/format.js";
import { publishedDataFormat } from "../storage/_published-data-format.js";
import { freezeNodeProjectRelease, restoreNodeProjectRelease, verifyNodeProjectRelease } from "./_node-project-release.js";
import { prepareManagedRecipeUpdate } from "../recipes/_managed-recipe-update.js";
import { cloneNativeProjectData } from "./_node-project-clone.js";
import { randomUUID } from "node:crypto";
import { evaluate } from "../../core/runtime/effect-boundary.js";
import type { RuntimeRelease } from "../../core/runtime/handover.js";
import { createNodeRuntimeClient } from "../runtime/_node-runtime-client.js";
import { nodeProjectControlPaths } from "./_node-project-control.js";
import { proveNodeRuntimeUnowned } from "../runtime/_node-runtime-ownership.js";
import { createGatewayAuthorityNonce, createGatewayAuthoritySecret, signGatewayDispatch, ZELAVIS_GATEWAY_AUTHORITY_TTL_MS, } from "../../platform/gateway-authority.js";
import { createLocalAgentProcessRunner } from "../agent/_agent-process-runner.js";
import type { ZelavisAgentProcess, ZelavisAgentProcessRunner, } from "../../core/agent/process-command.js";
import { isNativeProjectDescriptor } from "../_node-project-role.js";
import { isPreRoleProjectDescriptor, preRoleEngineVersion, type PreRoleProjectDescriptor } from "../_pre-role-engine.js";
import { isNativeProject, ZelavisProjectValidationError } from "../../project.js";
import type { ZelavisProjectDataMigration, ZelavisProjectDescriptor, ZelavisProjectLogEntry, ZelavisProjectRecipeLock, ZelavisProjectRecord, ZelavisProjectRuntimeDriver, ZelavisProjectRuntimeSnapshot, ZelavisProjectStartOptions } from "../../project.js";
import { standbyWorkloadId } from "../../core/agent/project-dispatch.js";
export interface NodeProcessProjectRuntimeOptions {
    directory: string;
    /** Project-scoped SDK integration beside a managed third-party workload. */
    integrationOnly?: boolean;
    /**
     * Agent that executes this Project's process.
     *
     * Defaults to the local runner, which is this host executing it itself. The
     * driver issues the same command whichever Agent runs it, which is the point
     * of routing through the contract before a remote one exists.
     */
    agent?: ZelavisAgentProcessRunner;
    startupTimeoutMs?: number;
    startupConcurrency?: number;
    shutdownConcurrency?: number;
    logLimit?: number;
    /** Where an installed or checked-out recipe package lies, so it can be frozen into a Project. */
    recipePackageDirectory?: (name: string, version?: string) => Promise<string | undefined> | string | undefined;
    /** Gives a starting Project the allow-list this Platform holds (see `LocalMarketplace.handDown`). */
    handDownAllowlist?: (projectDataDirectory: string) => Promise<void>;
    /**
     * The writer-lease environment a starting Project is given (`ZELAVIS_LEASE_*`, see `leaseFromEnvironment`), or none
     * for a Project that is not lease-guarded. Asked at every start, because the capability it carries is the Project's.
     */
    leaseEnvironment?: (projectId: string, role: ProjectLeaseRole) => Promise<Readonly<Record<string, string>> | undefined>;
    /**
     * The App shard channel (`ZELAVIS_APP_SHARDS_*`) a starting writer is given: where to reach the Platform and a capability bound to
     * the placement it starts under. Asked at every writer start; a standby and the integration host get none.
     */
    appShardEnvironment?: (projectId: string, placement: ProjectPlacementToken) => Promise<Readonly<Record<string, string>>>;
    /** Installer-acquired exact engines. No package acquisition occurs here. */
    runtimeCatalog?: { readonly directory: string; readonly rootOwned: boolean };
}
interface NodeProjectProcess {
    boundEngineVersion?: string;
    /** A layout change holds this host on its engine until migration replaces the host. */
    convergenceHeld?: boolean;
    /** The runner the host process executes, which is the code it loads recipes with. */
    runner?: string;
    process?: ZelavisAgentProcess;
    control?: ReturnType<typeof createNodeRuntimeClient>;
    logs: ZelavisProjectLogEntry[];
    snapshot: ZelavisProjectRuntimeSnapshot;
    stopping: boolean;
}
// Installed hosts verify the complete immutable engine before preparing and
// activating its worker. The outer deadline must cover the inner supervisor's
// 30-second stages, including a cold start on a small production server.
const DEFAULT_STARTUP_TIMEOUT_MS = 90_000;
/** The first release whose persistent host verifies a recipe's identity only, never its content. */
const IDENTITY_ONLY_HOST_SINCE = "2.0.0-alpha.36";
/** The first release whose code reads each recipe manifest contract. */
const RECIPE_CONTRACT_SINCE: Readonly<Record<number, string>> = { 1: "0.0.0", 2: "2.0.0-alpha.30" };
const DEFAULT_STARTUP_CONCURRENCY = 1;
const DEFAULT_SHUTDOWN_CONCURRENCY = 8;
const DEFAULT_LOG_LIMIT = 500;
export interface PendingDataMigration {
    readonly report: ZelavisProjectDataMigration;
    readonly empty: boolean;
}
/**
 * Called only after `commitDataSwap` succeeds. An empty migrated database (zero documents, schemas,
 * carried events, or dropped entries) has no user data worth keeping as a manual pre-upgrade backup,
 * so remove the empty backup directory once the swap is safely committed. Non-empty databases keep
 * their pre-upgrade backup until the user deletes it explicitly.
 */
export const finalizeMigration = Effect.fn("NodeProjects.finalizeMigration")(function* (
    paths: { readonly zelavis: string },
    pending: PendingDataMigration | undefined,
): Effect.fn.Return<ZelavisProjectDataMigration | undefined> {
    if (!pending) return undefined;
    if (pending.empty && pending.report.retained) {
        yield* removeRetainedData(paths, pending.report.retained).pipe(Effect.orElseSucceed(() => undefined));
        const { retained: _retained, ...cleaned } = pending.report;
        return cleaned;
    }
    return pending.report;
});
function isMissingFileError(error: unknown): boolean {
    error = unwrapFailure(error);
    return Boolean(error &&
        typeof error === "object" &&
        "code" in error &&
        error.code === "ENOENT");
}
function positiveInteger(value: number | undefined, fallback: number): number {
    if (value === undefined || !Number.isFinite(value)) {
        return fallback;
    }
    return Math.max(1, Math.floor(value));
}
export function formatProjectProcessExitError(input: {
    code: number | null;
    signal: NodeJS.Signals | null;
    logs: readonly ZelavisProjectLogEntry[];
}): string {
    const base = `Project process exited${input.code !== null ? ` with code ${input.code}` : ""}${input.signal ? ` after ${input.signal}` : ""}.`;
    const diagnostic = [...input.logs]
        .reverse()
        .find((entry) => entry.stream === "stderr" &&
        /(?:error|exception|cannot|failed|not found)/i.test(entry.message) &&
        !/^\s*at\s/.test(entry.message))?.message.trim();
    if (!diagnostic) {
        return base;
    }
    const summary = diagnostic.length > 600
        ? `${diagnostic.slice(0, 597)}...`
        : diagnostic;
    return `${base} ${summary} See project logs for full output.`;
}
const restrictDirectoryPermissions = Effect.fn("NodeProjects.restrictDirectoryPermissions")(function* (path: string): Effect.fn.Return<void, TaggedFailure> {
    if (process.platform === "win32")
        return;
    return yield* Effect.catch(Effect.gen(function* () {
        (yield* integration(() => chmod(path, 0o700)));
    }), Effect.fn("NodeProjects.recover")(function* (_error) {
    }));
});
/** Largest single log message retained per Project. */
export const MAX_CHILD_LOG_MESSAGE_BYTES = 8 * 1024;
/**
 * The address a Project announced, if this line is its readiness event.
 *
 * Shared by starting and attaching: a Platform that reconnects to a Project
 * already running learns the address the same way it would have learned it
 * live, by reading the line the Project wrote. Anything else is ordinary
 * output.
 */
function readyUrl(line: string): string | undefined {
    try {
        const event = parseJson(line, objectFields<{
            type?: unknown;
            url?: unknown;
        }>({type: optional(isUnknown), url: optional(isUnknown)}));
        if (event.type !== "ready" || typeof event.url !== "string") return undefined;
        const url = new URL(event.url);
        if (url.protocol !== "http:" || url.hostname !== "127.0.0.1" || !url.port || url.pathname !== "/" || url.username || url.password || url.search || url.hash) return undefined;
        return url.origin;
    }
    catch {
        return undefined;
    }
}
export function createNodeProcessProjectRuntime(options: NodeProcessProjectRuntimeOptions): ZelavisProjectRuntimeDriver {
    const projectsDirectory = resolve(options.directory);
    const startupTimeoutMs = options.startupTimeoutMs ?? DEFAULT_STARTUP_TIMEOUT_MS;
    const startupConcurrency = positiveInteger(options.startupConcurrency, DEFAULT_STARTUP_CONCURRENCY);
    const shutdownConcurrency = positiveInteger(options.shutdownConcurrency, DEFAULT_SHUTDOWN_CONCURRENCY);
    const logLimit = options.logLimit ?? DEFAULT_LOG_LIMIT;
    const runnerPath = fileURLToPath(new URL("../_node-project-runner.js", import.meta.url));
    /**
     * Whether a running host can verify `candidate`'s recipe. From alpha.36 a host checks only identity and digest;
     * an earlier one parses the recipe's manifest with its own code, which knows the contracts of its release.
     */
    const hostReadsRecipe = Effect.fn("NodeProjects.hostReadsRecipe")(function* (runner: string, candidate: { readonly recipe: { readonly name: string; readonly version: string } }) {
        const version = /\/releases\/([^/]+)\/platform\/dist\/adapters\/_node-project-runner\.js$/.exec(runner)?.[1];
        // A checkout's runner is this code; an installed one names its release.
        if (!version || !isExactVersion(version) || compareVersions(version, IDENTITY_ONLY_HOST_SINCE) >= 0) return true;
        const source = yield* integration(() => options.recipePackageDirectory?.(candidate.recipe.name, candidate.recipe.version));
        if (!source) return true;
        const manifest = yield* integration(() => readFile(join(source, "package.json"), "utf8"));
        const contract = yield* evaluate(() => {
            const install = parseJson(manifest, objectFields<{ zelavis?: { project?: { install?: unknown } } }>({ zelavis: optional(objectFields<{ project?: { install?: unknown } }>({ project: optional(objectFields<{ install?: unknown }>({ install: optional(isUnknown) })) })) }), "recipe package.json").zelavis?.project?.install;
            return install && typeof install === "object" && typeof (install as { contract?: unknown }).contract === "number" ? (install as { contract: number }).contract : 1;
        });
        const since = RECIPE_CONTRACT_SINCE[contract];
        return since !== undefined && compareVersions(version, since) >= 0;
    });
    const hostKnowsProjectRole = (runner: string | undefined) => runner === undefined || existsSync(join(dirname(runner), "_node-project-role.js"));
    const installation = describeInstallation(fileURLToPath(new URL("../../cli.js", import.meta.url)));
    const catalogConfiguration = Effect.fn("NodeProjects.catalogConfiguration")(function* () {
        if (options.runtimeCatalog) return options.runtimeCatalog;
        if (installation.kind !== "packaged" || !installation.root) return undefined;
        const directory = join(installation.root, "releases");
        const stats = yield* integration(() => lstat(directory));
        return { directory, rootOwned: stats.uid === 0 };
    });
    const agent = options.agent ??
        createLocalAgentProcessRunner({
            // Beside the Projects it runs, so a Platform restarted against the same
            // data directory finds what the previous one left behind.
            stateDirectory: join(projectsDirectory, ".agent-processes"),
        });
    const processes = new Map<string, NodeProjectProcess>();
    /**
     * Per-runtime Gateway signing secrets.
     *
     * Held only in memory: the secret authenticates the Platform to one child
     * process, so it must not reach the persisted Project record or the System
     * Store, and it dies with the process that issued it.
     */
    const gatewaySecrets = new Map<string, string>();
    let closed = false;
    const closingRuns = new Map<string, Deferred.Deferred<void, TaggedFailure>>();
    function projectDirectory(projectId: string): string {
        return join(projectsDirectory, projectId);
    }
    const runtimeDataDirectory = (id: string) => join(projectDirectory(id), ".zelavis", ...(options.integrationOnly ? ["integration"] : []));
    function appendLog(state: NodeProjectProcess, stream: ZelavisProjectLogEntry["stream"], message: string) {
        const trimmed = message.trimEnd();
        if (!trimmed) {
            return;
        }
        // The log limit counts entries, so a single enormous line could still
        // retain unbounded memory. Truncate explicitly rather than silently.
        const normalized = trimmed.length > MAX_CHILD_LOG_MESSAGE_BYTES
            ? `${trimmed.slice(0, MAX_CHILD_LOG_MESSAGE_BYTES)}… (truncated ${trimmed.length - MAX_CHILD_LOG_MESSAGE_BYTES} bytes)`
            : trimmed;
        state.logs.push({
            timestamp: new Date().toISOString(),
            stream,
            message: normalized,
        });
        if (state.logs.length > logLimit) {
            state.logs.splice(0, state.logs.length - logLimit);
        }
    }
    function stoppedSnapshot(state?: NodeProjectProcess): ZelavisProjectRuntimeSnapshot {
        return {
            status: "stopped",
            stoppedAt: state?.snapshot.stoppedAt ?? new Date().toISOString(),
        };
    }
    const baseCapabilities = {
        independentRuntimeVersion: Boolean(options.runtimeCatalog || installation.kind === "packaged"),
        zeroDowntimeUpdates: true,
        movable: false,
        liveMigration: false,
        secureIsolation: false,
        resourceLimits: false,
        persistentFilesystem: true,
        statelessRuntimeReplicas: false,
        managedStorage: true,
        managedDatabase: true,
        databaseReplication: false,
        tenantPlacement: false,
        databaseSharding: false,
        runtimeOwnership: "platform-process" as const,
        survivesControlPlaneRestart: agent.survivesControlPlaneRestart === true,
        description: "Runs each trusted project in a separate Node.js process and data directory. This is operational isolation, not a security sandbox.",
    };
    const capabilitiesFor = (project: Readonly<ZelavisProjectDescriptor>) => isNativeProject(project)
        ? baseCapabilities
        : { ...baseCapabilities, recipeUpdateMode: "engine" as const };
    const adopt = Effect.fn("NodeProjects.adopt")(function* (onlyProjectId?: string) {
            if (!agent.attach)
                return;
            const directories = onlyProjectId ? [onlyProjectId] : ((yield* Effect.orElseSucceed(integration(() => readdir(projectsDirectory, { withFileTypes: true })), () => [])))
                .filter(entry => entry.isDirectory() && !entry.name.startsWith("."))
                .map(entry => entry.name);
            for (const projectId of directories) {
                if (processes.get(projectId)?.process?.running) continue;
                const descriptor = yield* integration(() => readFile(join(projectDirectory(projectId), "project.json"), "utf8"));
                const parsedDescriptor = yield* evaluate(() => parseJson(descriptor, isRecord, "Project descriptor"));
                if (parsedDescriptor.kind === "frontend") continue;
                if (parsedDescriptor.kind === "zelavis") {
                    if (options.integrationOnly || !isNativeProjectDescriptor(parsedDescriptor) && !isPreRoleProjectDescriptor(parsedDescriptor)) continue;
                } else {
                    const frozenManifest = yield* integration(() => readFile(join(projectDirectory(projectId), ".zelavis", "recipe", "package", "package.json"), "utf8")).pipe(Effect.catchIf(isMissingFileError, () => Effect.void));
                    if (frozenManifest) {
                        const customRuntime = yield* evaluate(() => Boolean(JSON.parse(frozenManifest).zelavis?.project?.runtime));
                        if (options.integrationOnly ? !customRuntime : customRuntime) continue;
                    }
                }
                const attached = yield* integration(() => agent.attach!(projectId));
                for (const { process: child, command, replay } of attached) {
                    const runner = command.args?.[0];
                    if (!runner?.endsWith("/_node-project-runner.js") || command.cwd !== projectDirectory(projectId) ||
                        command.args?.includes("--integration") !== (options.integrationOnly === true)) continue;
                    if (child.workloadId !== projectId) return yield* new IntegrationFailure(new Error("Agent returned a runtime for another Project."));
                    if (!child.listen || !child.write) return yield* new IntegrationFailure(new Error("Agent cannot authenticate re-keying of this persistent Project host."));
                    const state: NodeProjectProcess = {
                        process: child,
                        runner,
                        logs: [],
                        snapshot: { status: "running" },
                        stopping: false,
                    };
                    state.control = createNodeRuntimeClient(child, startupTimeoutMs);
                    processes.set(projectId, state);
                    for (const { stream, line } of replay) {
                        const url = readyUrl(line);
                        if (url) {
                            state.snapshot = { status: "running", url };
                            continue;
                        }
                        appendLog(state, stream, line);
                    }
                    appendLog(state, "system", state.snapshot.url
                        ? `Re-attached to a running Project at ${state.snapshot.url}.`
                        : "Re-attached to a running Project whose address is no longer in the Agent's buffer.");
                    child.listen?.(({ stream, line }) => {
                        if (stream === "stdout" && state.control?.accept(line)) return;
                        const url = readyUrl(line);
                        if (url) {
                            state.snapshot = { status: "running", url };
                            appendLog(state, "system", `Project ready at ${url}.`);
                            return;
                        }
                        appendLog(state, stream, line);
                    });
                    void child.exit.then(({ code, signal, requested }) => {
                        state.control?.exited();
                        const stoppedAt = new Date().toISOString();
                        state.snapshot =
                            requested || state.stopping || code === 0
                                ? { status: "stopped", stoppedAt }
                                : {
                                    status: "failed",
                                    stoppedAt,
                                    error: formatProjectProcessExitError({
                                        code,
                                        signal: signal as NodeJS.Signals | null,
                                        logs: state.logs,
                                    }),
                                };
                    });
                    if (command.control) {
                        const deadline = Date.now() + startupTimeoutMs;
                        while (true) {
                            const ready = yield* integration(() => lstat(command.control!.credentialsFile)).pipe(
                                Effect.as(true), Effect.catchIf(isMissingFileError, () => Effect.succeed(false)));
                            if (ready) break;
                            if (!child.running || Date.now() >= deadline) return yield* new IntegrationFailure(new Error("Recovered Project host did not publish private control before its startup deadline."));
                            yield* Effect.sleep(25);
                        }
                    }
                    const secret = createGatewayAuthoritySecret();
                    const reply = yield* state.control.request({ action: "rotate-key", secret });
                    if (reply.type !== "key-rotated") return yield* new IntegrationFailure(new Error("Project host did not acknowledge Gateway re-keying."));
                    const url = readyUrl(JSON.stringify({ type: "ready", url: reply.url }));
                    if (!url) return yield* new IntegrationFailure(new Error("Project host did not report its persistent ingress address."));
                    state.snapshot = { ...state.snapshot, status: "running", url };
                    gatewaySecrets.set(projectId, secret);
                }
            }
        });
    /** The migration a native App's `prepare` made, until the upgrade that needed it is recorded and `commitUpgrade` reports it. */
    const migrations = new Map<string, PendingDataMigration>();
    /**
     * What `prepareData` verified for a Project's coming migration and start, made before its requests are held. It is read only by
     * that Project's own migration and start, dropped when the migration ends, and ignored once five minutes old: the next
     * operation, and any later start, hashes the engines afresh.
     */
    const prefetchedEngines = new Map<string, { readonly at: number; readonly artifacts: VerifiedRuntimeArtifacts }>();
    const PREFETCH_LIFE_MS = 300_000;
    const prefetchedFor = (projectId: string): VerifiedRuntimeArtifacts => {
        const found = prefetchedEngines.get(projectId);
        return found !== undefined && Date.now() - found.at < PREFETCH_LIFE_MS ? new Map(found.artifacts) : new Map();
    };
    /** Where this driver's database lives: a native App's `.zelavis`, a managed app's bound App under `.zelavis/integration`. */
    const dataRoot = (projectId: string) => join(projectDirectory(projectId), ".zelavis", ...(options.integrationOnly ? ["integration"] : []));
    const stampNow = () => new Date().toISOString().replace(/[-:.]/g, "");
    /**
     * Migrates a native App's data when the engine it moves to writes another layout, and says whether it did. The Project is
     * stopped; its data is exported by the engine that wrote it, recreated by the current one, verified, and swapped in with the
     * old data kept beside it. Nothing is migrated when the layouts agree or the Project has no database yet.
     */
    const migrateLayout = Effect.fn("NodeProjects.migrateLayout")(function* (root: string, catalog: ReturnType<typeof createNodeRuntimeCatalog>, previous: { readonly version: string; readonly digest?: string }, target: { readonly version: string }, onPhase?: (phase: string) => void) {
        const paths = { zelavis: root }, stamp = stampNow();
        // Without a recorded engine no upgrade was recorded either, so an unsettled swap belongs to one that did not finish.
        yield* previous.digest === undefined ? undoDataSwap(paths, stamp) : settleDataSwap(paths, yield* catalog.dataFormat(previous.version), stamp);
        const written = previous.digest === undefined ? yield* unlockedDataFormat(root) : yield* catalog.dataFormat(previous.version);
        const from = yield* dataFormatOnDisk(paths, written);
        const to = yield* catalog.dataFormat(target.version);
        if (from === to) return undefined;
        const shards = join(root, "data", "primary", "shards");
        const hasDatabase = yield* integration(() => lstat(shards)).pipe(Effect.as(true), Effect.catch(() => Effect.succeed(false)));
        if (!hasDatabase) {
            // Nothing to bring forward: whatever the new engine creates here is its own layout.
            yield* recordDataLayout(paths, to);
            return undefined;
        }
        const earlier = yield* previous.digest === undefined ? catalog.exporterForUnlocked(previous.version, from)
            : catalog.resolve({ version: previous.version, digest: previous.digest }, "project", {}, {}).pipe(
                Effect.map(engine => ({ executable: engine.executable, platform: join(engine.cwd, "platform") })));
        onPhase?.("verify the earlier engine");
        const work = join(root, `migration-${stamp}`);
        const report = yield* migrateDataLayout({ sourceShards: shards, sourceFormat: from, workDirectory: work, oldNode: earlier.executable, oldPlatform: earlier.platform, ...(onPhase ? { onPhase } : {}),
            exportWorker: fileURLToPath(new URL("../storage/_data-export-worker.js", import.meta.url)) });
        onPhase?.("recreate and verify the data");
        const { retained } = yield* swapInMigratedData(paths, { migratedShards: report.shardsDirectory, from, to, stamp, engine: previous.version }).pipe(Effect.onError(() => undoDataSwap(paths, stamp).pipe(Effect.orElseSucceed(() => false))));
        onPhase?.("swap in the migrated data");
        // What the migration changed that a person should know: kept with the retained data, shown by the dashboard.
        yield* integration(() => writeFile(join(root, `data-migration-report-${stamp}.json`), `${JSON.stringify({ from, to, retained, ...report, shardsDirectory: undefined }, null, 2)}\n`, { mode: 0o600 }));
        yield* integration(() => rm(work, { recursive: true, force: true }));
        const empty = report.documents === 0 && report.schemas === 0 && report.eventsCarried === 0 && Object.keys(report.dropped).length === 0;
        const summary: ZelavisProjectDataMigration = {
            from, to, tenants: report.tenants, collections: report.collections, documents: report.documents,
            eventsCarried: report.eventsCarried, tenantsWithoutHistory: report.tenantsWithoutHistory,
            documentsWithHistoryDropped: report.documentsWithHistoryDropped, retained,
        };
        return { report: summary, empty } satisfies PendingDataMigration;
    });
    const launch = Effect.fn("NodeProjects.start")(function* (project: Parameters<NonNullable<ZelavisProjectRuntimeDriver["start"]>>[0], placement: Parameters<NonNullable<ZelavisProjectRuntimeDriver["start"]>>[1], role: ProjectLeaseRole, startOptions?: ZelavisProjectStartOptions) {
            if (closed) {
                return yield* new IntegrationFailure(new Error("The Node project runtime is shutting down."));
            }
            // A lost start reply can leave an unbound durable host. Reuse its
            // exact identity and private control before considering another spawn.
            // Where a start spends its time before the process exists, written to the Project's log once it does.
            const laps: string[] = [];
            let lapAt = Date.now();
            const lap = (name: string) => { const now = Date.now(); laps.push(`${name} ${now - lapAt} ms`); lapAt = now; };
            if (!processes.get(project.id)?.process?.running) yield* adopt(project.id);
            lap("adopt");
            const current = processes.get(project.id);
            if (current?.process?.running && current.snapshot.status === "standby") {
                if (role === "standby") return current.snapshot;
                // The Agent binds a Project's placement when its process starts and has no way to give a running one a placement,
                // so the standby does not become the writer in place: it is stopped and the Project starts again here under
                // the placement it was given, taking the lease as this node's own next epoch. The standby keeps the lease as
                // it stops (`releaseOnClose: false`): released, the standby it named could promote in between.
                appendLog(current, "system", "Replacing the standby process with the writer.");
                yield* driver.stop(project.id);
            }
            if (role === "standby" && options.leaseEnvironment === undefined && startOptions?.leaseEnvironment === undefined) {
                return yield* new IntegrationFailure(new Error(`Project "${project.id}" cannot run as a standby: this node is not lease-guarded.`));
            }
            if (current?.process?.running &&
                (current.snapshot.status === "starting" || current.snapshot.status === "running")) {
                // A managed app's private App follows its control plane engine.
                // Its recipe lock and public app processes remain independent.
                // The persistent host journal is the sole engine selection;
                // interrupted replacement recovers through that same journal.
                if (options.integrationOnly && current.control && !current.convergenceHeld && current.boundEngineVersion !== ZELAVIS_VERSION) {
                    const status = yield* current.control.request({ action: "status" });
                    const previous = yield* evaluate(() => {
                        const release = status.release as RuntimeRelease;
                        if (status.requiresRecovery === true || !release || typeof release.version !== "string" || !/^sha256:[a-f0-9]{64}$/.test(release.digest))
                            throw new Error("Bound Project runtime requires fenced recovery before engine convergence.");
                        return release;
                    });
                    if (previous.version !== ZELAVIS_VERSION) {
                        const catalog = yield* catalogConfiguration();
                        if (catalog) {
                            const installed = createNodeRuntimeCatalog(catalog);
                            // The Platform update never moves a Project across a data-layout change: its own recipe upgrade does.
                            const convergence = engineConvergence({ from: yield* dataFormatOnDisk({ zelavis: join(projectDirectory(project.id), ".zelavis", "integration") }, yield* installed.dataFormat(previous.version)), to: CURRENT_FORMAT });
                            if (!convergence.converge) {
                                current.convergenceHeld = true;
                                appendLog(current, "system", `Staying on Zelavis ${previous.version}. ${convergence.reason}`);
                                return current.snapshot;
                            }
                            yield* installed.select(ZELAVIS_VERSION);
                        }
                        const target = { version: ZELAVIS_VERSION, digest: previous.digest };
                        const { record } = yield* verifyNodeProjectRelease(projectDirectory(project.id), project.id, target);
                        const canonical = yield* integration(() => readFile(join(projectDirectory(project.id), "project.json"), "utf8"));
                        const unchanged = yield* evaluate(() => {
                            const value = parseJson(canonical, isRecord, "Project descriptor");
                            const valueRecipe = isRecord(value.recipe) ? value.recipe : undefined;
                            const valueArtifact = valueRecipe && isRecord(valueRecipe.artifact) ? valueRecipe.artifact : undefined;
                            const recordRecipe = isRecord(record.recipe) ? record.recipe : undefined;
                            const recordArtifact = recordRecipe && isRecord(recordRecipe.artifact) ? recordRecipe.artifact : undefined;
                            return value.id === project.id &&
                                valueRecipe !== undefined && recordRecipe !== undefined &&
                                valueRecipe.name === recordRecipe.name &&
                                valueRecipe.version === recordRecipe.version &&
                                valueArtifact?.digest === recordArtifact?.digest;
                        });
                        // Convergence never changes recipe selection. Refuse a
                        // pending canonical recipe swap rather than adopting it.
                        if (!unchanged) return yield* new IntegrationFailure(new Error("Bound Project recipe recovery must finish before engine convergence."));
                        const reply = yield* current.control.request({ action: "replace", release: target, commit: true }, {
                            timeoutMs: 150_000,
                            commit: Effect.fn("NodeProjects.commitBoundEngine")(function* (selected, generation) {
                                if (!Number.isSafeInteger(generation) || generation < 1 || selected.digest !== previous.digest ||
                                    selected.version !== previous.version && selected.version !== target.version)
                                    return yield* new IntegrationFailure(new Error("Bound Project host requested an unqualified engine selection."));
                                // Identical immutable recipe content needs no
                                // canonical rewrite or second registry record.
                            }),
                        });
                        if (reply.type !== "replaced") return yield* new IntegrationFailure(new Error("Bound Project host did not acknowledge engine convergence."));
                    }
                    current.boundEngineVersion = ZELAVIS_VERSION;
                }
                return current.snapshot;
            }
            const directory = projectDirectory(project.id);
            yield* Effect.catch(integration(() => readFile(join(directory, "project.json"), "utf8")), Effect.fn("NodeProjects.recover")(function* (error) {
                if (isMissingFileError(error)) {
                    return (yield* new IntegrationFailure(new Error(`Project "${project.id}" has not been prepared.`)));
                }
                return (yield* error);
            }));
            const catalogOptions = yield* catalogConfiguration();
            // Both the engine this start selects and the host it executes are the same immutable tree when the Project follows the
            // Platform: it is verified once for this start (or reused from `prepareData`, at most five minutes old), and the
            // next start verifies it again.
            const verifiedHere = prefetchedFor(project.id);
            let heldReason: string | undefined;
            const engine = options.integrationOnly
                ? { createdWith: ZELAVIS_VERSION, runtime: catalogOptions ? yield* Effect.gen(function* () {
                    const installed = createNodeRuntimeCatalog(catalogOptions, verifiedHere);
                    // A cold start follows the Platform too, except across a data-layout change; see `chooseBoundEngine`.
                    const chosen = yield* chooseBoundEngine({ journalFile: join(directory, ".zelavis", "integration", "runtime-handover.json"), layoutRoot: join(directory, ".zelavis", "integration"), catalog: installed });
                    heldReason = chosen.heldReason;
                    return yield* installed.select(chosen.version);
                }) : undefined }
                : yield* readCreationEngine(directory);
            lap("choose and verify the engine");
            // A crash between a migration's swap and the record of the upgrade that needed it is settled before the data is opened.
            if (!options.integrationOnly && catalogOptions && engine.runtime) {
                yield* settleDataSwap({ zelavis: join(directory, ".zelavis") }, yield* createNodeRuntimeCatalog(catalogOptions).dataFormat(engine.runtime.version), stampNow());
            }
            let executable = process.execPath, selectedRunner = runnerPath;
            if (catalogOptions) {
                if (!engine.runtime) return yield* new IntegrationFailure(new Error("Installed Project has no exact runtime engine lock; prepare it before starting."));
                // The host is supervision/control plumbing of this Platform.
                // Its workers still execute the Project's exact locked engine
                // and private Node through the catalog inside that host.
                const catalog = createNodeRuntimeCatalog(catalogOptions, verifiedHere);
                const execution = yield* catalog.resolve(yield* catalog.select(ZELAVIS_VERSION), "project", {}, {});
                executable = execution.executable;
                selectedRunner = join(execution.cwd, "platform", "dist", "adapters", "_node-project-runner.js");
            }
            lap("verify the Platform's engine");
            const initial = yield* freezeNodeProjectRelease(directory, directory, engine.runtime?.version ?? ZELAVIS_VERSION);
            lap("freeze the release");
            const state: NodeProjectProcess = {
                ...(options.integrationOnly ? { boundEngineVersion: engine.runtime?.version ?? ZELAVIS_VERSION } : {}),
                ...(heldReason !== undefined ? { convergenceHeld: true } : {}),
                runner: selectedRunner,
                logs: current?.logs ?? [],
                snapshot: { status: "starting" },
                stopping: false,
            };
            processes.set(project.id, state);
            appendLog(state, "system", `Starting ${project.name} with ${driver.name}. Before the process: ${laps.join(", ")}.`);
            if (heldReason !== undefined) appendLog(state, "system", `Staying on Zelavis ${state.boundEngineVersion}. ${heldReason}`);
            // A fresh secret per start: a restarted runtime never accepts envelopes
            // signed for its previous process.
            const gatewaySecret = createGatewayAuthoritySecret();
            gatewaySecrets.set(project.id, gatewaySecret);
            // The integration host shares the Project but not its database: it never holds the writer lease.
            const leaseEnvironment = options.integrationOnly ? undefined
                : startOptions?.leaseEnvironment ?? (options.leaseEnvironment === undefined ? undefined : yield* integration(() => options.leaseEnvironment!(project.id, role)));
            const appShardEnvironment = options.integrationOnly || role !== "writer" ? undefined
                : startOptions?.appShardEnvironment ?? (placement && options.appShardEnvironment ? yield* integration(() => options.appShardEnvironment!(project.id, placement)) : undefined);
            const ready = Deferred.makeUnsafe<ZelavisProjectRuntimeSnapshot, TaggedFailure>();
            function finish(error?: Error, snapshot?: ZelavisProjectRuntimeSnapshot) {
                if (error) Deferred.doneUnsafe(ready, Effect.fail(new IntegrationFailure(error)));
                else if (snapshot) Deferred.doneUnsafe(ready, Effect.succeed(snapshot));
            }
            return yield* Effect.uninterruptibleMask(restore => Effect.gen(function* () {
            const child = yield* integration(() => agent.start({
                // A standby holds no placement, so it is not the Project's own Agent workload (see `standbyWorkloadId`).
                workloadId: role === "standby" ? standbyWorkloadId(project.id) : project.id,
                ...(placement && role === "writer" ? { placement } : {}),
                executable,
                // Visible identity lets process diagnostics distinguish hosts
                // without inspecting their private environment or credentials.
                args: [selectedRunner, ...(options.integrationOnly ? ["--integration"] : []), "--project-root", directory],
                cwd: directory,
                control: nodeProjectControlPaths(directory, options.integrationOnly),
                env: {
                    ...projectProcessEnvironment(),
                    PORT: "0",
                    ZELAVIS_PROJECT_GATEWAY_SECRET: gatewaySecret,
                    ZELAVIS_PROJECT_ID: project.id,
                    ...(leaseEnvironment ?? {}),
                    ...(appShardEnvironment ?? {}),
                    ZELAVIS_PROJECT_DATA_DIR: join(directory, ".zelavis"),
                    ZELAVIS_PROJECT_INITIAL_RELEASE: JSON.stringify(initial),
                    ...(catalogOptions ? { ZELAVIS_RUNTIME_RELEASES_DIR: catalogOptions.directory, ZELAVIS_RUNTIME_ROOT_OWNED: String(catalogOptions.rootOwned) } : {}),
                    ZELAVIS_UI_DEV_SERVER: "",
                },
            }, {
                onOutput: ({ stream, line }) => {
                    if (stream === "stderr") {
                        appendLog(state, "stderr", line);
                        return;
                    }
                    if (state.control?.accept(line)) return;
                    // The readiness handshake: the child announces the address it
                    // actually bound, because it was started on port 0 and the
                    // Platform cannot know the port until it says so.
                    const url = readyUrl(line);
                    if (url) {
                        const snapshot: ZelavisProjectRuntimeSnapshot = {
                            status: role === "standby" ? "standby" : "running",
                            url,
                            startedAt: new Date().toISOString(),
                        };
                        state.snapshot = snapshot;
                        appendLog(state, "system", role === "standby" ? `Project standing by at ${url}.` : `Project ready at ${url}.`);
                        finish(undefined, snapshot);
                        return;
                    }
                    appendLog(state, "stdout", line);
                },
                onExit: ({ code, signal, requested }) => {
                    state.control?.exited();
                    const stoppedAt = new Date().toISOString();
                    if (requested || state.stopping || code === 0) {
                        state.snapshot = { status: "stopped", stoppedAt };
                    }
                    else {
                        state.snapshot = {
                            status: "failed",
                            stoppedAt,
                            error: formatProjectProcessExitError({
                                code,
                                signal: signal as NodeJS.Signals | null,
                                logs: state.logs,
                            }),
                        };
                    }
                    appendLog(state, "system", state.snapshot.error ?? "Project stopped.");
                    finish(state.snapshot.status === "failed"
                        ? new Error(state.snapshot.error)
                        : new Error(`Project "${project.id}" stopped before becoming ready.`));
                },
            }));
            state.process = child;
            state.control = createNodeRuntimeClient(child, startupTimeoutMs);
            return yield* restore(Deferred.await(ready).pipe(
                Effect.timeoutOrElse({ duration: startupTimeoutMs,
                    orElse: () => Effect.fail(new IntegrationFailure(new Error(`Project "${project.id}" did not become ready within ${startupTimeoutMs}ms. ${state.logs.slice(-8).map(entry => entry.message).join(" ")}`))) }),
                Effect.onError(cause => Effect.gen(function* () {
                    state.stopping = true;
                    yield* integration(() => child.stop({ graceMs: 2000 })).pipe(Effect.ignore);
                    gatewaySecrets.delete(project.id);
                    state.snapshot = { status: "failed", stoppedAt: new Date().toISOString(), error: String(unwrapFailure(Cause.squash(cause))) };
                    appendLog(state, "system", state.snapshot.error!);
                })),
            ));
            }));
        });
    const driver: EffectOperations<ZelavisProjectRuntimeDriver> = {
        name: "node-process",
        runtimeKinds: Object.freeze(["native"]),
        defaultRuntimeKind: "native",
        startupConcurrency,
        // The Project's persistent host must read the release it hands over to. One started by a Platform from before the
        // direct Project role reads only recipe locks, so that Project is stopped for its upgrade and starts under this host.
        supportsLiveUpdate: (project) => !isNativeProject(project) || hostKnowsProjectRole(processes.get(project.id)?.runner),
        capabilities: (project) => capabilitiesFor(project),
        versions: Effect.fn("NodeProjects.versions")(function* (project) {
            const configuration = yield* catalogConfiguration();
            if (options.integrationOnly && configuration && project) {
                // A managed app's bound App follows the Platform; what the card needs is whether its data layout does yet.
                const catalog = createNodeRuntimeCatalog(configuration);
                const root = join(projectDirectory(project.id), ".zelavis", "integration");
                const selected = yield* readNodeRuntimeJournalSelection(join(root, "runtime-handover.json"));
                const currentDataFormat = selected === undefined ? undefined
                    : yield* dataFormatOnDisk({ zelavis: root }, yield* catalog.dataFormat(selected.version)).pipe(Effect.orElseSucceed(() => undefined));
                return { selectable: false, reason: "This recipe manages its own runtime version.", versions: [],
                    ...(currentDataFormat === undefined ? {} : { currentDataFormat, latestDataFormat: CURRENT_FORMAT }) };
            }
            if (!configuration || (project && (!isNativeProject(project) || project.runtimeKind !== "native")))
                return { selectable: false, reason: "Engine version selection requires an installer-managed native Zelavis Project.", versions: [] };
            const catalog = createNodeRuntimeCatalog({ ...configuration, requireProjectRole: true });
            const listed = yield* catalog.list();
            const created = project ? yield* readCreationEngine(projectDirectory(project.id)) : undefined;
            const current = created?.runtime?.version ?? (project && created ? project.engineVersion : undefined);
            // The engine a Project is locked to keeps running it, also one from before the direct Project role. No other Project may move to that one.
            const installed = listed.some(value => value.version === current && value.status !== "available") ? yield* createNodeRuntimeCatalog(configuration).list() : listed;
            const versions = listed.map(value => value.version === current ? installed.find(entry => entry.version === current) ?? value : value);
            const currentDataFormat = project && current
                ? yield* dataFormatOnDisk({ zelavis: join(projectDirectory(project.id), ".zelavis") }, created?.runtime ? yield* catalog.dataFormat(current) : yield* unlockedDataFormat(join(projectDirectory(project.id), ".zelavis"))).pipe(Effect.orElseSucceed(() => undefined))
                : undefined;
            return { selectable: true, current, ...(currentDataFormat === undefined ? {} : { currentDataFormat }), latest: versions.find(value => value.status === "available")?.version, versions };
        }),
        resolveVersion: Effect.fn("NodeProjects.resolveVersion")(function* (project, version) {
            const configuration = yield* catalogConfiguration();
            if (!configuration || !isNativeProject(project) || project.runtimeKind !== "native") {
                if (version !== undefined) return yield* Effect.fail(new ZelavisProjectValidationError("Engine version selection requires an installer-managed native Zelavis Project."));
                return undefined;
            }
            const catalog = createNodeRuntimeCatalog({ ...configuration, requireProjectRole: true }, new Map());
            const selected = yield* (version === undefined ? catalog.latest() : catalog.select(version)).pipe(Effect.mapError(error => new ZelavisProjectValidationError(error.message)));
            return { engineVersion: selected.version };
        }),
        prepareUpdate: Effect.fn("NodeProjects.prepareUpdate")(function* (previous, candidate, placement) {
            // A managed app's integration host outlives Platform updates by design (its supervision is kept
            // through them), and it loads and validates recipes with its own code. About to load a new recipe,
            // one still running an earlier release's runner would judge it by older rules, so it is replaced
            // first; the app's own processes are separate and keep serving.
            const existing = processes.get(previous.id);
            if (options.integrationOnly && candidate.recipe && existing?.process?.running && existing.runner !== undefined &&
                !(yield* hostReadsRecipe(existing.runner, { recipe: candidate.recipe }))) {
                appendLog(existing, "system", "Replacing the integration host, which runs an earlier release's code.");
                existing.stopping = true;
                yield* integration(() => existing.process!.stop()).pipe(Effect.uninterruptible);
                gatewaySecrets.delete(previous.id);
                existing.snapshot = stoppedSnapshot(existing);
                yield* driver.start(previous, placement);
            }
            const state = processes.get(previous.id);
            if (!state?.process?.running || !state.control) return yield* new IntegrationFailure(new Error("Project has no running handover host."));
            const before = yield* state.control.request({ action: "status" });
            if (before.requiresRecovery === true) return yield* new IntegrationFailure(new Error("Project host requires fenced recovery before another update."));
            const selected = yield* evaluate(() => {
                const value = before.release as RuntimeRelease;
                if (!value || typeof value.version !== "string" || !/^sha256:[a-f0-9]{64}$/.test(value.digest)) throw new Error("Project host returned an invalid release selection.");
                return value;
            });
            const directory = projectDirectory(previous.id);
            if (options.integrationOnly) {
                if (!candidate.recipe) return yield* new IntegrationFailure(new Error("Managed recipe update requires a recipe lock."));
                const source = yield* integration(() => options.recipePackageDirectory?.(candidate.recipe.name, candidate.recipe.version));
                if (!source) return yield* new IntegrationFailure(new Error("Managed recipe source is unavailable."));
                return yield* prepareManagedRecipeUpdate(directory, previous, candidate, source, selected);
            }
            const engine = yield* readCreationEngine(directory);
            const installedCatalog = yield* catalogConfiguration();
            if (isNativeProject(candidate)) {
                const catalog = installedCatalog && createNodeRuntimeCatalog({ ...installedCatalog, requireProjectRole: true }, new Map());
                if (catalog) {
                    engine.runtime = yield* catalog.select(candidate.engineVersion);
                }
                const staging = join(directory, ".zelavis", "update-preparation", randomUUID());
                yield* integration(() => mkdir(staging, { recursive: true, mode: 0o700 }));
                return yield* Effect.gen(function* () {
                    yield* integration(() => writeFile(join(staging, "project.json"), JSON.stringify({ ...candidate, engine,
                        runtime: { driver: driver.name, capabilities: driver.capabilities(candidate) } }), { mode: 0o600 }));
                    const target = yield* freezeNodeProjectRelease(directory, staging, engine.runtime?.version ?? candidate.engineVersion);
                    return { mode: "engine" as const, previous: selected, target };
                }).pipe(Effect.ensuring(integration(() => rm(staging, { recursive: true, force: true })).pipe(Effect.orDie)));
            }
            const catalog = installedCatalog && createNodeRuntimeCatalog(installedCatalog, new Map());
            // Parent replacement alone never changes this pin.
            if (catalog && engine.runtime) {
                engine.runtime = yield* catalog.select(engine.runtime.version);
            }
            const staging = join(directory, ".zelavis", "update-preparation", randomUUID());
            yield* integration(() => mkdir(staging, { recursive: true, mode: 0o700 }));
            return yield* Effect.gen(function* () {
                const artifact = yield* integration(() => ensureRecipeArtifact(candidate.recipe, staging, join(staging, ".zelavis"), options.recipePackageDirectory));
                const manifest = yield* integration(() => readFile(join(staging, ".zelavis", "recipe", "package", "package.json"), "utf8"));
                if (yield* evaluate(() => JSON.parse(manifest).zelavis?.project?.runtime !== undefined)) return yield* new IntegrationFailure(new Error("A live App update cannot switch to a recipe with another runtime contract."));
                const recipe = { ...candidate.recipe, artifact };
                yield* integration(() => writeFile(join(staging, "project.json"), JSON.stringify({ ...candidate, recipe, engine,
                    runtime: { driver: driver.name, capabilities: driver.capabilities(candidate) } }), { mode: 0o600 }));
                const target = yield* freezeNodeProjectRelease(directory, staging, engine.runtime?.version ?? ZELAVIS_VERSION);
                return { mode: "engine" as const, previous: selected, target, recipe };
            }).pipe(Effect.ensuring(integration(() => rm(staging, { recursive: true, force: true })).pipe(Effect.orDie)));
        }),
        applyUpdate: Effect.fn("NodeProjects.applyUpdate")(function* (projectId, update, commit) {
            if (update.mode !== (options.integrationOnly ? "integration" : "engine")) return yield* new IntegrationFailure(new Error("Native App handover requires an engine update."));
            const state = processes.get(projectId);
            if (!state?.process?.running || !state.control) return yield* new IntegrationFailure(new Error("Project handover host is not running."));
            const same = (a: RuntimeRelease, b: RuntimeRelease) => a.version === b.version && a.digest === b.digest;
            const current = yield* state.control.request({ action: "status" });
            if (!same(current.release as RuntimeRelease, update.previous)) return yield* new IntegrationFailure(new Error("Project update no longer names the selected previous runtime."));
            const outcome = yield* state.control.request({ action: "replace", release: update.target, commit: true }, {
                timeoutMs: 150_000,
                commit: Effect.fn("NodeProjects.commitUpdate")(function* (selected, generation) {
                    if (!Number.isSafeInteger(generation) || generation < 1) return yield* new IntegrationFailure(new Error("Invalid Project handover generation."));
                    if (!same(selected, update.previous) && !same(selected, update.target)) return yield* new IntegrationFailure(new Error("Project host requested a lock outside this update."));
                    yield* restoreNodeProjectRelease(projectDirectory(projectId), projectId, selected);
                    yield* integration(() => commit(same(selected, update.target) ? "target" : "previous"));
                }),
            });
            if (outcome.type !== "replaced") return yield* new IntegrationFailure(new Error("Project host did not acknowledge handover completion."));
            return state.snapshot;
        }),
        recoverUpdate: Effect.fn("NodeProjects.recoverUpdate")(function* (projectId, update) {
            if (update.mode !== (options.integrationOnly ? "integration" : "engine")) return yield* new IntegrationFailure(new Error("Native App recovery requires an engine update."));
            const state = processes.get(projectId);
            let selected: RuntimeRelease;
            if (state?.process?.running && state.control) {
                const status = yield* state.control.request({ action: "status" });
                if (status.requiresRecovery === true) return yield* new IntegrationFailure(new Error("Project runtime ownership requires fenced recovery."));
                selected = status.release as RuntimeRelease;
            } else {
                yield* proveNodeRuntimeUnowned(runtimeDataDirectory(projectId));
                const source = yield* integration(() => readFile(join(runtimeDataDirectory(projectId), "runtime-handover.json"), "utf8"));
                selected = yield* evaluate(() => {
                    const journal = JSON.parse(source);
                    if (journal.format !== "zelavis-runtime/1" || !Number.isSafeInteger(journal.generation) || journal.generation < 1) throw new Error("Invalid Project runtime recovery journal.");
                    return journal.selected as RuntimeRelease;
                });
            }
            const choice = yield* evaluate(() => {
                if (selected?.version === update.target.version && selected.digest === update.target.digest) return "target" as const;
                if (selected?.version === update.previous.version && selected.digest === update.previous.digest) return "previous" as const;
                throw new Error("Project runtime selection does not belong to its persisted update.");
            });
            yield* restoreNodeProjectRelease(projectDirectory(projectId), projectId, selected);
            return choice;
        }),
        prepare: Effect.fn("NodeProjects.prepare")(function* (project: Parameters<NonNullable<ZelavisProjectRuntimeDriver["prepare"]>>[0], recipe: Parameters<NonNullable<ZelavisProjectRuntimeDriver["prepare"]>>[1]) {
            const directory = projectDirectory(project.id);
            const dataDirectory = join(directory, ".zelavis");
            // Project data and the descriptor are owner-only: on a permissive umask
            // or a shared service account they would otherwise be readable by other
            // local users.
            yield* integration(() => mkdir(dataDirectory, { recursive: true, mode: 0o700 }));
            yield* restrictDirectoryPermissions(directory);
            yield* restrictDirectoryPermissions(dataDirectory);
            yield* integration(() => options.handDownAllowlist?.(dataDirectory));
            const engine = yield* readCreationEngine(directory);
            const catalogOptions = yield* catalogConfiguration();
            const native = isNativeProject(project);
            const preRole = native && !options.integrationOnly && project.engineVersion !== ZELAVIS_VERSION ? yield* readPreRoleDescriptor(directory, project.id, project.engineVersion) : undefined;
            // Without installed releases there is one engine, this one, and every Project runs on it.
            if (preRole && catalogOptions) {
                yield* preparePreRole(directory, project, preRole, catalogOptions);
                return;
            }
            if (native && recipe !== undefined) {
                return yield* Effect.fail(new ZelavisProjectValidationError("Native Zelavis Projects must not be prepared with a recipe lock."));
            }
            if (!native && recipe === undefined) {
                return yield* Effect.fail(new ZelavisProjectValidationError("Recipe-backed Projects require a recipe lock for preparation."));
            }
            let migrated = false;
            if (catalogOptions) {
                const catalog = createNodeRuntimeCatalog({ ...catalogOptions, ...(native ? { requireProjectRole: true as const } : {}) });
                const selected = native
                    ? yield* catalog.select(project.engineVersion)
                    : engine.runtime ? yield* catalog.select(engine.runtime.version) : yield* catalog.latest();
                if (engine.runtime && (!native || project.engineVersion === engine.runtime.version) && engine.runtime.digest !== selected.digest)
                    return yield* new IntegrationFailure(new Error("The installed engine differs from this Project's exact runtime lock."));
                const previousRuntime = engine.runtime ?? (native && !options.integrationOnly ? yield* unlockedEngine(directory) : undefined);
                if (native) yield* keepPreRoleDescriptor(directory);
                engine.runtime = selected;
                if (!options.integrationOnly && previousRuntime !== undefined && previousRuntime.version !== selected.version) {
                    const report = yield* migrateLayout(join(directory, ".zelavis"), createNodeRuntimeCatalog(catalogOptions), previousRuntime, selected);
                    migrated = report !== undefined;
                    if (report) migrations.set(project.id, report);
                }
            }
            yield* Effect.gen(function* () {
                if (native) {
                    yield* integration(() => writeFile(join(directory, "project.json"), `${JSON.stringify({
                        ...project,
                        engine,
                        runtime: {
                            driver: driver.name,
                            capabilities: driver.capabilities(project),
                        },
                    }, null, 2)}\n`, { encoding: "utf8", mode: 0o600 }));
                } else {
                    const artifact = yield* integration(() => ensureRecipeArtifact(recipe!, directory, dataDirectory, options.recipePackageDirectory));
                    yield* integration(() => writeFile(join(directory, "project.json"), `${JSON.stringify({
                        ...project,
                        recipe: {
                            ...(recipe! satisfies ZelavisProjectRecipeLock),
                            artifact,
                        },
                        engine,
                        runtime: {
                            driver: driver.name,
                            capabilities: driver.capabilities(project),
                        },
                    }, null, 2)}\n`, { encoding: "utf8", mode: 0o600 }));
                }
            // The migrated data goes back if the lock that makes it current could not be written.
            }).pipe(Effect.onError(() => migrated ? undoDataSwap({ zelavis: join(directory, ".zelavis") }, stampNow()).pipe(Effect.orElseSucceed(() => false)) : Effect.void));
        }),
        /**
         * Brings a managed app's bound App across a data-layout change, whether or not its recipe changes. The bound host is stopped,
         * the data migrated by the engine that wrote it and swapped in, and the host started again, which follows the Platform's engine
         * now that the data agrees. If it does not start, the old data and engine come back. Undefined when nothing needed migrating.
         */
        /** See `ZelavisProjectRuntimeDriver.prepareData`: verifies, outside the hold, the two engines a migration and the start after it execute. */
        prepareData: Effect.fn("NodeProjects.prepareData")(function* (project: ZelavisProjectRecord) {
            if (!options.integrationOnly) return;
            const configuration = yield* catalogConfiguration();
            if (!configuration) return;
            const root = join(projectDirectory(project.id), ".zelavis", "integration");
            const selected = yield* readNodeRuntimeJournalSelection(join(root, "runtime-handover.json"));
            if (selected === undefined) return;
            const artifacts: VerifiedRuntimeArtifacts = new Map();
            const catalog = createNodeRuntimeCatalog(configuration, artifacts);
            const layout = yield* dataLayoutOnDisk({ zelavis: root }, yield* catalog.dataFormat(selected.version));
            if (layout.format === CURRENT_FORMAT) return;
            const began = Date.now();
            const earlier = layout.engine ?? selected.version;
            yield* catalog.select(earlier);
            yield* catalog.select(ZELAVIS_VERSION);
            prefetchedEngines.set(project.id, { at: Date.now(), artifacts });
            // Before the hold, but inside the upgrade request: its time is written down so a slow one says where it went.
            const live = processes.get(project.id);
            if (live) appendLog(live, "system", `Verified Zelavis ${earlier} and ${ZELAVIS_VERSION} for the data migration in ${Date.now() - began} ms.`);
        }),
        migrateData: Effect.fn("NodeProjects.migrateData")(function* (project: ZelavisProjectRecord, placement?: Parameters<NonNullable<ZelavisProjectRuntimeDriver["start"]>>[1]) {
            if (!options.integrationOnly) return undefined;
            const configuration = yield* catalogConfiguration();
            if (!configuration) return undefined;
            // One operation: the earlier engine is verified once, however often it is named. The Platform's own engine is not
            // executed here (the migration opens the data in this process); the start that follows verifies it before it runs it.
            const catalog = createNodeRuntimeCatalog(configuration, prefetchedFor(project.id));
            const root = join(projectDirectory(project.id), ".zelavis", "integration");
            const selected = yield* readNodeRuntimeJournalSelection(join(root, "runtime-handover.json"));
            if (selected === undefined) return undefined;
            const layout = yield* dataLayoutOnDisk({ zelavis: root }, yield* catalog.dataFormat(selected.version));
            if (layout.format === CURRENT_FORMAT) return undefined;
            const held = yield* catalog.select(layout.engine ?? selected.version);
            const existing = processes.get(project.id);
            // Each phase's duration goes to the Project's log, so a migration that outlasts a caller's deadline says where it spent it.
            const began = Date.now();
            let phaseAt = began;
            const phase = (name: string) => { const now = Date.now(); const line = `Data migration phase "${name}" took ${now - phaseAt} ms (${now - began} ms in all).`; phaseAt = now; const live = processes.get(project.id); if (live) appendLog(live, "system", line); };
            if (existing?.process?.running) {
                appendLog(existing, "system", `Stopping the bound App to migrate its data from layout ${layout.format} to ${CURRENT_FORMAT}.`);
                existing.stopping = true;
                yield* integration(() => existing.process!.stop()).pipe(Effect.uninterruptible);
                gatewaySecrets.delete(project.id);
                existing.snapshot = stoppedSnapshot(existing);
            }
            phase("stop bound host");
            const pending = yield* migrateLayout(root, catalog, held, { version: ZELAVIS_VERSION }, phase);
            phase("report and clean up");
            const migrated = pending !== undefined;
            const paths = { zelavis: root };
            // The host now starts on the Platform's engine; if it cannot, the old data and the engine that wrote it return.
            // A stopped Project's host stays stopped; its next start follows the layout on disk.
            if (existing?.process?.running === true || project.runtime.status === "running") {
                yield* migrated
                    ? startOnSwappedData(paths, stampNow(), driver.start(project, placement), driver.start(project, placement))
                    : driver.start(project, placement);
            }
            phase("start bound host");
            yield* commitDataSwap(paths);
            phase("commit swap");
            return yield* finalizeMigration(paths, pending);
        }, (operation, project) => operation.pipe(Effect.ensuring(Effect.sync(() => { prefetchedEngines.delete(project.id); })))),
        // The upgrade was recorded, or was not: either way the swap it made is settled, never half-kept.
        commitUpgrade: Effect.fn("NodeProjects.commitUpgrade")(function* (projectId: string) {
            if (options.integrationOnly) return undefined;
            const paths = { zelavis: join(projectDirectory(projectId), ".zelavis") };
            yield* commitDataSwap(paths);
            const pending = migrations.get(projectId);
            migrations.delete(projectId);
            return yield* finalizeMigration(paths, pending);
        }),
        retainedData: Effect.fn("NodeProjects.retainedData")(function* (projectId: string) {
            return yield* listRetainedData({ zelavis: dataRoot(projectId) });
        }),
        removeRetainedData: Effect.fn("NodeProjects.removeRetainedData")(function* (projectId: string, name: string) {
            yield* removeRetainedData({ zelavis: dataRoot(projectId) }, name);
        }),
        cloneData: Effect.fn("NodeProjects.cloneData")(function* (input) {
            return yield* integration(() => cloneNativeProjectData({
                sourceDataRoot: dataRoot(input.source.id),
                targetDataRoot: dataRoot(input.target.id),
                sourceProjectId: input.source.id,
                targetProjectId: input.target.id,
                includeMedia: input.includeMedia,
                pauseWorkloads: input.pauseWorkloads,
                mask: input.mask,
            }));
        }),
        abandonUpgrade: Effect.fn("NodeProjects.abandonUpgrade")(function* (projectId: string) {
            migrations.delete(projectId);
            if (!options.integrationOnly) yield* undoDataSwap({ zelavis: join(projectDirectory(projectId), ".zelavis") }, stampNow());
        }),
        adopt: () => adopt(),
        start: (project, placement, startOptions) => launch(project, placement, "writer", startOptions),
        startStandby: (project, placement, startOptions) => launch(project, placement, "standby", startOptions),
        stop: Effect.fn("NodeProjects.stop")(function* (projectId: Parameters<NonNullable<ZelavisProjectRuntimeDriver["stop"]>>[0]) {
            const state = processes.get(projectId);
            if (!state?.process?.running) {
                const snapshot = stoppedSnapshot(state);
                if (state) {
                    state.snapshot = snapshot;
                }
                return snapshot;
            }
            state.stopping = true;
            state.snapshot = { ...state.snapshot, status: "stopping" };
            appendLog(state, "system", "Stopping project.");
            // Resolves once the process has actually exited, so reporting "stopped"
            // never describes one that is still running.
            yield* integration(() => state.process!.stop()).pipe(Effect.uninterruptible);
            gatewaySecrets.delete(projectId);
            state.snapshot = stoppedSnapshot(state);
            return state.snapshot;
        }),
        quiesceIngress: Effect.fn("NodeProjects.quiesceIngress")(function* (id) {
            const control = processes.get(id)?.control;
            if (!control || (yield* control.request({ action: "status" })).migrationIngress !== true) {
                return yield* new IntegrationFailure(new Error("The running Project host does not support migration ingress drain."));
            }
            const reply = yield* control.request({ action: "quiesce-ingress" }, { timeoutMs: 25_000 });
            if (reply.type !== "ingress-quiesced") return yield* new IntegrationFailure(new Error("The source Project did not confirm ingress drain."));
        }),
        resumeIngress: Effect.fn("NodeProjects.resumeIngress")(function* (id) {
            const control = processes.get(id)?.control;
            if (!control || (yield* control.request({ action: "status" })).migrationIngress !== true) return;
            const reply = yield* control.request({ action: "resume-ingress" });
            if (reply.type !== "ingress-resumed") return yield* new IntegrationFailure(new Error("The source Project did not confirm ingress recovery."));
        }),
        status: Effect.fn("NodeProjects.status")(function* (projectId: Parameters<NonNullable<ZelavisProjectRuntimeDriver["status"]>>[0]) {
            return processes.get(projectId)?.snapshot ?? { status: "stopped" };
        }),
        logs: Effect.fn("NodeProjects.logs")(function* (projectId: Parameters<NonNullable<ZelavisProjectRuntimeDriver["logs"]>>[0]) {
            return [...(processes.get(projectId)?.logs ?? [])];
        }),
        signGatewayAuthority: Effect.fn("NodeProjects.signGatewayAuthority")(function* (projectId: Parameters<NonNullable<ZelavisProjectRuntimeDriver["signGatewayAuthority"]>>[0], claims: Parameters<NonNullable<ZelavisProjectRuntimeDriver["signGatewayAuthority"]>>[1]) {
            const secret = gatewaySecrets.get(projectId);
            // No running child means nothing to authorize against.
            if (!secret)
                return undefined;
            return yield* integration(() => signGatewayDispatch(secret, {
                ...claims,
                nonce: createGatewayAuthorityNonce(),
                expiresAt: Date.now() + ZELAVIS_GATEWAY_AUTHORITY_TTL_MS,
            }));
        }),
        destroy: Effect.fn("NodeProjects.destroy")(function* (projectId: Parameters<NonNullable<ZelavisProjectRuntimeDriver["destroy"]>>[0]) {
            yield* driver.stop(projectId);
            processes.delete(projectId);
            gatewaySecrets.delete(projectId);
            // Retried, bounded: the Platform hands each Project's folder its allow-list after a background
            // refresh, and a write landing mid-removal leaves the last rmdir with ENOTEMPTY.
            yield* integration(() => rm(projectDirectory(projectId), { recursive: true, force: true, maxRetries: 10, retryDelay: 50 }));
        }),
        close: () => singleFlight(closingRuns, "close", () => Effect.gen(function* () {
            closed = true;
            yield* Effect.forEach([...processes.keys()], id => driver.stop(id), { concurrency: shutdownConcurrency, discard: true });
        }), true),
    };
    return defineEffectProjectRuntime(driver);
}
const readCreationEngine = Effect.fn("NodeProjects.readCreationEngine")(function* (projectDirectory: string): Effect.fn.Return<{
    createdWith: string;
    runtime?: RuntimeRelease;
}, TaggedFailure> {
    const raw = yield* integration(() => readFile(join(projectDirectory, "project.json"), "utf8")).pipe(Effect.catchIf(isMissingFileError, () => Effect.void));
    if (raw) {
        return yield* evaluate(() => {
            const record = JSON.parse(raw);
            const engine = record.engine;
            if (!engine || typeof engine.createdWith !== "string") throw new Error("Project descriptor has no engine creation identity.");
            if (engine.runtime && (typeof engine.runtime.version !== "string" || !/^sha256:[a-f0-9]{64}$/.test(engine.runtime.digest))) throw new Error("Malformed exact Project runtime engine lock.");
            return { createdWith: engine.createdWith, ...(engine.runtime ? { runtime: engine.runtime as RuntimeRelease } : {}) };
        });
    }
    return { createdWith: ZELAVIS_VERSION };
});

/** The descriptor a Project's engine from before the direct Project role starts from, kept beside its data once an upgrade replaces it. */
const KEPT_DESCRIPTOR = join(".zelavis", "pre-role-project.json");
const readDescriptorFile = Effect.fn("NodeProjects.readDescriptorFile")(function* (path: string) {
    const source = yield* integration(() => readFile(path, "utf8")).pipe(Effect.catchIf(isMissingFileError, () => Effect.succeed(undefined)));
    return source === undefined ? undefined : yield* evaluate(() => parseJson(source, isRecord, "Project descriptor"));
});
/** The files of `engineVersion` when that engine is one from before the direct Project role: the current ones, or those an upgrade kept. */
const readPreRoleDescriptor = Effect.fn("NodeProjects.readPreRoleDescriptor")(function* (directory: string, projectId: string, engineVersion: string) {
    for (const path of [join(directory, "project.json"), join(directory, KEPT_DESCRIPTOR)]) {
        const value = yield* readDescriptorFile(path);
        if (isPreRoleProjectDescriptor(value) && value.id === projectId && preRoleEngineVersion(value) === engineVersion) return value;
    }
    return undefined;
});
const keepPreRoleDescriptor = Effect.fn("NodeProjects.keepPreRoleDescriptor")(function* (directory: string) {
    const value = yield* readDescriptorFile(join(directory, "project.json"));
    if (isPreRoleProjectDescriptor(value)) yield* writeProjectDescriptor(join(directory, KEPT_DESCRIPTOR), value);
});
/** A Project created before engine locks existed: the release that created it, whose data only an explicit upgrade brings forward. */
const unlockedEngine = Effect.fn("NodeProjects.unlockedEngine")(function* (directory: string) {
    const value = yield* readDescriptorFile(join(directory, "project.json"));
    return isPreRoleProjectDescriptor(value) && value.engine.runtime === undefined ? { version: value.engine.createdWith } : undefined;
});
/** What wrote that Project's data. Data that does not say is from before shards did, or not there yet. */
const unlockedDataFormat = (zelavis: string) => publishedDataFormat(zelavis).pipe(Effect.map(format => format ?? FORMAT_OF_UNLOCKED_PROJECTS));
const writeProjectDescriptor = Effect.fn("NodeProjects.writeDescriptor")(function* (path: string, value: Readonly<Record<string, unknown>>) {
    const temporary = `${path}.${randomUUID()}`;
    yield* integration(() => writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { encoding: "utf8", mode: 0o600 })).pipe(
        Effect.andThen(integration(() => rename(temporary, path))),
        Effect.ensuring(integration(() => rm(temporary, { force: true })).pipe(Effect.orDie)));
});
/** Readies a Project for its locked engine from before the direct Project role: that engine's own descriptor, with what may change under a lock. */
const preparePreRole = Effect.fn("NodeProjects.preparePreRole")(function* (
    directory: string, project: Readonly<ZelavisProjectRecord>, descriptor: PreRoleProjectDescriptor,
    catalog: { readonly directory: string; readonly rootOwned: boolean },
) {
    const locked = descriptor.engine.runtime;
    if (locked) {
        const selected = yield* createNodeRuntimeCatalog(catalog).select(locked.version);
        if (selected.digest !== locked.digest) return yield* new IntegrationFailure(new Error("The installed engine differs from this Project's exact runtime lock."));
    }
    yield* writeProjectDescriptor(join(directory, "project.json"), { ...descriptor, name: project.name, desiredState: project.desiredState, updatedAt: project.updatedAt });
    if (!locked) return yield* Effect.fail(new ZelavisProjectValidationError(
        `Project "${project.id}" was created by Zelavis ${descriptor.engine.createdWith}, which recorded no engine of its own. Upgrade the Project to start it; its data is brought forward.`));
});
