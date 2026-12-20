// pnpm --filter zelavis bench:fields
// Measure the cost of a top-level field directory with real KV reads and the
// current outer record. Both engines fetch the whole value. Synthetic data only.
// This never registers a production codec or writes into an App database.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { createHash } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Effect } from "effect";
import { projectDataFields } from "../dist/core/capabilities/lens-kernel.js";
import { encodeRecord, decodeRecord, encodeEvent, decodeEvent } from "../dist/db/codec.js";
import { encode, decode, documentRecord } from "../dist/db/document-records.js";
import { makeNodeSqliteEngine } from "../dist/db/engines/node-sqlite.js";
import { makeRocksdbJsEngine } from "../dist/db/engines/rocksdb-js.js";

// Version, header length, JSON metadata and field names, one absolute end
// offset per field, then independent JSON values in the same order.
const pack = ({ data, ...metadata }) => {
  const names = Object.keys(data);
  const header = encode([metadata, names]);
  const values = names.map(name => encode(data[name]));
  const table = Buffer.alloc(5 + header.length + 4 * names.length);
  table[0] = 1;
  table.writeUInt32LE(header.length, 1);
  table.set(header, 5);
  let end = table.length;
  for (const [index, bytes] of values.entries()) {
    end += bytes.length;
    table.writeUInt32LE(end, 5 + header.length + 4 * index);
  }
  return Buffer.concat([table, ...values]);
};

const decoder = new TextDecoder("utf8", { fatal: true });
const unpack = (bytes, select) => {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes[0] !== 1) throw new Error("Unknown field layout");
  const table = 5 + view.getUint32(1, true);
  const [doc, names] = JSON.parse(decoder.decode(bytes.subarray(5, table)));
  if (!Array.isArray(names) || new Set(names).size !== names.length) throw new Error("Invalid field names");
  let start = table + 4 * names.length;
  const fields = [];
  for (const [index, name] of names.entries()) {
    const end = view.getUint32(table + 4 * index, true);
    if (typeof name !== "string" || end <= start || end > bytes.length) throw new Error("Invalid field directory");
    if (!select || select.has(name)) {
      fields.push([name, JSON.parse(decoder.decode(bytes.subarray(start, end)))]);
    }
    start = end;
  }
  if (start !== bytes.length) throw new Error("Trailing field bytes");
  doc.data = Object.fromEntries(fields);
  if (!documentRecord(doc)) throw new Error("Invalid document");
  return doc;
};

// A simpler alternative for documents with one dominant field. Keep small
// fields together and put the longest string or array last in the same value.
// The header locates that tail without a table entry for every small field.
const split = doc => {
  let name = null, longest = 1024;
  for (const [key, value] of Object.entries(doc.data)) {
    if ((typeof value === "string" || Array.isArray(value)) && value.length > longest) {
      name = key;
      longest = value.length;
    }
  }
  const header = encode([name, name === null ? doc : { ...doc, data: { ...doc.data, [name]: undefined } }]);
  const length = Buffer.alloc(4);
  length.writeUInt32LE(header.length);
  return Buffer.concat(name === null ? [length, header] : [length, header, encode(doc.data[name])]);
};

const joinFields = (bytes, select) => {
  const end = 4 + new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0, true);
  if (end > bytes.length) throw new Error("Truncated header");
  const [name, doc] = JSON.parse(decoder.decode(bytes.subarray(4, end)));
  if (name === null) {
    if (end !== bytes.length) throw new Error("Unexpected field");
  } else {
    if (typeof name !== "string" || Object.hasOwn(doc.data, name) || end === bytes.length) throw new Error("Invalid field");
    if (!select || select.has(name)) doc.data[name] = JSON.parse(decoder.decode(bytes.subarray(end)));
  }
  if (!documentRecord(doc)) throw new Error("Invalid document");
  return doc;
};

const layouts = [
  { name: "json", pack: encode, unpack: bytes => decode(bytes, documentRecord) },
  { name: "directory", pack, unpack },
  { name: "split", pack: split, unpack: joinFields },
];
const count = 64;
const timestamp = "2026-01-01T00:00:00.000Z";
const selected = ["title", "author.name"];
const wanted = new Set(selected.map(path => path.split(".")[0]));
const project = doc => ({ ...doc, data: projectDataFields(doc.data, selected) });
const median = values => +values.sort((a, b) => a - b)[Math.floor(values.length / 2)].toFixed(2);
const makeDoc = (shape, i) => {
  // Seeded, distinct content. Avoid benchmarking only highly compressible runs of "x".
  const text = createHash("shake256", { outputLength: 49152 }).update(String(i)).digest("base64");
  const body = shape === "vector"
    ? Array.from({ length: 1536 }, (_, j) => Math.sin(i + j))
    : text.slice(0, shape);
  return {
    collection: "notes", id: String(i), version: 1, createdAt: timestamp, updatedAt: timestamp,
    data: { title: "Note " + i, author: { name: "Zoë", active: true }, tags: ["db", null], body },
  };
};

// Include encoding and one atomic batch of records and events in the write
// timing. Index postings, API dispatch and replication are outside this test.
const writesFor = (docs, layout, index) => {
  const writes = [];
  for (const [i, doc] of docs.entries()) {
    const record = {
      live: true, version: 1, identity: { namespace: "notes", key: doc.id },
      manifest: { terms: [], edges: [], columns: [["title", doc.data.title]], measures: [] },
      body: layout.pack(doc),
    };
    const event = { ...record, kind: "put", generation: 1, seq: i + 1, at: Date.parse(timestamp), origin: "bench" };
    writes.push({ op: "put", key: Buffer.from([1, index, i]), value: encodeRecord(record) });
    writes.push({ op: "put", key: Buffer.from([2, index, i]), value: encodeEvent(event) });
  }
  return writes;
};

const compare = async (engine, shape) => {
  const docs = Array.from({ length: count }, (_, i) => makeDoc(shape, i));
  const damaged = pack(docs[0]);
  damaged.writeUInt32LE(0, 5 + damaged.readUInt32LE(1) + 12);
  assert.throws(() => unpack(damaged, wanted), /Invalid field directory/);
  const runs = layouts.map((layout, index) => {
    const keys = docs.map((_, i) => Buffer.from([1, index, i]));
    const read = async (i, narrow) => {
      const { body } = decodeRecord(await Effect.runPromise(engine.get(keys[i])));
      const doc = layout.unpack(body, narrow ? wanted : undefined);
      return narrow ? project(doc) : doc;
    };
    const write = () => Effect.runPromise(engine.write(writesFor(docs, layout, index)));
    return { layout, index, read, write, narrow: [], full: [], batch: [] };
  });
  for (const run of runs) {
    await run.write();
    for (const [i, doc] of docs.entries()) {
      assert.deepEqual(await run.read(i, true), project(doc));
      assert.deepEqual(await run.read(i, false), doc);
      const event = decodeEvent(await Effect.runPromise(engine.get(Buffer.from([2, run.index, i]))));
      assert.deepEqual(run.layout.unpack(event.body), doc);
      assert.deepEqual(run.layout.unpack(event.body, new Set(["body"])).data.body, doc.data.body);
    }
  }
  // Rotate layout and read order, with three warm-up and nine timed rounds.
  for (let round = 0; round < 12; round++) {
    for (let step = 0; step < runs.length; step++) {
      const run = runs[(step + round) % runs.length];
      const start = performance.now();
      await run.write();
      if (round >= 3) run.batch.push((performance.now() - start) * 1000 / count);
    }
    for (let step = 0; step < 2 * runs.length; step++) {
      const mode = (step + round) % (2 * runs.length);
      const run = runs[Math.floor(mode / 2)];
      const narrow = mode % 2 === 0;
      const start = performance.now();
      for (let i = 0; i < count * 4; i++) await run.read((i * 73) % count, narrow);
      if (round >= 3) (narrow ? run.narrow : run.full).push((performance.now() - start) * 1000 / (count * 4));
    }
  }
  return runs.map(({ layout, index, narrow, full, batch }) => ({
    shape, layout: layout.name,
    bytes: Math.round(writesFor(docs, layout, index).reduce((sum, w) => sum + w.value.length, 0) / count),
    selectedUs: median(narrow), fullUs: median(full), writeUs: median(batch),
  }));
};

const rows = [];
for (const [name, make] of [["sqlite", makeNodeSqliteEngine], ["rocksdb", makeRocksdbJsEngine]]) {
  const dir = mkdtempSync(join(tmpdir(), "zv-fields-"));
  try {
    await Effect.runPromise(Effect.scoped(Effect.gen(function* () {
      for (const shape of [256, 15000, 65536, "vector"]) {
        const engine = yield* make("bench-" + shape, dir);
        const results = yield* Effect.promise(() => compare(engine, shape));
        for (const result of results) rows.push({ engine: name, ...result });
      }
    })));
  } finally { rmSync(dir, { recursive: true, force: true }); }
}
console.log("Median µs per document for warm KV reads or batched writes. Bytes include record and event before compression.");
console.table(rows);
