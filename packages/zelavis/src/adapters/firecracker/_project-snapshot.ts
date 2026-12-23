import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, opendir, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join, relative, sep } from "node:path";
import { Effect } from "effect";
import { evaluate, integration, IntegrationFailure, unwrapFailure, type TaggedFailure } from "../../core/runtime/effect-boundary.js";
import { arrayOf, isString, objectFields, optional } from "../../core/json-validation.js";
import { createNodeMasterSecretProvider } from "../storage/_node-master-secret.js";
import { projectProcessEnvironment } from "../projects/_project-process-environment.js";

const MAX_BYTES = 48 * 1024 * 1024;
const MAX_FILES = 4_096;
export const MAX_MIGRATION_BODY_BYTES = 68 * 1024 * 1024;
const PORTABLE_ROOTS = new Set(["data", "runtime", "files", "backups", "data-layout.json"]);
const REBUILT_ROOTS = new Set(["recipe", "runtime-engines", "runtime-releases", "runtime-handover.json", "runtime-handover.json.guard.sqlite", ".runtime-owner.sqlite", "runtime-owner.json", "allowlist.json"]);
const sha = (data: string | Buffer) => createHash("sha256").update(data).digest("hex");
const missing = (failure: TaggedFailure) => (unwrapFailure(failure) as NodeJS.ErrnoException)?.code === "ENOENT";
const invalid = (message: string) => new IntegrationFailure(new Error(message));

export interface FirecrackerProjectSnapshot {
  readonly projectId: string;
  readonly attempt: string;
  readonly files: readonly { readonly path: string; readonly bytes: string }[];
  readonly checksum: string;
  readonly masterSecret?: string;
}
const snapshotRecord = objectFields<FirecrackerProjectSnapshot>({ projectId: isString, attempt: isString,
  files: arrayOf(objectFields<FirecrackerProjectSnapshot["files"][number]>({ path: isString, bytes: isString })),
  checksum: isString, masterSecret: optional(isString),
});

export const isMigrationAttempt = (value: string): boolean => /^[a-f0-9]{32}$/.test(value);
function safePath(path: string): boolean {
  const parts = path.split("/");
  return path.length <= 1_024 && parts.length <= 24 && PORTABLE_ROOTS.has(parts[0]!) &&
    parts.every((name) => name !== "" && name !== "." && name !== ".." && !/[\\\u0000-\u001f]/u.test(name));
}

function digest(snapshot: Omit<FirecrackerProjectSnapshot, "checksum">): string {
  const hash = createHash("sha256").update(JSON.stringify([snapshot.projectId, snapshot.attempt]));
  for (const entry of snapshot.files) hash.update(JSON.stringify([entry.path, sha(entry.bytes)]));
  return hash.update(snapshot.masterSecret === undefined ? "absent" : sha(snapshot.masterSecret)).digest("hex");
}

const inventory = Effect.fn("FirecrackerMigration.inventory")(function* (root: string) {
  const paths: string[] = [];
  let total = 0;
  let entries = 0;
  const scan = Effect.fn("FirecrackerMigration.scan")(function* (path: string): Effect.fn.Return<void, TaggedFailure> {
    if (++entries > MAX_FILES * 2 || !safePath(path)) return yield* invalid("Project data exceeds the Firecracker migration inventory limits.");
    const stat = yield* integration(() => lstat(join(root, path)));
    if (stat.isDirectory()) {
      yield* walk(join(root, path), name => scan(`${path}/${name}`));
      return;
    }
    if (!stat.isFile() || stat.nlink !== 1) return yield* invalid("Project data contains a special file, symlink, or hardlink.");
    total += stat.size;
    if (paths.length === MAX_FILES || total > MAX_BYTES) return yield* invalid("Project data exceeds the 48 MiB or 4,096-file Firecracker migration limit.");
    paths.push(path);
  });
  const stat = yield* integration(() => lstat(root));
  if (!stat.isDirectory()) return yield* invalid("Project data root is not a directory.");
  yield* walk(dirname(root), name => evaluate(() => {
    if (name !== "project.json" && name !== ".zelavis") throw new Error("Project root contains nonportable state.");
  }));
  yield* walk(root, name => Effect.gen(function* () {
    if (PORTABLE_ROOTS.has(name)) return yield* scan(name);
    if (REBUILT_ROOTS.has(name) || /^(?:\.runtime-owner|runtime-handover\.json\.guard)\.sqlite-(?:wal|shm|journal)$/.test(name)) return;
    return yield* invalid("Project has local state outside the portable data layout.");
  }));
  if (!paths.includes("runtime/zelavis.sqlite")) return yield* invalid("The App runtime store is missing.");
  return paths.sort((a, b) => a < b ? -1 : a > b ? 1 : 0);
});

function walk(path: string, visit: (entry: string) => Effect.Effect<void, TaggedFailure>) {
  return Effect.acquireUseRelease(integration(() => opendir(path)), dir => Effect.gen(function* () {
    for (let count = 0; count <= MAX_FILES * 2; count++) {
      const entry = yield* integration(() => dir.read());
      if (!entry) return;
      yield* visit(entry.name);
    }
    return yield* invalid("Project directory exceeds the Firecracker migration inventory limits.");
  }), dir => integration(() => dir.close()).pipe(Effect.orDie));
}

export const checkPortableProject = inventory;

const syncPath = (path: string) => Effect.acquireUseRelease(integration(() => open(path, constants.O_RDONLY | constants.O_NOFOLLOW)),
  file => integration(() => file.sync()), file => integration(() => file.close()).pipe(Effect.orDie));

export const capturePortableProject = Effect.fn("FirecrackerMigration.capture")(function* (root: string, projectId: string, attempt: string) {
  const paths = yield* inventory(root);
  const files: { path: string; bytes: string }[] = [];
  let total = 0;
  for (const path of paths) {
    const bytes = yield* Effect.acquireUseRelease(integration(() => open(join(root, path), constants.O_RDONLY | constants.O_NOFOLLOW)), file => Effect.gen(function* () {
      const stat = yield* integration(() => file.stat());
      if (!stat.isFile() || stat.nlink !== 1 || stat.size > MAX_BYTES - total) return yield* invalid("Project data changed after the source stopped.");
      const buffer = Buffer.alloc(stat.size);
      for (let offset = 0; offset < buffer.length;) {
        const { bytesRead } = yield* integration(() => file.read({ buffer, offset, length: buffer.length - offset, position: offset }));
        if (bytesRead === 0) return yield* invalid("Project data changed while being copied.");
        offset += bytesRead;
      }
      if ((yield* integration(() => file.stat())).size !== buffer.length) return yield* invalid("Project data changed while being copied.");
      return buffer;
    }), file => integration(() => file.close()).pipe(Effect.orDie));
    total += bytes.length;
    files.push({ path, bytes: bytes.toString("base64") });
  }
  const provider = createNodeMasterSecretProvider({ dataDirectory: root, env: projectProcessEnvironment() });
  const masterSecret = yield* integration(() => provider.read());
  const snapshot = { projectId, attempt, files, ...(masterSecret ? { masterSecret } : {}) };
  return { ...snapshot, checksum: digest(snapshot) } satisfies FirecrackerProjectSnapshot;
});

/** Restore into the guest's fresh data disk before starting the App. */
export const restorePortableProject = Effect.fn("FirecrackerMigration.restore")(function* (guestDirectory: string, source: string) {
  const snapshot = yield* evaluate(() => {
    if (Buffer.byteLength(source) > MAX_MIGRATION_BODY_BYTES) throw new Error("Firecracker snapshot exceeds the transfer limit.");
    let value: unknown;
    try { value = JSON.parse(source); }
    catch { throw new Error("Malformed Firecracker Project snapshot."); }
    if (!snapshotRecord(value)) throw new Error("Malformed Firecracker Project snapshot.");
    return value;
  });
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(snapshot.projectId) || snapshot.projectId.length > 256 || !isMigrationAttempt(snapshot.attempt) ||
      snapshot.files.length > MAX_FILES || (snapshot.masterSecret !== undefined && (snapshot.masterSecret.length < 16 || snapshot.masterSecret.length > 256))) {
    return yield* invalid("Invalid Firecracker Project snapshot envelope.");
  }
  const root = join(guestDirectory, "projects", snapshot.projectId, ".zelavis");
  const staging = `${root}.import-${snapshot.attempt}`;
  let bytes = 0;
  let previousPath = "";
  for (const file of snapshot.files) {
    if (!safePath(file.path) || file.path <= previousPath || !/^[A-Za-z0-9+/]*={0,2}$/.test(file.bytes) || file.bytes.length % 4 !== 0) {
      return yield* invalid("Unsafe, duplicated, or unordered path in Firecracker snapshot.");
    }
    previousPath = file.path;
    bytes += Buffer.byteLength(file.bytes, "base64");
    if (bytes > MAX_BYTES) return yield* invalid("Firecracker snapshot exceeds the data limit.");
  }
  if (!snapshot.files.some((file) => file.path === "runtime/zelavis.sqlite") || digest(snapshot) !== snapshot.checksum) {
    return yield* invalid("Firecracker snapshot checksum or runtime store is invalid.");
  }
  const existing = yield* integration(() => lstat(root)).pipe(Effect.catchIf(missing, () => Effect.undefined));
  if (existing) return yield* invalid("Refusing to overwrite an existing guest Project.");
  yield* integration(() => mkdir(staging, { recursive: true, mode: 0o700 }));
  yield* Effect.gen(function* () {
    const directories = new Set([staging]);
    for (const file of snapshot.files) {
      const path = join(staging, file.path);
      yield* integration(() => mkdir(dirname(path), { recursive: true, mode: 0o700 }));
      for (let directory = dirname(path); directory !== staging; directory = dirname(directory)) directories.add(directory);
      yield* integration(() => writeFile(path, Buffer.from(file.bytes, "base64"), { flag: "wx", mode: 0o600, flush: true }));
    }
    if (snapshot.masterSecret) {
      const provider = createNodeMasterSecretProvider({ dataDirectory: root, env: projectProcessEnvironment(), homeDirectory: guestDirectory });
      const keyPath = relative(guestDirectory, provider.location);
      if (provider.kind !== "file" || !keyPath || keyPath.split(sep)[0] === "..") return yield* invalid("The guest sealing key must use persistent disk custody.");
      const selected = yield* integration(() => provider.writeIfAbsent(snapshot.masterSecret!));
      if (selected !== snapshot.masterSecret) return yield* invalid("The guest already has a different sealing key.");
      yield* syncPath(provider.location);
      for (let directory = dirname(keyPath); directory !== "."; directory = dirname(directory)) yield* syncPath(join(guestDirectory, directory));
    }
    for (const directory of [...directories].sort((a, b) => b.length - a.length)) yield* syncPath(directory);
    yield* integration(() => rename(staging, root));
    yield* syncPath(dirname(root));
    yield* syncPath(join(guestDirectory, "projects"));
    yield* syncPath(guestDirectory);
  }).pipe(Effect.onError(() => integration(() => rm(staging, { recursive: true, force: true })).pipe(Effect.orDie)));
  return { checksum: snapshot.checksum };
});
