import assert from "node:assert/strict";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { Effect, Stream } from "effect";

import { createAgentRocksdbInstaller, ROCKSDB_INSTALL_TIMEOUT_MS, rocksdbTarget } from "../dist/adapters/agent/_rocksdb-install.js";
import { ROCKSDB_PACKAGE, ROCKSDB_PACKAGES, ROCKSDB_PREBUILDS, ROCKSDB_VERSION } from "../dist/adapters/agent/_rocksdb-pins.js";
import { makeBoundedRocksdbJsEngine } from "../dist/db/engines/rocksdb-js.js";
import { makeReadBudget } from "../dist/db/read-budget.js";

const directoryFor = async (t) => {
  const directory = await mkdtemp(join(tmpdir(), "zv-agent-rocksdb-"));
  t.after(() => rm(directory, { force: true, recursive: true }));
  return directory;
};

test("the pinned RocksDB package versions and integrity hashes match pnpm-lock.yaml", async () => {
  const lockfile = await readFile(new URL("../../../pnpm-lock.yaml", import.meta.url), "utf8");
  const pkg = JSON.parse(await readFile(new URL("../package.json", import.meta.url), "utf8"));
  assert.equal(ROCKSDB_VERSION, pkg.devDependencies[ROCKSDB_PACKAGE]);
  assert.ok(ROCKSDB_INSTALL_TIMEOUT_MS >= 60_000);
  const integrityInLockfile = (name, version) => {
    const escaped = `${name}@${version}`.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const match = new RegExp(`^  '?${escaped}'?:\\r?\\n    resolution: \\{integrity: (sha512-[A-Za-z0-9+/=]+)\\}`, "m").exec(lockfile);
    assert.ok(match, `missing ${name}@${version} integrity in pnpm-lock.yaml`);
    return match[1];
  };
  for (const pin of ROCKSDB_PACKAGES) {
    assert.equal(pin.integrity, integrityInLockfile(pin.name, pin.version), `${pin.name}@${pin.version}`);
  }
  for (const [target, integrity] of Object.entries(ROCKSDB_PREBUILDS)) {
    assert.equal(integrity, integrityInLockfile(`${ROCKSDB_PACKAGE}-${target}`, ROCKSDB_VERSION), target);
  }
});

test("the RocksDB installer selects only supported platform and architecture combinations", () => {
  for (const arch of ["x64", "arm64"]) {
    assert.equal(rocksdbTarget("linux", arch, "glibc"), `linux-${arch}-glibc`);
    assert.equal(rocksdbTarget("linux", arch, "musl"), `linux-${arch}-musl`);
    assert.equal(rocksdbTarget("darwin", arch), `darwin-${arch}`);
    assert.equal(rocksdbTarget("win32", arch), `win32-${arch}`);
  }
  assert.equal(rocksdbTarget("freebsd", "x64"), undefined);
  assert.equal(rocksdbTarget("linux", "ia32"), undefined);
});

test("RocksDB acquisition is lazy and a failed integrity check publishes no cache", async (t) => {
  const directory = await directoryFor(t);
  let downloads = 0;
  const installer = createAgentRocksdbInstaller(directory, async (url, options) => {
    downloads++;
    assert.equal(new URL(url).origin, "https://registry.npmjs.org");
    assert.equal(options.redirect, "error");
    return new Response("corrupt archive");
  });
  assert.equal(downloads, 0);
  assert.deepEqual(await readdir(directory), []);
  if (!installer.supported) {
    await assert.rejects(Effect.runPromise(installer.moduleUrl), /No RocksDB prebuild/);
    assert.equal(downloads, 0);
    return;
  }
  await assert.rejects(Effect.runPromise(installer.moduleUrl), /integrity/i);
  assert.equal(downloads, 1);
  assert.deepEqual(await readdir(directory), []);
  await assert.rejects(Effect.runPromise(installer.moduleUrl), /integrity/i);
  assert.equal(downloads, 2, "a failed install remains retryable");
});

test("the pinned npm bundle installs once, powers a bounded shard, and reopens offline", {
  skip: process.env.ZELAVIS_QUALIFY_ROCKSDB_NPM !== "1" && "requires npm registry access",
}, async (t) => {
  const directory = await directoryFor(t);
  const cache = join(directory, "engine");
  let downloads = 0;
  const installer = createAgentRocksdbInstaller(cache, (...args) => { downloads++; return fetch(...args); });
  assert.equal(installer.supported, true);
  const modules = await Effect.runPromise(Effect.all([installer.moduleUrl, installer.moduleUrl], { concurrency: 2 }));
  assert.equal(modules[0].href, modules[1].href);
  assert.equal(downloads, 5, "one binding, one prebuild and three required JavaScript packages");
  assert.equal((await readdir(cache)).length, 1);
  const key = Buffer.from("a");
  const value = Buffer.from("rocksdb");
  const run = (url, body) => Effect.runPromise(Effect.scoped(
    Effect.flatMap(makeBoundedRocksdbJsEngine("data", directory, "power", url), body)));
  await run(modules[0], (engine) => engine.write([{ op: "put", key, value }]));
  const offline = createAgentRocksdbInstaller(cache, () => { throw new Error("offline"); });
  const url = await Effect.runPromise(offline.moduleUrl);
  const records = await run(url, engine => Stream.runCollect(engine.bounded(makeReadBudget()).scan(key)));
  assert.deepEqual([...records].map(entry => Buffer.from(entry.value)), [value]);
});
