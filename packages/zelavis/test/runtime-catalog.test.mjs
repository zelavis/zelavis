import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import test from "node:test";
import { chmod, mkdtemp, mkdir, readFile, writeFile, symlink, unlink, rm, realpath, stat, utimes } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { Effect } from "effect";
import { createNodeRuntimeCatalog } from "../dist/adapters/runtime/_node-runtime-catalog.js";
import { sealNodeRuntimeArtifact, verifyNodeRuntimeArtifact } from "../dist/adapters/runtime/_node-runtime-artifact.js";

// Integrity/selection fixture, not a executable release qualification. Real
// process handovers and staged installed distributions have separate tests.
async function release(directory, version, { includeRoleValidator = true } = {}) {
  const root = join(directory, version);
  const files = { "manifest.json": JSON.stringify({ name: "zelavis", version, platform: process.platform, architecture: process.arch, nodeVersion: process.versions.node }),
    "platform/package.json": JSON.stringify({ name: "zelavis", version }),
    "bin/zelavis": "launcher", "runtime/node/bin/node": "private Node fixture",
    "platform/node_modules/v1/index.js": "dependency one", "platform/node_modules/v2/index.js": "dependency two" };
  for (const name of ["_node-runtime-worker", "_node-runtime-protocol", "_node-platform-engine", "_node-project-engine", ...(includeRoleValidator ? ["_node-project-role"] : [])]) files[`platform/dist/adapters/${name}.js`] = `// ${version} ${name}`;
  for (const [path, bytes] of Object.entries(files)) {
    await mkdir(join(root, path, ".."), { recursive: true });
    await writeFile(join(root, path), bytes);
  }
  await symlink("v1", join(root, "platform/node_modules/effect"));
  await chmod(join(root, "bin/zelavis"), 0o755);
  await chmod(join(root, "runtime/node/bin/node"), 0o755);
  const artifact = await Effect.runPromise(sealNodeRuntimeArtifact(root));
  return { root: await realpath(root), selected: { version, digest: artifact.digest } };
}

test("both roles resolve the same exactly pinned engine and private Node even when a newer version is installed", async () => {
  const directory = await mkdtemp(join(tmpdir(), "zelavis-engine-catalog-"));
  try {
    const old = await release(directory, "1.0.0"), next = await release(directory, "2.0.0");
    const catalog = createNodeRuntimeCatalog({ directory, rootOwned: false });
    const listed = await Effect.runPromise(catalog.list());
    assert.deepEqual(listed.map(value => [value.version, value.status]), [["2.0.0", "available"], ["1.0.0", "available"]]);
    assert.deepEqual(await Effect.runPromise(catalog.select("1.0.0")), old.selected);
    assert.deepEqual(await Effect.runPromise(catalog.latest()), next.selected, "new Projects use the latest qualified installed engine");
    for (const role of ["platform", "project"]) {
      const execution = await Effect.runPromise(catalog.resolve(old.selected, role, { role }, { ONLY: "explicit environment" }));
      assert.equal(execution.executable, join(old.root, "runtime/node/bin/node"));
      assert.equal(execution.module, join(old.root, `platform/dist/adapters/_node-${role}-engine.js`));
      assert.deepEqual(execution.environment, { ONLY: "explicit environment" });
      assert.ok(!execution.module.startsWith(next.root));
    }
    for (const value of ["latest", "^1.0.0", "../1.0.0"]) await assert.rejects(Effect.runPromise(catalog.select(value)), /exact version/);
    await assert.rejects(Effect.runPromise(catalog.resolve({ ...old.selected, digest: next.selected.digest }, "project", {}, {})), /exact engine lock/);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("dependency-link changes and byte changes invalidate an engine lock", async () => {
  const directory = await mkdtemp(join(tmpdir(), "zelavis-engine-integrity-"));
  try {
    const value = await release(directory, "1.0.0");
    await Effect.runPromise(verifyNodeRuntimeArtifact(value.root, value.selected));
    const link = join(value.root, "platform/node_modules/effect");
    await unlink(link); await symlink("v2", link);
    await assert.rejects(Effect.runPromise(verifyNodeRuntimeArtifact(value.root, value.selected)), /dependency-link inventory/);
    await unlink(link); await symlink("v1", link);
    await writeFile(join(value.root, "platform/dist/adapters/_node-project-engine.js"), "modified engine");
    await assert.rejects(Effect.runPromise(verifyNodeRuntimeArtifact(value.root, value.selected)), /file digest mismatch/);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("the Project verifier exits with only execution paths and checks the next selection again", async () => {
  const directory = await mkdtemp(join(tmpdir(), "zelavis-engine-verifier-"));
  const verifier = fileURLToPath(new URL("../dist/adapters/runtime/_node-project-engine-verifier.js", import.meta.url));
  const exec = promisify(execFile);
  const verify = (...args) => exec(process.execPath, [verifier, directory, "false", ...args], { timeout: 30_000 });
  try {
    const { root, selected } = await release(directory, "1.0.0");
    const expected = { executable: join(root, "runtime/node/bin/node"),
      worker: join(root, "platform/dist/adapters/_node-runtime-worker.js"),
      module: join(root, "platform/dist/adapters/_node-project-engine.js"), cwd: root };
    assert.deepEqual(JSON.parse((await verify("integration", selected.version)).stdout), expected);
    assert.deepEqual(JSON.parse((await verify("native", selected.version, selected.digest)).stdout), expected);
    assert.deepEqual(JSON.parse((await verify("recipe", selected.version, selected.digest)).stdout), expected);
    await assert.rejects(verify("native", selected.version), /Project engine verification requires/);
    await assert.rejects(verify("recipe", selected.version), /Project engine verification requires/);
    await assert.rejects(verify("integration", selected.version, selected.digest), /Project engine verification requires/);
    await assert.rejects(verify("unknown", selected.version, selected.digest), /Project engine verification requires/);
    await assert.rejects(verify("native", selected.version, `sha256:${"0".repeat(64)}`), /differs from its exact engine lock/);
    await writeFile(expected.module, "modified engine");
    await assert.rejects(verify("native", selected.version, selected.digest), /file digest mismatch/);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
});

test("unqualified protocols, redirected release directories and escaping dependency links are refused", async () => {
  const directory = await mkdtemp(join(tmpdir(), "zelavis-engine-protocol-"));
  try {
    const value = await release(directory, "1.0.0");
    const file = join(value.root, "runtime-artifact.json"), artifact = JSON.parse(await readFile(file, "utf8"));
    artifact.metadata.protocol = "unknown";
    await writeFile(file, JSON.stringify(artifact));
    const catalog = createNodeRuntimeCatalog({ directory, rootOwned: false });
    assert.equal((await Effect.runPromise(catalog.list()))[0].status, "unavailable");
    await assert.rejects(Effect.runPromise(catalog.resolve(value.selected, "project", {}, {})), /handover protocol/);
    await symlink("1.0.0", join(directory, "3.0.0"));
    await assert.rejects(Effect.runPromise(catalog.select("3.0.0")), /never a link/);
    const link = join(value.root, "platform/node_modules/effect");
    await unlink(link); await symlink(process.execPath, link);
    await assert.rejects(Effect.runPromise(sealNodeRuntimeArtifact(value.root)), /escapes its immutable tree/);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("native Project catalog filters out releases lacking the Project role validator even with a shared advertisement cache", async () => {
  const directory = await mkdtemp(join(tmpdir(), "zelavis-engine-role-"));
  try {
    const qualified = await release(directory, "1.0.0", { includeRoleValidator: true });
    const unqualified = await release(directory, "2.0.0", { includeRoleValidator: false });
    const general = createNodeRuntimeCatalog({ directory, rootOwned: false });
    const native = createNodeRuntimeCatalog({ directory, rootOwned: false, requireProjectRole: true });
    assert.deepEqual(await Effect.runPromise(general.latest()), unqualified.selected);
    const listed = await Effect.runPromise(native.list());
    assert.deepEqual(listed.map(value => [value.version, value.status]), [["2.0.0", "unavailable"], ["1.0.0", "available"]]);
    assert.deepEqual(await Effect.runPromise(native.latest()), qualified.selected);
    await assert.rejects(Effect.runPromise(native.select("2.0.0")), /direct native Project role/);
    await assert.rejects(Effect.runPromise(native.resolve(unqualified.selected, "project", {}, {})), /direct native Project role/);
    // A recipe workload can still execute the unqualified release through the shared Node runner.
    const exec = await Effect.runPromise(general.resolve(unqualified.selected, "project", {}, {}));
    assert.equal(exec.cwd, unqualified.root);
    // Forging projectRole in the manifest without the validator file must never grant the capability.
    const manifestPath = join(unqualified.root, "runtime-artifact.json");
    const forged = JSON.parse(await readFile(manifestPath, "utf8"));
    forged.metadata.projectRole = true;
    await writeFile(manifestPath, JSON.stringify(forged));
    await assert.rejects(Effect.runPromise(native.select("2.0.0")), /manifest digest mismatch/);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("a release declares the data format it writes, and one that declares none is read as the format every earlier release wrote", async () => {
  const directory = await mkdtemp(join(tmpdir(), "zelavis-engine-format-"));
  try {
    const { CURRENT_FORMAT } = await import("../dist/db/format.js");
    const { root } = await release(directory, "3.0.0");
    const catalog = createNodeRuntimeCatalog({ directory, rootOwned: false });
    assert.equal(await Effect.runPromise(catalog.dataFormat("3.0.0")), CURRENT_FORMAT, "a newly sealed artifact declares this build's format");
    const file = join(root, "runtime-artifact.json");
    const artifact = JSON.parse(await readFile(file, "utf8"));
    const before = await stat(file);
    artifact.metadata.dataFormat = 9;
    await writeFile(file, `${JSON.stringify(artifact)}\n`);
    await utimes(file, before.atime, before.mtime);
    assert.equal((await stat(file)).size, before.size);
    assert.equal(await Effect.runPromise(catalog.dataFormat("3.0.0")), 9, "a same-size rewrite with restored mtime refreshes the advertisement");
    delete artifact.metadata.dataFormat;
    await writeFile(file, `${JSON.stringify(artifact)}\n`);
    assert.equal(await Effect.runPromise(catalog.dataFormat("3.0.0")), 2, "alpha.5 to alpha.42 declared nothing and wrote format 2");
    await assert.rejects(Effect.runPromise(catalog.dataFormat("latest")), /exact version/);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("a bound App starts on the engine that wrote its data across a layout change, and follows the Platform otherwise", async () => {
  const directory = await mkdtemp(join(tmpdir(), "zelavis-bound-engine-"));
  try {
    const { chooseBoundEngine } = await import("../dist/adapters/runtime/_node-bound-engine.js");
    const { ZELAVIS_VERSION } = await import("../dist/version.js");
    const older = await release(directory, "1.0.0");
    await release(directory, ZELAVIS_VERSION);
    const catalog = createNodeRuntimeCatalog({ directory, rootOwned: false });
    const journalFile = join(directory, "runtime-handover.json");
    const layoutRoot = directory;
    const select = () => Effect.runPromise(chooseBoundEngine({ journalFile, layoutRoot, catalog }));
    const layout = (record) => writeFile(join(layoutRoot, "data-layout.json"), `${JSON.stringify(record)}\n`);
    const journal = (version) => writeFile(journalFile, `${JSON.stringify({ format: "zelavis-runtime/1", generation: 3, selected: { version, digest: older.selected.digest } })}\n`);
    const declare = async (version, dataFormat) => {
      const file = join(directory, version, "runtime-artifact.json");
      const artifact = JSON.parse(await readFile(file, "utf8"));
      if (dataFormat === undefined) delete artifact.metadata.dataFormat; else artifact.metadata.dataFormat = dataFormat;
      await writeFile(file, `${JSON.stringify(artifact)}\n`);
    };

    assert.deepEqual(await select(), { version: ZELAVIS_VERSION }, "a host that never ran starts on the Platform's engine");
    await journal(ZELAVIS_VERSION);
    assert.deepEqual(await select(), { version: ZELAVIS_VERSION });

    await journal("1.0.0");
    await declare("1.0.0", undefined);
    const held = await select();
    assert.equal(held.version, "1.0.0", "format 2 data stays on the engine that wrote it, not the Platform's");
    assert.match(held.heldReason, /format 2.*older.*recipe is upgraded/);

    const { CURRENT_FORMAT } = await import("../dist/db/format.js");
    await declare("1.0.0", CURRENT_FORMAT);
    assert.deepEqual(await select(), { version: ZELAVIS_VERSION }, "equal formats keep following the Platform");

    // A migration records the layout it left: the data now agrees with the Platform even though the host's engine declares format 2.
    await declare("1.0.0", undefined);
    await layout({ format: CURRENT_FORMAT });
    assert.deepEqual(await select(), { version: ZELAVIS_VERSION }, "migrated data follows the Platform");
    // An undone migration puts the old layout back and names the engine that wrote it, even if the journal already names the Platform's.
    await journal(ZELAVIS_VERSION);
    await layout({ format: 2, engine: "1.0.0" });
    const undone = await select();
    assert.equal(undone.version, "1.0.0", "old data stays on the engine that wrote it");
    await rm(join(directory, "data-layout.json"), { force: true });

    await journal("1.0.0");
    await rm(join(directory, "1.0.0"), { recursive: true, force: true });
    await assert.rejects(select(), undefined, "a held Project whose engine was removed fails loudly instead of opening its data on another engine");

    await writeFile(journalFile, "not a journal");
    await assert.rejects(select());
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("one operation hashes a release once, and no later operation or catalog inherits that verification", async () => {
  const directory = await mkdtemp(join(tmpdir(), "zelavis-engine-operation-"));
  try {
    const value = await release(directory, "1.0.0");
    const remembered = new Map();
    const operation = createNodeRuntimeCatalog({ directory, rootOwned: false }, remembered);
    const selected = await Effect.runPromise(operation.select("1.0.0"));
    assert.equal(remembered.size, 1);
    // A byte changed after the operation verified the release is not read again by that operation (it was hashed once)...
    await writeFile(join(value.root, "platform/dist/adapters/_node-project-engine.js"), "modified engine");
    const execution = await Effect.runPromise(operation.resolve(selected, "project", {}, {}));
    assert.equal(execution.cwd, value.root);
    assert.equal(remembered.size, 1, "naming the same release again adds no second verification");
    // ...but a catalog with no memory, or the next operation's own memory, verifies every byte afresh and refuses it.
    await assert.rejects(Effect.runPromise(createNodeRuntimeCatalog({ directory, rootOwned: false }).resolve(selected, "project", {}, {})), /file digest mismatch/);
    await assert.rejects(Effect.runPromise(createNodeRuntimeCatalog({ directory, rootOwned: false }, new Map()).select("1.0.0")), /file digest mismatch/);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("a file hashed once is not read again unchanged, but any change to it, even one that keeps its size and modification time, is hashed again", async () => {
  const directory = await mkdtemp(join(tmpdir(), "zelavis-engine-fingerprint-"));
  try {
    const value = await release(directory, "1.0.0");
    const file = join(value.root, "platform/dist/adapters/_node-project-engine.js");
    await Effect.runPromise(verifyNodeRuntimeArtifact(value.root, value.selected));
    await Effect.runPromise(verifyNodeRuntimeArtifact(value.root, value.selected));
    // Same length, same modification time restored: only ctime (which a program cannot set back) differs.
    const before = await stat(file), original = await readFile(file, "utf8");
    await writeFile(file, original.replace(/./, "X"));
    await utimes(file, before.atime, before.mtime);
    assert.equal((await stat(file)).size, before.size);
    await assert.rejects(Effect.runPromise(verifyNodeRuntimeArtifact(value.root, value.selected)), /file digest mismatch/);
    // Restoring the original bytes verifies again, and the refusal was never remembered as good.
    await writeFile(file, original);
    await Effect.runPromise(verifyNodeRuntimeArtifact(value.root, value.selected));
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("a file larger than one whole read is streamed, and its digest is held to the same manifest", async () => {
  const directory = await mkdtemp(join(tmpdir(), "zelavis-engine-large-file-"));
  try {
    const value = await release(directory, "1.0.0");
    // 9 MiB: over the size a file is read whole at, so verification streams it, while sealing always streams.
    const big = join(value.root, "platform/dist/large.bin");
    const bytes = Buffer.alloc(9 * 1024 * 1024, 7);
    await writeFile(big, bytes);
    const artifact = await Effect.runPromise(sealNodeRuntimeArtifact(value.root));
    const selected = { version: "1.0.0", digest: artifact.digest };
    await Effect.runPromise(verifyNodeRuntimeArtifact(value.root, selected));
    bytes[5 * 1024 * 1024] = 8;
    await writeFile(big, bytes);
    await assert.rejects(Effect.runPromise(verifyNodeRuntimeArtifact(value.root, selected)), /file digest mismatch: platform\/dist\/large\.bin/);
  } finally { await rm(directory, { recursive: true, force: true }); }
});

test("verifying a release runs its inventory walk and hashing off a busy main event loop", async () => {
  const directory = await mkdtemp(join(tmpdir(), "zelavis-engine-busy-loop-"));
  let busy = true;
  const spin = () => {
    if (!busy) return;
    const until = Date.now() + 12;
    while (Date.now() < until) { /* hold the main event loop */ }
    setTimeout(spin, 1);
  };
  try {
    const value = await release(directory, "1.0.0");
    await mkdir(join(value.root, "platform/dist/many"), { recursive: true });
    await Promise.all(Array.from({ length: 250 }, (_, index) =>
      writeFile(join(value.root, `platform/dist/many/file-${index}.js`), `export const n = ${index};\n`)));
    const artifact = await Effect.runPromise(sealNodeRuntimeArtifact(value.root));
    const selected = { version: "1.0.0", digest: artifact.digest };
    // Warm the verifier worker first so startup overhead is excluded from the busy-loop budget.
    await Effect.runPromise(verifyNodeRuntimeArtifact(value.root, selected));
    const started = Date.now();
    spin();
    await Effect.runPromise(verifyNodeRuntimeArtifact(value.root, selected));
    const elapsed = Date.now() - started;
    assert.ok(elapsed < 1500, `expected off-loop verification to finish under 1500ms while main loop is busy, took ${elapsed}ms`);
  } finally {
    busy = false;
    await rm(directory, { recursive: true, force: true });
  }
});
