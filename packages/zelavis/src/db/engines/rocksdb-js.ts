import { present, integrationValue } from "../../core/runtime/effect-boundary.js";
import { isUnknown, recordOf, parseJson } from "../../core/json-validation.js";
import { existsSync, mkdirSync, realpathSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Effect, Option, Stream, type Scope } from "effect";
import { ReadBudgetExceeded, StoreError } from "../errors.js";
import { compareKeys, prefixEnd } from "../keys.js";
import { scanRange, type KvDurability, type KvEngine, type KvEntry, type KvReadBudget, type KvReader, type KvWrite } from "../kv.js";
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
 * With `durability: "power"`, ready transactions share a WAL sync before
 * their callers are answered. Older bindings without `syncWal` refuse that
 * durability at open rather than quietly giving the weaker promise.
 *
 * The minimum peer version reports iterator errors (HarperFast/rocksdb-js#846).
 * The corruption tests cover both scans and point reads.
 */

interface RocksdbJsRange {
  readonly start?: Buffer;
  readonly end?: Buffer;
  readonly reverse?: boolean;
  readonly exclusiveStart?: boolean;
  readonly inclusiveEnd?: boolean;
}

/** What the database and a transaction both scan through. */
interface RocksdbJsReads {
  getRange: (options: RocksdbJsRange) => Iterable<{ key: Buffer; value: Buffer }>;
}

/** The shape used here, declared rather than imported so the package stays optional. */
interface RocksdbJsDatabase {
  /** A value when the binding has it at hand, a promise when it has to read for it. */
  get: (key: Buffer) => Buffer | undefined | Promise<Buffer | undefined>;
  open: () => boolean;
  close: () => void;
  /** The native store, which a transaction is opened on. */
  store: { keyBuffer: Buffer };
  transaction: <A>(run: (txn: RocksdbJsTransaction) => A) => Promise<A | void>;
  syncWal?: () => Promise<void>;
  use?: (name: string) => RocksdbJsDatabase;
  getSync: (key: Buffer, options?: { transaction: RocksdbJsReadTransaction }) => Buffer | undefined;
  getRange: (options: RocksdbJsRange & { transaction?: RocksdbJsReadTransaction }) => ReturnType<RocksdbJsReads["getRange"]>;
  putSync: (key: Buffer, value: Buffer, options: { transaction: RocksdbJsTransaction }) => void;
  removeSync: (key: Buffer, options: { transaction: RocksdbJsTransaction }) => void;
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

const rocksdbBinding = (moduleUrl?: URL) => Effect.tryPromise({
  try: () =>
    present(Effect.gen(function* () {
    return ((yield* integrationValue(moduleUrl === undefined ? import("@harperfast/rocksdb-js") : import(moduleUrl.href)))) as unknown as {
      RocksDatabase: { new (
        path: string,
        options: Record<string, unknown>,
      ): RocksdbJsDatabase; readonly prototype: RocksdbJsDatabase };
      Transaction: new (store: unknown) => RocksdbJsReadTransaction;
      /** The binding's version and the RocksDB it was built against. */
      versions: Readonly<Record<string, string>>;
    };
  })),
  catch: (cause) => new StoreError({ op: "rocksdb-js.load", cause }),
});

const loadRocksdbJs = rocksdbBinding();

export const rocksdbSupportsPower = Effect.map(
  loadRocksdbJs,
  ({ RocksDatabase }) => typeof RocksDatabase.prototype.syncWal === "function",
);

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

// A format with a size column family from its first write. This preserves the
// raw data layout of existing local databases and refuses to open one as a
// size-indexed shard without an independently verified copy.
const SIZED_FORMAT = { ...FORMAT, format: 2 } as const;
const SIZES = "zelavis-value-sizes";
const SIZE_BYTES = 4;
const MAX_SIZED_KEY_BYTES = 64 * 1024;
const MIN_SIZED_BINDING_MINOR = 13;

export const FORMAT_FILE = "ZELAVIS-FORMAT.json";

const claimFormat = (path: string, versions: Readonly<Record<string, string>>, format: typeof FORMAT | typeof SIZED_FORMAT): void => {
  const marker = join(path, FORMAT_FILE);
  const expected = Object.keys(FORMAT) as Array<keyof typeof FORMAT>;
  if (existsSync(marker)) {
    const found = parseJson(readFileSync(marker, "utf8"), recordOf(isUnknown));
    if (expected.some((field) => found[field] !== format[field])) {
      const described = Object.fromEntries(expected.map((field) => [field, found[field]]));
      throw new Error(
        `${path} was written as ${JSON.stringify(described)}, and this engine reads ` +
          `${JSON.stringify(format)}. It was not opened, because reading it as the ` +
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
  writeFileSync(temporary, `${JSON.stringify({ ...format, createdWith: versions }, null, 2)}\n`, {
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

const openRocksdbJsEngine = (
  partition: PartitionKey,
  directory: string,
  durability: KvDurability,
  sized: boolean,
  moduleUrl?: URL,
): Effect.Effect<KvEngine, StoreError, Scope.Scope> =>
  Effect.acquireRelease(
    Effect.flatMap(moduleUrl === undefined ? loadRocksdbJs : rocksdbBinding(moduleUrl), ({ RocksDatabase, Transaction, versions }) =>
      Effect.try({
        try: () => {
          const path = join(directory, partition);
          if (sized) {
            const release = /^2\.(\d+)\.\d+$/.exec(versions["rocksdb-js"] ?? "");
            if (release === null || Number(release[1]) < MIN_SIZED_BINDING_MINOR || typeof RocksDatabase.prototype.use !== "function") {
              throw new Error("Bounded RocksDB reads require a release of @harperfast/rocksdb-js from 2.13.0 up to 3.0.0");
            }
          }
          claimFormat(path, versions, sized ? SIZED_FORMAT : FORMAT);
          const db = new RocksDatabase(path, {
            // Both given explicitly. The defaults are `ordered-binary` keys and
            // MessagePack values, and either would re-encode bytes this store
            // has already encoded for its own ordering.
            keyEncoding: "binary",
            encoding: "binary",
          });
          if (durability === "power" && typeof db.syncWal !== "function") {
            throw new Error("rocksdb power durability requires a binding with syncWal; upgrade @harperfast/rocksdb-js");
          }
          // The constructor does not open; it only describes the database.
          try {
            db.open();
            return { db, sizes: sized ? db.use!(SIZES) : undefined, Transaction, syncWal: db.syncWal?.bind(db) };
          } catch (cause) {
            try { db.close(); }
            catch (cleanup) { throw new AggregateError([cause, cleanup], "RocksDB open and cleanup failed"); }
            throw cause;
          }
        },
        catch: (cause) => new StoreError({ op: "rocksdb-js.open", cause }),
      }),
    ),
    ({ db, sizes }) => sizes === undefined ? closeDatabase(db) : closeDatabase(sizes).pipe(Effect.ensuring(closeDatabase(db))),
  ).pipe(
    Effect.flatMap(({ db, sizes, Transaction, syncWal }) => {
      const fail = (op: string) => (cause: unknown) => new StoreError({ op, cause });
      const attempt = <A>(op: string, run: () => A): Effect.Effect<A, StoreError> =>
        Effect.try({ try: run, catch: (cause) => cause instanceof ReadBudgetExceeded ? cause : fail(op)(cause) }).pipe(
          Effect.catchTag("ReadBudgetExceeded", Effect.die),
        );

      /** Scan a payload view directly, or walk a snapshot's size index and admit individual payload reads. */
      const scanOn = (
        reads: RocksdbJsReads,
        load?: (entry: { key: Buffer; value: Buffer }) => Buffer,
        budget?: KvReadBudget,
      ): KvReader["scan"] => (prefix, options) =>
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
                  ...(reverse && budget !== undefined ? {
                    inclusiveEnd: false,
                    exclusiveStart: false,
                    ...(!wide && lo.length > 0 ? { end: buf(lo) } : {}),
                  } : {}),
                  reverse,
                })
                [Symbol.iterator](),
              catch: (cause) => new StoreError({ op: "rocksdb-js.scan", cause }),
            });
            // Closing the native iterator releases its snapshot. The stream's
            // scope runs this when the scan ends or the consumer stops early,
            // which would otherwise hold the snapshot until garbage collection.
            yield* Effect.addFinalizer(() => Effect.sync(() => { entries.return?.(); }));
            // Batch unrestricted scans to amortize stream overhead. A bounded
            // scan yields one admitted row at a time so an early consumer exit
            // does not spend the rest of the batch.
            const batchSize = load === undefined ? SCAN_BATCH : 1;
            return Stream.paginate(undefined, () => attempt("rocksdb-js.scan", () => {
              const batch: Array<KvEntry> = [];
              for (let visited = 0; visited < batchSize; visited++) {
                const step = entries.next();
                if (step.done) return [batch, Option.none()] as const;
                const { key } = step.value;
                if (reverse || wide) {
                  const below = compareKeys(key, lo) < 0;
                  const above = hi !== undefined && compareKeys(key, hi) >= 0;
                  if (reverse ? below : above) return [batch, Option.none()] as const;
                  if (reverse ? above : below) {
                    // A truncated native seek can visit metadata outside the
                    // requested range. Count that work before taking another step.
                    budget?.spend(1, key.length + SIZE_BYTES);
                    continue;
                  }
                }
                const value = load === undefined ? step.value.value : load(step.value);
                batch.push({ key: new Uint8Array(key), value: new Uint8Array(value) });
                if (--left <= 0) return [batch, Option.none()] as const;
              }
              return [batch, Option.some(undefined)] as const;
            }));
          }));

      const readerOn = (
        reads: RocksdbJsReads,
        read: (key: Buffer) => Effect.Effect<Buffer | undefined, StoreError>,
      ): KvReader => ({
        get: (key) => Effect.map(read(buf(key)), (value) => (value === undefined ? undefined : new Uint8Array(value))),
        scan: scanOn(reads),
      });

      const sizeOf = (entry: Buffer): number => {
        if (entry.length !== SIZE_BYTES) throw new Error("Invalid RocksDB value size");
        return entry.readUInt32LE();
      };
      const boundedOn = (index: RocksdbJsDatabase, transaction: RocksdbJsReadTransaction, budget: KvReadBudget): KvReader => {
        const options = { transaction };
        // The size column family has fixed-width values and bounded keys. Only
        // its metadata iterator runs ahead of admission, never a payload iterator.
        // Both views read from this same native snapshot, including after a
        // concurrent overwrite or delete.
        const load = (key: Buffer, size: number): Buffer => {
          budget.spend(1, key.length + size);
          const value = withKeyBuffer(db, key, () => transaction.getSync(key));
          if (value === undefined || value.length !== size) throw new Error("RocksDB value and its size index disagree");
          return value;
        };
        return {
          get: (bytes) => attempt("rocksdb-js.get", () => {
            const key = buf(bytes);
            if (budget.remainingEntries() < 1 || budget.remainingBytes() < key.length) budget.spend(1, key.length);
            const size = withKeyBuffer(index, key, () => index.getSync(key, options));
            if (size !== undefined) return new Uint8Array(load(key, sizeOf(size)));
            budget.spend(1, key.length);
            return undefined;
          }),
          scan: scanOn({ getRange: (range) => index.getRange({ ...range, transaction }) },
            ({ key, value }) => load(key, sizeOf(value)), budget),
        };
      };
      const takeSnapshot = Effect.acquireRelease(
        attempt("rocksdb-js.snapshot", () => {
          const transaction = new Transaction(db.store);
          try {
            // Pin the snapshot on open. The bounded format probes only metadata.
            if (sizes === undefined) transaction.getSync(SNAPSHOT_PROBE);
            else sizes.getSync(SNAPSHOT_PROBE, { transaction });
            return transaction;
          } catch (cause) {
            transaction.abort();
            throw cause;
          }
        }),
        (transaction) => Effect.sync(() => transaction.abort()),
      );
      const snapshot = Effect.map(takeSnapshot, (transaction): KvReader => ({
        ...readerOn(transaction, (key) =>
          attempt("rocksdb-js.get", () => withKeyBuffer(db, key, () => transaction.getSync(key)))),
        ...(sizes === undefined ? {} : { bounded: (budget: KvReadBudget) => boundedOn(sizes, transaction, budget) }),
      }));
      const bounded = sizes === undefined ? {} : {
        bounded: (budget: KvReadBudget): KvReader => {
          const takeReader = Effect.map(takeSnapshot, (transaction) => boundedOn(sizes, transaction, budget));
          return {
            get: (key) => Effect.scoped(Effect.flatMap(takeReader, (reader) => reader.get(key))),
            scan: (prefix, options) => Stream.unwrap(Effect.map(takeReader, (reader) => reader.scan(prefix, options))),
          };
        },
      };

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
          Effect.uninterruptible(Effect.tryPromise({
              try: () =>
                // One Zelavis batch is one RocksDB transaction. The store's whole
                // atomicity story is this call: a transaction that committed half
                // of a batch would leave a payload without its manifest, or a
                // posting with no event behind it.
                db.transaction((txn) => {
                  for (const write of writes) {
                    const key = buf(write.key);
                    if (sizes !== undefined && key.length > MAX_SIZED_KEY_BYTES) {
                      throw new Error("Bounded RocksDB key exceeds 64 KiB");
                    }
                    withKeyBuffer(db, key, () => {
                      if (write.op === "put") txn.putSync(key, buf(write.value));
                      else txn.removeSync(key);
                    });
                    if (sizes !== undefined) {
                      withKeyBuffer(sizes, key, () => {
                        if (write.op === "delete") sizes.removeSync(key, { transaction: txn });
                        else {
                          const size = Buffer.alloc(SIZE_BYTES);
                          size.writeUInt32LE(write.value.length);
                          sizes.putSync(key, size, { transaction: txn });
                        }
                      });
                    }
                  }
                }),
            catch: fail("rocksdb-js.write"),
          }).pipe(Effect.asVoid)),

        snapshot,
        ...bounded,

        close: sizes === undefined ? closeDatabase(db) : closeDatabase(sizes).pipe(Effect.ensuring(closeDatabase(db))),
      }, realpathSync(join(directory, partition)), durability === "power"
        ? syncWal === undefined
          ? Effect.fail(fail("rocksdb-js.syncWal")(new Error("WAL sync is unavailable")))
          : Effect.tryPromise({ try: syncWal, catch: fail("rocksdb-js.syncWal") })
        : undefined);
    }),
  );

export const makeRocksdbJsEngine = (partition: PartitionKey, directory: string, durability: KvDurability = "crash") =>
  openRocksdbJsEngine(partition, directory, durability, false);

/** For newly provisioned shards that must enforce a per-read work budget. */
export const makeBoundedRocksdbJsEngine = (partition: PartitionKey, directory: string, durability: KvDurability = "crash", moduleUrl?: URL) =>
  openRocksdbJsEngine(partition, directory, durability, true, moduleUrl);

export const makeRocksdbJsStore = (
  shard: ShardId,
  directory: string,
  options?: OpenShardOptions & { readonly durability?: KvDurability },
): Effect.Effect<ShardStoreApi, StoreError, Scope.Scope> =>
  Effect.gen(function* () {
    const engine = yield* makeRocksdbJsEngine(shard, directory, options?.durability);
    return yield* openShardOverKv(shard, engine, options);
  });
