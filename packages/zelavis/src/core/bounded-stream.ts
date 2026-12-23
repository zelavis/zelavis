import { Effect } from "effect";
import { integration, type IntegrationFailure } from "./runtime/effect-boundary.js";

/**
 * Raised when a streamed HTTP request, HTTP response, or package download
 * exceeds its byte ceiling. The underlying stream is cancelled immediately on
 * overflow so unbounded payloads are never buffered into memory.
 */
export class BoundedStreamExceededError extends Error {
  readonly label: string;
  readonly limit: number;

  constructor(label: string, limit: number) {
    super(`${label} exceeds the ${limit} byte limit.`);
    this.name = "BoundedStreamExceededError";
    this.label = label;
    this.limit = limit;
  }
}

const cancelQuietly = (target: { cancel?: () => Promise<unknown> } | null | undefined) =>
  target && typeof target.cancel === "function"
    ? integration(() => target.cancel!()).pipe(Effect.orElseSucceed(() => undefined))
    : Effect.void;

/**
 * Reads a Web `ReadableStream<Uint8Array>` chunk by chunk up to `limit` bytes.
 *
 * When a chunk would push the cumulative byte count past `limit`, the reader is
 * cancelled immediately and the Effect fails with `BoundedStreamExceededError`
 * without retaining the overflowing payload.
 */
export const readBoundedStream = Effect.fn("BoundedStream.readStream")(function* (
  stream: ReadableStream<Uint8Array> | null | undefined,
  limit: number,
  label: string,
): Effect.fn.Return<Uint8Array<ArrayBuffer>, BoundedStreamExceededError | IntegrationFailure> {
  if (!Number.isSafeInteger(limit) || limit < 0) {
    return yield* Effect.die(new RangeError(`${label} limit must be a non-negative integer.`));
  }
  if (!stream) return new Uint8Array(new ArrayBuffer(0));

  return yield* Effect.acquireUseRelease(
    Effect.sync(() => stream.getReader()),
    (reader) =>
      Effect.gen(function* () {
        const chunks: Uint8Array[] = [];
        let total = 0;

        while (true) {
          const step = yield* integration(() => reader.read());
          if (step.done) break;
          const chunk = step.value;
          if (!chunk || chunk.byteLength === 0) continue;
          if (total + chunk.byteLength > limit) {
            yield* cancelQuietly(reader);
            return yield* Effect.fail(new BoundedStreamExceededError(label, limit));
          }
          chunks.push(chunk);
          total += chunk.byteLength;
        }

        const out = new Uint8Array(new ArrayBuffer(total));
        let offset = 0;
        for (const chunk of chunks) {
          out.set(chunk, offset);
          offset += chunk.byteLength;
        }
        return out;
      }),
    (reader) => Effect.sync(() => {
      reader.releaseLock();
    }),
  );
});

/**
 * Reads a `Request` or `Response` body through a bounded stream.
 *
 * Checks `Content-Length` upfront for fast refusal (cancelling the stream),
 * then enforces the exact same ceiling while streaming because `Content-Length`
 * may be omitted, chunked, or dishonest.
 */
export const readBoundedBody = Effect.fn("BoundedStream.readBody")(function* (
  source: Request | Response,
  limit: number,
  label: string,
): Effect.fn.Return<Uint8Array<ArrayBuffer>, BoundedStreamExceededError | IntegrationFailure> {
  if (!Number.isSafeInteger(limit) || limit < 0) {
    return yield* Effect.die(new RangeError(`${label} limit must be a non-negative integer.`));
  }
  const declaredRaw = source.headers.get("content-length");
  if (declaredRaw !== null) {
    const declared = Number(declaredRaw.trim());
    if (Number.isFinite(declared) && declared > limit) {
      yield* cancelQuietly(source.body);
      return yield* Effect.fail(new BoundedStreamExceededError(label, limit));
    }
  }
  return yield* readBoundedStream(source.body, limit, label);
});

/** Reads a bounded UTF-8 text body from a `Request` or `Response`. */
export const readBoundedText = Effect.fn("BoundedStream.readText")(function* (
  source: Request | Response,
  limit: number,
  label: string,
): Effect.fn.Return<string, BoundedStreamExceededError | IntegrationFailure> {
  const bytes = yield* readBoundedBody(source, limit, label);
  return new TextDecoder().decode(bytes);
});

const MAX_ARCHIVE_PATH_LENGTH = 1024;

/**
 * Canonicalizes a relative archive path for tar and zip readers so redundant
 * `./` or `//` segments cannot disguise duplicate entries or path traversal.
 *
 * Returns `""` when the path resolves only to `.` or empty segments; throws
 * when the path contains NUL bytes, backslashes, a leading slash, a drive
 * prefix, or a `..` segment.
 */
export function canonicalizeArchivePath(rawPath: string): string {
  if (
    rawPath.length > MAX_ARCHIVE_PATH_LENGTH ||
    rawPath.includes("\0") ||
    rawPath.includes("\\") ||
    rawPath.startsWith("/")
  ) {
    throw new Error(`Archive entry path "${rawPath}" is not a safe relative path.`);
  }
  const rawSegments = rawPath.split("/");
  const clean: string[] = [];
  for (const segment of rawSegments) {
    if (segment === "" || segment === ".") continue;
    if (segment === "..") {
      throw new Error(`Archive entry path "${rawPath}" traverses outside the package root.`);
    }
    if (clean.length === 0 && /^[A-Za-z]:/.test(segment)) {
      throw new Error(`Archive entry path "${rawPath}" is not a safe relative path.`);
    }
    clean.push(segment);
  }
  return clean.join("/");
}
