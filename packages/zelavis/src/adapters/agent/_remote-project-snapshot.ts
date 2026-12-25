import { integration, integrationValue, unwrapIntegrationResult, presentProtocol, present, type IntegrationFailure } from "../../core/runtime/effect-boundary.js";
import { Effect } from "effect";
import { isRecord, isUnknown, isString, optional, objectFields, parseJson, literal, arrayOf, recordOf } from "../../core/json-validation.js";
import { constants } from "node:fs";
import { lstat, mkdir, mkdtemp, open, readFile, readdir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";

import { createArtifactDigest, type ZelavisArtifactDigest } from "../../core/artifact/index.js";
import { HANDED_DOWN_ALLOWLIST_FILE } from "../services/_marketplace-allowlist.js";
import { digestArtifactDirectory } from "../recipes/_recipe-artifact.js";
import { isNativeProjectDescriptor } from "../_node-project-role.js";
import { isPreRoleProjectDescriptor, preRoleEngineVersion } from "../_pre-role-engine.js";
import { ZELAVIS_VERSION } from "../../version.js";

const MAX_FILES = 20_000;
const MAX_BYTES = 64 * 1024 * 1024;
const MARKER = ".zelavis/remote-install.json";

interface ProjectSnapshot {
  readonly formatVersion: 1;
  readonly projectId: string;
  readonly engineVersion: string;
  readonly files: readonly { readonly path: string; readonly body: string }[];
}

function validProjectId(value: unknown): value is string {
  return typeof value === "string" && /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,127}$/.test(value);
}

function validPath(value: unknown): value is string {
  return typeof value === "string" && value.length > 0 && value.length <= 1024 &&
    !value.includes("\\") && !value.includes("\0") &&
    value.split("/").every((part) => part && part !== "." && part !== "..") &&
    !value.startsWith("/") && value !== MARKER;
}

const collect = (root: string, directory = root,
  budget = { files: 0, bytes: 0 }, descriptorOnly = false): Effect.Effect<{ path: string; body: string }[], IntegrationFailure> => Effect.gen(function* () {
  const files: { path: string; body: string }[] = [];
  for (const entry of yield* integrationValue(readdir(directory, { withFileTypes: true }))) {
    const path = join(directory, entry.name);
    if (descriptorOnly) {
      // A running Project's directory holds its data and live runtime state; only what identifies it travels.
      const relative = path.slice(root.length + 1).split(sep).join("/");
      const wanted = relative === "project.json" || relative === ".zelavis" || relative === ".zelavis/recipe" || relative.startsWith(".zelavis/recipe/");
      if (!wanted) continue;
    }
    if (entry.isDirectory()) {
      files.push(...yield* collect(root, path, budget, descriptorOnly));
      continue;
    }
    if (!entry.isFile()) throw new Error("Remote Project snapshot contains a non-regular entry.");
    const relative = path.slice(root.length + 1).split(sep).join("/");
    if (!validPath(relative)) throw new Error("Remote Project snapshot contains an invalid path.");
    // The Platform's handed-down cache may be atomically renamed during collection.
    // Exclude its exact final/temporary names before opening either one.
    const allowlist = `.zelavis/${HANDED_DOWN_ALLOWLIST_FILE}`;
    if (relative === allowlist || relative.startsWith(`${allowlist}.`) &&
        /^[1-9]\d*\.tmp$/u.test(relative.slice(allowlist.length + 1))) continue;
    const file = yield* integrationValue(open(path, constants.O_RDONLY | constants.O_NOFOLLOW));
    yield* Effect.gen(function* () {
      const stat = yield* integrationValue(file.stat());
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > MAX_BYTES) {
        throw new Error("Remote Project snapshot contains an unsafe file.");
      }
      budget.files += 1;
      budget.bytes += stat.size;
      if (budget.files > MAX_FILES || budget.bytes > MAX_BYTES) {
        throw new Error("Remote Project snapshot exceeds its resource budget.");
      }
      files.push({ path: relative, body: (yield* integrationValue(file.readFile())).toString("base64") });
    }).pipe(Effect.ensuring(integration(() => file.close()).pipe(Effect.orDie)));
  }
  return files;
});

/** Freeze a prepared Project exactly once for authenticated Agent delivery. */
export function packRemoteProjectSnapshot(
  projectsDirectory: string,
  projectId: string,
  /**
   * Only the Project's descriptor and frozen recipe, from a directory that may hold its running data. For a standby, and for
   * the start of a lease-guarded Project on the node its standby already runs on: the data there is its own copy.
   */
  options: { readonly descriptorOnly?: boolean } = {},
): Promise<{ readonly body: Uint8Array; readonly digest: ZelavisArtifactDigest }> {
    return present(Effect.gen(function* (): Effect.fn.Return<{ readonly body: Uint8Array; readonly digest: ZelavisArtifactDigest }, IntegrationFailure> {
  if (!validProjectId(projectId)) throw new TypeError("Invalid Project id.");
  const root = resolve(projectsDirectory, projectId);
  if (!((yield* integrationValue(lstat(root)))).isDirectory()) throw new Error("Project snapshot root is not a directory.");
  // The allow-list the Platform handed this Project is the Platform's own file,
  // not Project data: it neither forks the Project nor travels with it (a remote
  // Node is handed the list separately).
  const files = ((yield* collect(root, root, { files: 0, bytes: 0 }, options.descriptorOnly === true)))
    .sort((left, right) => left.path.localeCompare(right.path));
  if (options.descriptorOnly === true) {
    // What identifies the Project, not the moments it was last touched: the node that installs this keeps it for good, and a
    // later snapshot of the same Project must be the same bytes (the install refuses different ones, never overwriting).
    const at = files.findIndex((file) => file.path === "project.json");
    if (at >= 0) {
      const descriptor = parseJson(Buffer.from(files[at]!.body, "base64").toString("utf8"), recordOf(isUnknown));
      const stable = { ...descriptor, updatedAt: descriptor.createdAt, desiredState: "running" };
      files[at] = { path: "project.json", body: Buffer.from(JSON.stringify(stable)).toString("base64") };
    }
  }
  // For native Projects only project.json travels. For recipe-backed Projects the frozen recipe travels too.
  // Anything else under `.zelavis` is Project data (database, uploads, runtime state) that a copy would fork.
  if (files.some((file) => file.path.startsWith(".zelavis/") &&
      !file.path.startsWith(".zelavis/recipe/"))) {
    throw new Error("Project already has local runtime data and cannot be snapshotted for another Node.");
  }
  const descriptorFile = files.find((file) => file.path === "project.json");
  if (!descriptorFile || files.length > MAX_FILES) {
    throw new Error("Remote Project snapshot has no prepared descriptor or exceeds the file limit.");
  }
  const parsedDescriptor = parseJson(Buffer.from(descriptorFile.body, "base64").toString("utf8"), recordOf(isUnknown));
  const isNative = parsedDescriptor.kind === "zelavis";
  if (isPreRoleProjectDescriptor(parsedDescriptor)) {
    throw new Error(`Project "${projectId}" runs engine ${preRoleEngineVersion(parsedDescriptor)}, which another Node cannot start. Upgrade the Project first.`);
  }
  if (isNative) {
    if (!isNativeProjectDescriptor(parsedDescriptor) || files.length !== 1) {
      throw new Error("Native remote Project snapshot must contain only a valid project.json descriptor.");
    }
  } else if (files.length < 2) {
    throw new Error("Remote Project snapshot has no prepared recipe files.");
  }
  const body = new TextEncoder().encode(JSON.stringify({
    formatVersion: 1, projectId, engineVersion: ZELAVIS_VERSION, files,
  } satisfies ProjectSnapshot));
  if (body.byteLength > MAX_BYTES) throw new Error("Remote Project snapshot exceeds 64 MiB.");
  return { body, digest: (yield* integrationValue(createArtifactDigest(body))) };
}));
  }

/** Install only a digest-verified first snapshot; never overwrite remote data. */
export function installRemoteProjectSnapshot(input: {
  readonly projectsDirectory: string;
  readonly projectId: string;
  readonly body: Uint8Array;
  readonly digest: ZelavisArtifactDigest;
}): Promise<void> { return presentProtocol(Effect.gen(function* () {
  if (!validProjectId(input.projectId) || input.body.byteLength > MAX_BYTES ||
      (yield* integrationValue(createArtifactDigest(input.body))) !== input.digest) {
    throw new Error("Remote Project snapshot identity or digest is invalid.");
  }
  const snapshot = parseJson(new TextDecoder("utf-8", { fatal: true }).decode(input.body), objectFields<ProjectSnapshot>({ formatVersion: literal(1), projectId: validProjectId, engineVersion: isString, files: arrayOf(objectFields<{ path: string; body: string }>({ path: validPath, body: isString })) }));
  if (snapshot.formatVersion !== 1 || snapshot.projectId !== input.projectId ||
      snapshot.engineVersion !== ZELAVIS_VERSION ||
      !Array.isArray(snapshot.files) || snapshot.files.length < 1 ||
      snapshot.files.length > MAX_FILES) {
    throw new Error("Remote Project snapshot format or engine version is unsupported.");
  }
  const root = resolve(input.projectsDirectory);
  const destination = join(root, input.projectId);
  const existing = (yield* integrationValue(lstat(destination).catch((error: NodeJS.ErrnoException) => {
    if (error.code === "ENOENT") return undefined;
    throw error;
  })));
  if (existing && (!existing.isDirectory() || existing.isSymbolicLink())) {
    throw new Error("Remote Project destination is unsafe.");
  }
  const prepared = (yield* integrationValue(readPreparedRemoteProjectDigest(root, input.projectId)));
  if (prepared) {
    if (prepared !== input.digest) throw new Error("Remote Project already owns different data.");
    return;
  }
  if (existing) throw new Error("Remote Project destination contains unmanaged data.");
  (yield* integrationValue(mkdir(root, { recursive: true })));
  const lockPath = join(root, `.install-${input.projectId}.lock`);
  const lockFile = (yield* integrationValue(open(lockPath, "wx", 0o600)));
  let staging: string | undefined;
  let installed = false;
  try {
    staging = unwrapIntegrationResult(yield* Effect.result(integrationValue(mkdtemp(join(root, ".incoming-")))));
    const seen = new Set<string>();
    let total = 0;
    for (const entry of snapshot.files) {
      if (!entry || !validPath(entry.path) || typeof entry.body !== "string" ||
          !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(entry.body) ||
          seen.has(entry.path)) {
        throw new Error("Remote Project snapshot contains an invalid or duplicate file.");
      }
      seen.add(entry.path);
      const bytes = Buffer.from(entry.body, "base64");
      total += bytes.byteLength;
      if (total > MAX_BYTES) throw new Error("Remote Project snapshot exceeds the unpacked limit.");
      const target = join(staging, ...entry.path.split("/"));
      unwrapIntegrationResult(yield* Effect.result(integrationValue(mkdir(dirname(target), { recursive: true }))));
      const file = unwrapIntegrationResult(yield* Effect.result(integrationValue(open(target, "wx", 0o600))));
      try { unwrapIntegrationResult(yield* Effect.result(integrationValue(file.writeFile(bytes)))); }
      finally { unwrapIntegrationResult(yield* Effect.result(integrationValue(file.close()))); }
    }
    if (!seen.has("project.json")) throw new Error("Remote Project snapshot is missing project.json.");
    const rawDescriptor = parseJson(unwrapIntegrationResult(yield* Effect.result(integrationValue(readFile(join(staging, "project.json"), "utf8")))), recordOf(isUnknown));
    if (rawDescriptor.id !== input.projectId) {
      throw new Error("Remote Project descriptor does not match the target Project id.");
    }
    if (rawDescriptor.kind === "zelavis") {
      if (!isNativeProjectDescriptor(rawDescriptor) || rawDescriptor.engineVersion !== snapshot.engineVersion) {
        throw new Error("Remote native Project descriptor is invalid or differs from the snapshot engine version.");
      }
      if (snapshot.files.length !== 1) {
        throw new Error("Remote native Project snapshot must contain only project.json.");
      }
    } else {
      if (snapshot.files.length < 2) {
        throw new Error("Remote recipe Project snapshot is missing its recipe files.");
      }
      const lock = isRecord(rawDescriptor.recipe) ? rawDescriptor.recipe : undefined;
      const artifact = lock && isRecord(lock.artifact) ? lock.artifact : undefined;
      if (typeof lock?.name !== "string" || typeof lock.version !== "string" || typeof artifact?.digest !== "string") {
        throw new Error("Remote Project descriptor has no exact recipe lock.");
      }
      const packageDirectory = join(staging, ".zelavis", "recipe", "package");
      if (unwrapIntegrationResult(yield* Effect.result(integrationValue(digestArtifactDirectory(packageDirectory)))) !== artifact.digest) {
        throw new Error("Remote Project recipe bytes differ from their lock.");
      }
      const manifest = parseJson(unwrapIntegrationResult(yield* Effect.result(integrationValue(readFile(join(packageDirectory, "package.json"), "utf8")))), objectFields<{
        name?: unknown; version?: unknown;
      }>({name: optional(isUnknown), version: optional(isUnknown)}));
      if (manifest.name !== lock.name || manifest.version !== lock.version) {
        throw new Error("Remote Project recipe identity differs from its lock.");
      }
    }
    unwrapIntegrationResult(yield* Effect.result(integrationValue(mkdir(join(staging, ".zelavis"), { recursive: true }))));
    unwrapIntegrationResult(yield* Effect.result(integrationValue(writeFile(join(staging, MARKER), JSON.stringify({ digest: input.digest }), { mode: 0o600 }))));
    unwrapIntegrationResult(yield* Effect.result(integrationValue(rename(staging, destination))));
    installed = true;
  } finally {
    if (!installed && staging) unwrapIntegrationResult(yield* Effect.result(integrationValue(rm(staging, { recursive: true, force: true }))));
    unwrapIntegrationResult(yield* Effect.result(integrationValue(lockFile.close())));
    unwrapIntegrationResult(yield* Effect.result(integrationValue(rm(lockPath, { force: true }))));
  }
}).pipe(Effect.withSpan("installRemoteProjectSnapshot"))); }

export function readPreparedRemoteProjectDigest(
  projectsDirectory: string,
  projectId: string,
): Promise<ZelavisArtifactDigest | undefined> { return presentProtocol(Effect.gen(function* () {
  if (!validProjectId(projectId)) return undefined;
  const marker = join(resolve(projectsDirectory), projectId, MARKER);
  try {
    const file = unwrapIntegrationResult(yield* Effect.result(integrationValue(open(marker, constants.O_RDONLY | constants.O_NOFOLLOW))));
    let value: { digest?: unknown };
    try { value = parseJson(unwrapIntegrationResult(yield* Effect.result(integrationValue(file.readFile("utf8")))), objectFields<{ digest?: unknown }>({digest: optional(isUnknown)})); }
    finally { unwrapIntegrationResult(yield* Effect.result(integrationValue(file.close()))); }
    if (typeof value.digest !== "string" || !/^sha256:[a-f0-9]{64}$/.test(value.digest)) {
      throw new Error("Remote Project install marker is invalid.");
    }
    return unwrapIntegrationResult(yield* Effect.result(integrationValue(value.digest as ZelavisArtifactDigest)));
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
}).pipe(Effect.withSpan("readPreparedRemoteProjectDigest"))); }
