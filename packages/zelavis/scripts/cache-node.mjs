import { setDefaultCACertificates } from "node:tls";
// One isolated App reader or TLS Agent per process. Only test fixtures use this IPC protocol.
import assert from "node:assert/strict";
import { Effect } from "effect";
import { createRemoteProjectAgent } from "../dist/adapters/agent/_remote-project-agent.js";
import { openNodeDatabase } from "../dist/db/node-host.js";

let agent, db, directory, trust;
const collection = "posts";
async function run({ ca, action, options, peers, start = 0, count = 1, projected = false, empty = false, same = false, size = 32 }) {
  if (action === "agent") {
    trust = options.trust;
    agent = await createRemoteProjectAgent({ ...options, trust: () => trust });
    return agent.address;
  }
  if (action === "trust") { trust = options; return; }
  if (action === "stats") return agent.shardCacheStats();
  if (action === "open") {
    await db?.close();
    directory = peers;
    if (ca) setDefaultCACertificates([ca]);
    // Module loading is process startup, outside steady-state provider measurements.
    if (options.cache?.shared?.provider) await import("@redis/client");
    db = await openNodeDatabase({
      ...options, backups: false, crossTenantRefresh: false,
      discoverCache: Effect.sync(() => directory),
    });
    return;
  }
  if (action === "close") {
    await db?.close();
    await agent?.close();
    return;
  }
  const docs = db.api.forTenant("tenant").documents;
  if (action === "write") {
    await docs.update({ collection, id: "0", mode: "merge", data: { title: options.title } });
    return;
  }
  assert.equal(action, "read");
  const before = db.cacheStats();
  const begin = performance.now();
  let title;
  for (let i = 0; i < count; i++) {
    const rows = await docs.findMany({
      collection, where: [{ path: "category", value: empty ? -1 : 0 }],
      ...(projected ? { select: ["title"] } : {}),
      limit: size < 32 ? size : 40 + start + (same ? 0 : i),
    });
    assert.equal(rows.length, empty ? 0 : size);
    title = rows.find(row => row.id === "0")?.data.title;
    if (!empty && size === 32) assert.equal(title, options?.title ?? "seed");
  }
  const us = (performance.now() - begin) * 1000 / count;
  const after = db.cacheStats();
  const delta = key => after ? after[key] - before[key] : 0;
  return { us, title, probes: delta("probes"), bypasses: delta("bypasses"), samples: delta("samples"), hits: delta("hits"), shared: delta("sharedHits"), misses: delta("misses"), errors: delta("providerErrors") };
}
process.on("disconnect", () => process.exit(0));
process.on("message", async message => {
  try { process.send({ value: await run(message) }); }
  catch (error) { process.send({ error: error.stack }); }
});
