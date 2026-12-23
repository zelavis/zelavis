import { createCipheriv, createDecipheriv, createHmac, randomBytes } from "node:crypto";
import { Effect } from "effect";
import { MAX_RESULT_BYTES, type SharedResults } from "./query-cache.js";

export const MAX_ENVELOPE = MAX_RESULT_BYTES + 28;

interface EnvelopeTransport {
  get(id: string): Effect.Effect<Buffer | null | undefined, unknown>;
  put(id: string, value: Buffer, ttl: number): Effect.Effect<void, unknown>;
}

/** The storage peer sees only a keyed name and an authenticated, encrypted result. */
export function encryptedResults(secret: string, namespace: string, transport: EnvelopeTransport): SharedResults {
  const master = Buffer.from(secret, "base64url");
  const derive = (use: string) => createHmac("sha256", master).update(JSON.stringify(["zelavis/query/v1", namespace, use])).digest();
  const names = derive("names"), encryption = derive("values");
  const address = (key: string) => "zv:q:1:" + createHmac("sha256", names).update(key).digest("base64url");
  return {
    get: key => Effect.gen(function* () {
      const id = address(key);
      const data = yield* transport.get(id);
      if (data === undefined || data === null) return data;
      return yield* Effect.try(() => {
        if (data.length < 29 || data.length > MAX_ENVELOPE) throw new Error("Invalid cache envelope");
        const decipher = createDecipheriv("aes-256-gcm", encryption, data.subarray(0, 12));
        decipher.setAAD(Buffer.from(id));
        decipher.setAuthTag(data.subarray(12, 28));
        const body = decipher.update(data.subarray(28)), tail = decipher.final();
        return (tail.length ? Buffer.concat([body, tail]) : body).toString("utf8");
      });
    }),
    put: (key, text, ttl) => Effect.gen(function* () {
      const id = address(key);
      const envelope = yield* Effect.try(() => {
        const iv = randomBytes(12);
        const cipher = createCipheriv("aes-256-gcm", encryption, iv);
        cipher.setAAD(Buffer.from(id));
        const body = cipher.update(text, "utf8"), tail = cipher.final();
        return Buffer.concat([iv, cipher.getAuthTag(), body, tail]);
      });
      yield* transport.put(id, envelope, ttl);
    }),
  };
}
