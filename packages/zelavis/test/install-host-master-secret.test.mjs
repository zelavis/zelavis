import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createNodeInstallHost } from "../dist/adapters/installation/_install-host.js";
import { createLocalSqliteSystemStore } from "../dist/adapters/storage/_sqlite-system-store.js";
import { loadPlatformMasterSecret } from "../dist/platform/master-secret.js";

test("installing over an existing Platform keeps the master secret its data is encrypted with", async t => {
  const root = await mkdtemp(join(tmpdir(), "zelavis-install-secret-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const host = createNodeInstallHost(), dataDirectory = join(root, "data"), system = join(dataDirectory, "system");
  const provision = async name => { const path = join(root, name); await host.execute({ kind: "master-secret", path, dataDirectory }); return { path, secret: (await readFile(path, "utf8")).trim() }; };

  const fresh = await provision("fresh.key");
  assert.match(fresh.secret, /^[0-9a-f]{64}$/);
  assert.equal((await stat(fresh.path)).mode & 0o777, 0o600);

  await mkdir(system, { recursive: true });
  const store = createLocalSqliteSystemStore({ filename: join(system, "zelavis.sqlite") });
  assert.notEqual((await provision("empty.key")).secret, fresh.secret, "a store without a secret gets a new one");
  const existing = await loadPlatformMasterSecret(store);
  const before = await readdir(system);
  // The store is still open here, so its newest records are only in the write-ahead log, as after a crash.
  assert.equal((await provision("kept.key")).secret, existing);
  assert.deepEqual(await readdir(system), before, "the installer leaves nothing beside the store");
  store.close();
  assert.equal((await provision("fresh.key")).secret, fresh.secret, "an existing key file is never replaced");
});
