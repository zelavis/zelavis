import { Deferred, Effect, Exit, Semaphore, type Scope } from "effect";
import { StoreError } from "../errors.js";
import { equalBytes, type KvCondition, type KvEngine, type KvWrite } from "../kv.js";

type Permit = ReturnType<typeof Semaphore.makeUnsafe>;
const permits = new Map<string, { readonly permit: Permit; references: number }>();

/**
 * Bindings whose native file lock excludes every other process can serialize
 * conditions and batches here. Handles for the same file share a scoped permit.
 * Shared filesystems, raw external writers and remote takeover are unsupported.
 */
export const exclusiveKvEngine = (
  engine: KvEngine,
  identity?: string,
  sync?: Effect.Effect<void, StoreError>,
): Effect.Effect<KvEngine, never, Scope.Scope> => Effect.gen(function* () {
  const scope = yield* Effect.scope;
  const permit = yield* Effect.acquireRelease(Effect.sync(() => {
    if (identity === undefined) return Semaphore.makeUnsafe(1);
    const entry = permits.get(identity) ?? { permit: Semaphore.makeUnsafe(1), references: 0 };
    entry.references++;
    permits.set(identity, entry);
    return entry.permit;
  }), () => Effect.sync(() => {
    if (identity === undefined) return;
    const entry = permits.get(identity)!;
    if (--entry.references === 0) permits.delete(identity);
  }));
  const exclusive = Semaphore.withPermit(permit);
  if (sync !== undefined) {
    interface Queued {
      readonly writes: ReadonlyArray<KvWrite>;
      readonly conditions: ReadonlyArray<KvCondition>;
      readonly done: Deferred.Deferred<boolean, StoreError>;
    }
    const queue: Queued[] = [];
    const admission = Semaphore.makeUnsafe(256);
    let leading = false;
    let closing = false;
    let idle = Deferred.makeUnsafe<void>();
    Deferred.doneUnsafe(idle, Effect.void);

    const size = (entry: Queued): number => {
      let bytes = 0;
      for (const write of entry.writes) bytes += write.key.length + (write.op === "put" ? write.value.length : 0);
      for (const condition of entry.conditions) bytes += condition.key.length + (condition.value?.length ?? 0);
      return bytes;
    };
    const takeGroup = (): Queued[] => {
      let count = 1;
      let bytes = size(queue[0]!);
      while (count < queue.length && count < 64) {
        const next = size(queue[count]!);
        if (bytes + next > 16 * 1024 * 1024) break;
        bytes += next;
        count++;
      }
      return queue.splice(0, count);
    };
    const apply = (entry: Queued): Effect.Effect<boolean, StoreError> => Effect.gen(function* () {
      for (const condition of entry.conditions) {
        if (!equalBytes(yield* engine.get(condition.key), condition.value)) return false;
      }
      yield* engine.write(entry.writes);
      return true;
    });
    // Conditions and separate native transactions stay under one permit. Only
    // committed entries share the sync; a failed sync leaves their outcome ambiguous.
    const drain = Effect.uninterruptible(Effect.gen(function* () {
      yield* Effect.yieldNowWith(Number.MAX_SAFE_INTEGER);
      while (queue.length > 0) {
        let group: Queued[] = [];
        const run = yield* Effect.exit(exclusive(Effect.gen(function* () {
          group = takeGroup();
          const outcomes: Array<Exit.Exit<boolean, StoreError>> = [];
          for (const entry of group) outcomes.push(yield* Effect.exit(apply(entry)));
          const hasWrites = outcomes.some((outcome) => Exit.isSuccess(outcome) && outcome.value);
          const synced = hasWrites ? yield* Effect.exit(sync) : undefined;
          group.forEach((entry, index) => {
            const outcome = outcomes[index]!;
            Deferred.doneUnsafe(entry.done,
              Exit.isSuccess(outcome) && outcome.value && synced !== undefined && Exit.isFailure(synced)
                ? Effect.failCause(synced.cause)
                : outcome);
          });
        })));
        if (Exit.isFailure(run)) {
          for (const entry of [...group, ...queue.splice(0)]) Deferred.doneUnsafe(entry.done, Effect.failCause(run.cause));
        }
      }
      leading = false;
      Deferred.doneUnsafe(idle, Effect.void);
    }));
    const batch = (writes: ReadonlyArray<KvWrite>, conditions: ReadonlyArray<KvCondition>): Effect.Effect<boolean, StoreError> =>
      Semaphore.withPermit(admission)(Effect.uninterruptible(Effect.gen(function* () {
        if (closing) return yield* new StoreError({ op: "exclusive-kv.write", cause: new Error("The engine is closing") });
        const done = Deferred.makeUnsafe<boolean, StoreError>();
        queue.push({ writes, conditions, done });
        if (!leading) {
          leading = true;
          idle = Deferred.makeUnsafe<void>();
          // A scoped worker lets every caller, including the first, finish as
          // soon as its group is answered even under a continuous queue.
          yield* Effect.forkIn(drain, scope);
        }
        return yield* Deferred.await(done);
      })));

    return {
      ...engine,
      coordination: "engine",
      write: (writes) => batch(writes, []).pipe(Effect.asVoid),
      conditionalWrite: batch,
      close: Effect.uninterruptible(Effect.suspend(() => {
        closing = true;
        return Deferred.await(idle).pipe(Effect.andThen(exclusive(engine.close)));
      })),
    };
  }
  return {
    ...engine,
    coordination: "engine",
    write: (writes) => exclusive(engine.write(writes)),
    conditionalWrite: (writes, conditions) => exclusive(Effect.gen(function* () {
      for (const condition of conditions) {
        if (!equalBytes(yield* engine.get(condition.key), condition.value)) return false;
      }
      yield* engine.write(writes);
      return true;
    })),
  };
});
