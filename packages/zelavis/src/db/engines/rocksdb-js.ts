import { present, integrationValue } from "../../core/runtime/effect-boundary.js";
import { isUnknown, recordOf, parseJson } from "../../core/json-validation.js";
import { existsSync, mkdirSync, realpathSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Effect, Option, Stream, type Scope } from "effect";
import { StoreError } from "../errors.js";
import { compareKeys, prefixEnd } from "../keys.js";
import { scanRange, type KvDurability, type KvEngine, type KvEntry, type KvReader, type KvWrite } from "../kv.js";
import { exclusiveKvEngine } from "./exclusive-kv.js";
import { openShardOverKv, type OpenShardOptions } from "../kv-store.js";
import type { PartitionKey } from "../model.js";
import type { ShardStoreApi } from "../store.js";
import type { ShardId } from "../topology.js";

/**
 * RocksDB through `@harperfast/rocksdb-js`.
 *
 * The engine this replaces runs on the `rocksdb` package, which npm now marks
 * Discontinued. That is not a label problem: it ships no prebuilt binary for
 * the Node this repository runs, so it compiles from source, and its bundled
 * C++ no longer builds against a current Linux toolchain. The build is denied
 * in `pnpm-workspace.yaml` and the engine skips itself on CI as a result, which
 * is a supported engine in name only.
 *
 * This binding ships prebuilt binaries for eight platforms as optional
 * dependencies, so it installs without a compiler on the hosts that matter.
 *
 * Two of its defaults have to be overridden rather than inherited. Keys default
 * to `ordered-binary` and values to MessagePack, both of which would re-encode
 * bytes this store has already encoded — and this store's correctness rests on
 * its own byte order, not on another library's idea of one. `binary` for both
 * hands the bytes through untouched, which `db-rocksdb-js.test.mjs` checks
 * against the exact shapes `keys.ts` produces: escaped `0x00` and `0x01`, shared
 * prefixes, high bytes, and the empty value a posting is.
 *
 * What a commit promises is RocksDB's default, stated rather than hidden: the
 * write-ahead log is written but not fsynced per commit. A process that dies
 * loses nothing, because the log is in the operating system's page cache; a
 * machine that loses power can lose a suffix of recent commits, never leave a
 * hole. `db-durability.test.mjs` checks both, the second by cutting the log.
 * The binding has no per-commit log sync, so `durability: "power"` is refused
 * when the store opens rather than quietly given the weaker promise.
 *
 * The minimum peer version reports iterator errors (HarperFast/rocksdb-js#846).
 * The corruption tests cover both scans and point reads.
 */

/** What the database and a transaction both scan through. */
interface RocksdbJsReads {
  getRange: (options: {
    start?: Buffer;
    end?: Buffer;
    reverse?: boolean;
  }) => Iterable<{ key: Buffer; value: Buffer }>;
}

/** The shape used here, declared rather than imported so the package stays optional. */
interface RocksdbJsDatabase extends RocksdbJsReads {
  /** A value when the binding has it at hand, a promise when it has to read for it. */
  get: (key: Buffer) => Buffer | undefined | Promise<Buffer | undefined>;
  open: () => boolean;
  close: () => void;
  /** The native store, which a transaction is opened on. */
  store: { keyBuffer: Buffer };
  transaction: <A>(run: (txn: RocksdbJsTransaction) => A) => Promise<A | void>;
}

/** A transaction opened for reading only: it reads from the snapshot its first read takes. */
interface RocksdbJsReadTransaction extends RocksdbJsReads {
  getSync: (key: Buffer) => Buffer | undefined;
  abort: () => void;
}

interface RocksdbJsTransaction {
  putSync: (key: Buffer, value: Buffer) => void;
  removeSync: (key: Buffer) => void;
}

const loadRocksdbJs = Effect.tryPromise({
  try: () =>
    present(Effect.gen(function* () {
    return ((yield* integrationValue(import("@harperfast/rocksdb-js")))) as unknown as {
      RocksDatabase: new (
        path: string,
        options: Record<string, unknown>,
      ) => RocksdbJsDatabase;
      Transaction: new (store: unknown) => RocksdbJsReadTransaction;
      /** The binding's version and the RocksDB it was built against. */
      versions: Readonly<Record<string, string>>;
    };
  })),
  catch: (cause) => new StoreError({ op: "rocksdb-js.load", cause }),
});

/**
 * How this engine lays data out, written beside the data and checked on open.
 *
 * RocksDB will open any RocksDB directory, and nothing in one says how its keys
 * and values were encoded. Opened with the wrong encodings, every key reads as
 * something else and every write lands where no read will find it — silently,
 * because both sides are valid RocksDB. So the directory carries this, and an
 * open refuses one that says otherwise, or says nothing at all.
 *
 * `format` changes when this engine changes what it stores, not when the
 * binding or RocksDB does: those are recorded as `createdWith` for diagnosis,
 * and RocksDB itself refuses files it cannot read.
 */
const FORMAT = {
  engine: "rocksdb-js",
  format: 1,
  keyEncoding: "binary",
  encoding: "binary",
} as const;

export const FORMAT_FILE = "ZELAVIS-FORMAT.json";

const claimFormat = (path: string, versions: Readonly<Record<string, string>>): void => {
  const marker = join(path, FORMAT_FILE);
  const expected = Object.keys(FORMAT) as Array<keyof typeof FORMAT>;
  if (existsSync(marker)) {
    const found = parseJson(readFileSync(marker, "utf8"), recordOf(isUnknown));
    if (expected.some((field) => found[field] !== FORMAT[field])) {
      const described = Object.fromEntries(expected.map((field) => [field, found[field]]));
      throw new Error(
        `${path} was written as ${JSON.stringify(described)}, and this engine reads ` +
          `${JSON.stringify(FORMAT)}. It was not opened, because reading it as the ` +
          "wrong format would misread every key rather than fail.",
      );
    }
    return;
  }
  if (existsSync(join(path, "CURRENT"))) {
    throw new Error(
      `${path} holds a RocksDB database with no ${FORMAT_FILE}, so nothing records how ` +
        "its keys and values were encoded, and it was not opened. A directory written " +
        "by Zelavis's earlier `rocksdb` engine stores the same raw bytes and reads " +
        `correctly; adopting one is writing ${FORMAT_FILE} into it deliberately.`,
    );
  }
  mkdirSync(path, { recursive: true });
  // Renamed into place, so a crash leaves either no marker or a whole one.
  const temporary = `${marker}.tmp`;
  writeFileSync(temporary, `${JSON.stringify({ ...FORMAT, createdWith: versions }, null, 2)}\n`, {
    flush: true,
  });
  renameSync(temporary, marker);
};

/** Any key, read to make a transaction take its snapshot; the binding refuses an empty one. */
const SNAPSHOT_PROBE = Buffer.of(0);

/** Entries per step of a scan; see `scan`. */
const SCAN_BATCH = 1024;

const buf = (bytes: Uint8Array) =>
  Buffer.isBuffer(bytes) ? bytes : Buffer.from(bytes);

// The binding's binary encoder writes into a shared 4 KiB scratch buffer.
// Point operations also accept a standalone encoded key, whose entire length
// is significant. Supply exactly that space to the encoder for one synchronous
// call. Even a cache miss encodes the key before returning its read promise.
// Never change the native shared buffer or hold this override across a yield.
const withKeyBuffer = <A>(db: RocksdbJsDatabase, key: Uint8Array, run: () => A): A => {
  const shared = db.store.keyBuffer;
  if (key.length <= shared.length) return run();
  db.store.keyBuffer = Buffer.alloc(key.length);
  try { return run(); }
  finally { db.store.keyBuffer = shared; }
};

const closedDatabases = new WeakSet<object>();

const closeDatabase = (db: object & { close: () => void }) =>
  Effect.orDie(
    Effect.sync(() => {
      if (closedDatabases.has(db)) return;
      closedDatabases.add(db);
      db.close();
    }),
  );

export const makeRocksdbJsEngine = (
  partition: PartitionKey,
  directory: string,
): Effect.Effect<KvEngine, StoreError, Scope.Scope> =>
  Effect.acquireRelease(
    Effect.flatMap(loadRocksdbJs, ({ RocksDatabase, Transaction, versions }) =>
      Effect.try({
        try: () => {
          const path = join(directory, partition);
          claimFormat(path, versions);
          const db = new RocksDatabase(path, {
            // Both given explicitly. The defaults are `ordered-binary` keys and
            // MessagePack values, and either would re-encode bytes this store
            // has already encoded for its own ordering.
            keyEncoding: "binary",
            encoding: "binary",
          });
          // The constructor does not open; it only describes the database.
          db.open();
          return { db, Transaction };
        },
        catch: (cause) => new StoreError({ op: "rocksdb-js.open", cause }),
      }),
    ),
    ({ db }) => closeDatabase(db),
  ).pipe(
    Effect.flatMap(({ db, Transaction }) => {
      const fail = (op: string) => (cause: unknown) => new StoreError({ op, cause });

      /**
       * Reads through the database as it is, or through a transaction's
       * snapshot: the database's point read is asynchronous, a transaction's
       * synchronous.
       */
      const readerOn = (
        reads: RocksdbJsReads,
        read: (key: Buffer) => Effect.Effect<Buffer | undefined, StoreError>,
      ): KvReader => ({
        get: (key) => Effect.map(read(buf(key)), (value) => (value === undefined ? undefined : new Uint8Array(value))),

        scan: (prefix, options) =>
          Stream.unwrap(Effect.gen(function* () {
            const { lo, hi, empty } = scanRange(prefix, options);
            let left = options?.limit ?? Infinity;
            if (empty || left <= 0) return Stream.empty;
            const reverse = options?.reverse === true;
            // Iterators pass offsets into the native shared buffer, so both
            // bounds together must fit. Seek just outside the requested range
            // when needed and compare the complete keys before counting rows.
            const capacity = db.store.keyBuffer.length;
            const wide = lo.length + (hi?.length ?? 0) > capacity;
            const start = reverse
              ? hi !== undefined && hi.length > capacity ? prefixEnd(hi.subarray(0, capacity)) : hi
              : lo.subarray(0, capacity);
            // An empty bound is omitted rather than passed. The binding
            // rejects a zero-length key outright, and this store asks for
            // exactly that whenever it scans a whole tag — or, at the top,
            // the entire keyspace. Omitting the bound is what "from the
            // beginning" and "to the end" mean here.
            //
            // In reverse the binding reads `start` as an inclusive upper
            // bound and `end` as an exclusive lower one — the opposite of
            // the half-open range asked for. So a reverse scan starts at
            // `hi`, passes over `hi` itself, and stops at the first key below
            // `lo`: the same entries as the forward scan, read backwards.
            const entries = yield* Effect.try({
              try: () => reads
                .getRange({
                  ...(start === undefined || start.length === 0 ? {} : { start: buf(start) }),
                  ...(!reverse && !wide && hi !== undefined ? { end: buf(hi) } : {}),
                  reverse,
                })
                [Symbol.iterator](),
              catch: (cause) => new StoreError({ op: "rocksdb-js.scan", cause }),
            });
            // Closing the native iterator releases its snapshot. The stream's
            // scope runs this when the scan ends or the consumer stops early,
            // which would otherwise hold the snapshot until garbage collection.
            yield* Effect.addFinalizer(() => Effect.sync(() => { entries.return?.(); }));
            // Entries leave in batches, not one at a time. Each step of a
            // stream is a trip through the runtime, and per entry that cost
            // more than RocksDB did: a 100k-key scan took half again as long
            // as the binding's own iterator. The binding reads synchronously
            // anyway, so a batch costs one step.
            return Stream.paginate(undefined, () => Effect.try({
              try: (): readonly [ReadonlyArray<KvEntry>, Option.Option<undefined>] => {
                const batch: Array<KvEntry> = [];
                let finished = false;
                for (let visited = 0; visited < SCAN_BATCH; visited++) {
                  const step = entries.next();
                  if (step.done) {
                    finished = true;
                    break;
                  }
                  if (reverse) {
                    if (hi !== undefined && compareKeys(step.value.key, hi) >= 0) continue;
                    if (compareKeys(step.value.key, lo) < 0) {
                      finished = true;
                      break;
                    }
                  } else if (wide) {
                    if (compareKeys(step.value.key, lo) < 0) continue;
                    if (hi !== undefined && compareKeys(step.value.key, hi) >= 0) {
                      finished = true;
                      break;
                    }
                  }
                  batch.push({
                    key: new Uint8Array(step.value.key),
                    value: new Uint8Array(step.value.value),
                  });
                  if (--left <= 0) {
                    finished = true;
                    break;
                  }
                }
                return [batch, finished ? Option.none() : Option.some(undefined)];
              },
              catch: (cause) => new StoreError({ op: "rocksdb-js.scan", cause }),
            }));
          })),
      });

      return exclusiveKvEngine({
        ...readerOn(db, (key) => Effect.suspend(() => {
          let pending: Buffer | undefined | Promise<Buffer | undefined>;
          try {
            pending = withKeyBuffer(db, key, () => db.get(key));
          } catch (cause) {
            return Effect.fail(fail("rocksdb-js.get")(cause));
          }
          return pending instanceof Promise
            ? Effect.tryPromise({ try: () => pending, catch: fail("rocksdb-js.get") })
            : Effect.succeed(pending);
        })),

        write: (writes: ReadonlyArray<KvWrite>) =>
          Effect.tryPromise({
            try: () =>
              // One Zelavis batch is one RocksDB transaction. The store's whole
              // atomicity story is this call: a transaction that committed half
              // of a batch would leave a payload without its manifest, or a
              // posting with no event behind it.
              db.transaction((txn) => {
                for (const write of writes) {
                  withKeyBuffer(db, write.key, () => {
                    if (write.op === "put") txn.putSync(buf(write.key), buf(write.value));
                    else txn.removeSync(buf(write.key));
                  });
                }
              }),
            catch: fail("rocksdb-js.write"),
          }).pipe(Effect.asVoid),

        snapshot: Effect.map(
          Effect.acquireRelease(
            Effect.try({
              try: () => {
                const transaction = new Transaction(db.store);
                // The binding takes a transaction's snapshot at its first read,
                // so it is read once here, as the snapshot is taken.
                transaction.getSync(SNAPSHOT_PROBE);
                return transaction;
              },
              catch: fail("rocksdb-js.snapshot"),
            }),
            // Nothing was written through it, so aborting only releases its snapshot.
            (transaction) => Effect.sync(() => transaction.abort()),
          ),
          (transaction) => readerOn(transaction, (key) =>
            Effect.try({ try: () => withKeyBuffer(db, key, () => transaction.getSync(key)), catch: fail("rocksdb-js.get") })),
        ),

        close: closeDatabase(db),
      }, realpathSync(join(directory, partition)));
    }),
  );

export const makeRocksdbJsStore = (
  shard: ShardId,
  directory: string,
  options?: OpenShardOptions & { readonly durability?: KvDurability },
): Effect.Effect<ShardStoreApi, StoreError, Scope.Scope> =>
  Effect.gen(function* () {
    if (options?.durability === "power") {
      return yield* new StoreError({ op: "rocksdb-js.open", cause: new Error(
        "rocksdb cannot flush every commit through this binding; open it with durability \"crash\" or choose sqlite or lmdb for \"power\"") });
    }
    const engine = yield* makeRocksdbJsEngine(shard, directory);
    return yield* openShardOverKv(shard, engine, options);
  });
