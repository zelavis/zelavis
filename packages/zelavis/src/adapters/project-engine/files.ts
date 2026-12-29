import { randomUUID } from "node:crypto";
import { readFile, rename, rm, writeFile } from "node:fs/promises";
import * as Effect from "effect/Effect";
import { isRecord, parseJson } from "../../core/json-validation.js";
import { evaluate, integration, unwrapFailure } from "../../core/runtime/effect-boundary.js";

export const readDescriptor = Effect.fn("ProjectEngine.readDescriptor")(function* (path: string) {
  const source = yield* integration(() => readFile(path, "utf8")).pipe(Effect.catchIf(error => {
    const cause = unwrapFailure(error);
    return isRecord(cause) && cause.code === "ENOENT";
  }, () => Effect.succeed(undefined)));
  return source === undefined ? undefined : yield* evaluate(() => parseJson(source, isRecord, "Project descriptor"));
});

export const writeDescriptor = Effect.fn("ProjectEngine.writeDescriptor")(function* (path: string, value: Readonly<Record<string, unknown>>) {
  const temporary = `${path}.${randomUUID()}`;
  yield* integration(() => writeFile(temporary, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 })).pipe(
    Effect.andThen(integration(() => rename(temporary, path))),
    Effect.ensuring(integration(() => rm(temporary, { force: true })).pipe(Effect.orDie)));
});
