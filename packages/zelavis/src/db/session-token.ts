/**
 * Session-token consistency for read-your-writes across replicas.
 *
 * A `SessionToken` names a partition, its incarnation (life), and the minimum
 * log head a reader must have applied before serving a consistent read. A
 * replica that holds the same incarnation at or past `head` can answer
 * immediately with strict read-your-writes; a replica behind `head` waits
 * boundedly for replication to catch up before failing with `FollowerBehind`,
 * and a replica holding another incarnation refuses with `CursorFromAnotherLife`.
 */
import { Clock, Duration, Effect, Schema, SubscriptionRef } from "effect";
import { CursorFromAnotherLife, FollowerBehind, type DbError } from "./errors.js";
import type { PartitionKey } from "./model.js";
import type { PartitionStats } from "./store.js";

const TOKEN_PREFIX = "zvst1:";
const MAX_TOKEN_LENGTH = 512;
const DEFAULT_WAIT_MILLIS = 5_000;
const MAX_WAIT_MILLIS = 30_000;
const DEFAULT_POLL_MILLIS = 25;

export interface SessionToken {
  readonly partition: PartitionKey;
  readonly incarnation: string;
  readonly head: number;
}

const SessionTokenPayload = Schema.fromJsonString(
  Schema.Struct({
    p: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(256)),
    i: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(128)),
    h: Schema.Natural,
  }),
);
const decodePayload = Schema.decodeUnknownOption(SessionTokenPayload);

/** Encode a session token into an opaque wire string suitable for HTTP headers or client cursors. */
export function formatSessionToken(token: SessionToken): string {
  if (!Number.isSafeInteger(token.head) || token.head < 0) {
    throw new RangeError("SessionToken head must be a non-negative safe integer.");
  }
  const encoded = Buffer.from(
    JSON.stringify({ p: token.partition, i: token.incarnation, h: token.head }),
    "utf8",
  ).toString("base64url");
  return `${TOKEN_PREFIX}${encoded}`;
}

/** Decode and validate a wire session token; returns `undefined` on malformed input. */
export function parseSessionToken(raw: string): SessionToken | undefined {
  if (typeof raw !== "string" || raw.length === 0 || raw.length > MAX_TOKEN_LENGTH || !raw.startsWith(TOKEN_PREFIX)) {
    return undefined;
  }
  const body = raw.slice(TOKEN_PREFIX.length);
  if (!/^[A-Za-z0-9_-]+$/u.test(body)) return undefined;
  const decoded = decodePayload(Buffer.from(body, "base64url").toString("utf8"));
  if (decoded._tag === "None") return undefined;
  return {
    partition: decoded.value.p as PartitionKey,
    incarnation: decoded.value.i,
    head: decoded.value.h,
  };
}

/** Build a session token from a partition's current stats (returns `undefined` if the partition has never been written). */
export function sessionTokenFromStats(partition: PartitionKey, stats: Pick<PartitionStats, "head" | "incarnation">): SessionToken | undefined {
  if (stats.incarnation === undefined) return undefined;
  return { partition, incarnation: stats.incarnation, head: stats.head };
}

/**
 * Wait until a replica's local partition stats have reached `token.head` in the same incarnation.
 *
 * Returns the observed `PartitionStats` once satisfied, fails with `CursorFromAnotherLife` if the
 * replica holds a different partition incarnation, or fails with `FollowerBehind` once `timeoutMillis`
 * elapses.
 */
export const awaitSessionToken = (input: {
  readonly stats: Effect.Effect<Pick<PartitionStats, "head" | "incarnation">, DbError>;
  readonly token: SessionToken;
  /** Optional change counter incremented whenever the replica commits a batch, avoiding fixed sleep latency. */
  readonly writes?: SubscriptionRef.SubscriptionRef<number>;
  readonly timeoutMillis?: number;
  readonly pollMillis?: number;
}): Effect.Effect<Pick<PartitionStats, "head" | "incarnation">, DbError | FollowerBehind> =>
  Effect.gen(function* () {
    const timeoutMillis = Math.min(MAX_WAIT_MILLIS, Math.max(0, Math.floor(input.timeoutMillis ?? DEFAULT_WAIT_MILLIS)));
    const pollMillis = Math.min(1_000, Math.max(5, Math.floor(input.pollMillis ?? DEFAULT_POLL_MILLIS)));
    const startedAt = yield* Clock.currentTimeMillis;
    const deadline = startedAt + timeoutMillis;

    for (;;) {
      const current = yield* input.stats;
      if (current.incarnation !== undefined && current.incarnation !== input.token.incarnation) {
        return yield* new CursorFromAnotherLife({ partition: input.token.partition });
      }
      if (current.incarnation === input.token.incarnation && current.head >= input.token.head) {
        return current;
      }
      const now = yield* Clock.currentTimeMillis;
      if (now >= deadline) {
        return yield* new FollowerBehind({
          partition: input.token.partition,
          head: current.head,
          required: input.token.head,
        });
      }
      const remaining = deadline - now;
      yield* Effect.sleep(Duration.millis(Math.min(pollMillis, remaining)));
    }
  });
