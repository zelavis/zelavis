import { readdir } from "node:fs/promises";
import { join } from "node:path";
import { Effect } from "effect";
import { evaluate, integration, unwrapFailure, type IntegrationFailure } from "../../core/runtime/effect-boundary.js";
import { isRecord } from "../../core/json-validation.js";

/** Where a shard keeps the format that wrote it: up to format 2, and since format 4. Formats 1 and 3 were never published. */
const FORMAT_KEYS = ["09666f726d617400", "00666f726d617400"] as const;
const MAX_SHARD_FILES = 4096;

/**
 * The data format the SQLite shards of a Project themselves name, or `undefined` without any. A Project that recorded no
 * engine says nothing else about its data: `createdWith` is only where it began, and what ran it since may have written a
 * later format. Used by upgrades alone; the engine reads nothing but its own format. The Project is stopped.
 */
export const publishedDataFormat = Effect.fn("PublishedDataFormat.read")(function* (zelavis: string): Effect.fn.Return<number | undefined, IntegrationFailure> {
  const shards = join(zelavis, "data", "primary", "shards");
  const files = (yield* integration(() => readdir(shards)).pipe(
    Effect.catchIf(error => { const cause = unwrapFailure(error); return isRecord(cause) && cause.code === "ENOENT"; }, () => Effect.succeed([])),
  )).filter(name => name.endsWith(".sqlite"));
  if (files.length === 0) return undefined;
  const { DatabaseSync } = yield* integration(() => import("node:sqlite"));
  return yield* evaluate(() => {
    if (files.length > MAX_SHARD_FILES) throw new Error("The Project has too many shard files.");
    const found = new Set<number>();
    for (const file of files) {
      const database = new DatabaseSync(join(shards, file));
      try {
        const read = database.prepare("SELECT value FROM kv WHERE key = ?");
        for (const key of FORMAT_KEYS) {
          const value = read.get(Buffer.from(key, "hex"))?.value;
          if (value instanceof Uint8Array && value.length > 0 && value.length <= 8) found.add(Number(BigInt(`0x${Buffer.from(value).toString("hex")}`)));
        }
      } finally { database.close(); }
    }
    if (found.size > 1) throw new Error(`The Project's shards name different data formats (${[...found].sort((a, b) => a - b).join(", ")}).`);
    return [...found][0];
  });
});
