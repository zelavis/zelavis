import * as Effect from "effect/Effect";
import * as Stream from "effect/Stream";
import { isRecord } from "../json-validation.js";
import { integration } from "../runtime/effect-boundary.js";
import type { ZelavisRouteResponse } from "../runtime/contracts.js";

export const MCP_PROTOCOL_VERSION = "2026-07-28";
export const MCP_VERSION_METADATA = "io.modelcontextprotocol/protocolVersion";
export const MCP_CLIENT_CAPABILITIES = "io.modelcontextprotocol/clientCapabilities";
const SUBSCRIPTION_ID = "io.modelcontextprotocol/subscriptionId";
const SUBSCRIBE_METHOD = "subscriptions/listen";
const POLL_INTERVAL = "2 seconds";
const LISTEN_WINDOW = "25 seconds";
const MAX_LISTENERS = 64;

export function createToolListSubscriptions() {
  let active = 0;
  return Effect.fn("Mcp.toolListSubscription")(function* (
    request: Request,
    readTools: (signal: AbortSignal) => Promise<unknown>,
  ): Effect.fn.Return<ZelavisRouteResponse | undefined, never> {
    if (request.headers.get("mcp-method") !== SUBSCRIBE_METHOD) return undefined;
    const failure = (status: number, message: string, id: string | number | null = null) => ({
      status,
      body: { jsonrpc: "2.0", id, error: { code: -32602, message } },
    });
    const accept = request.headers.get("accept")?.split(",").map((part) => part.split(";")[0]?.trim());
    if (!accept?.includes("text/event-stream") || !accept.includes("application/json")) {
      return { status: 406 };
    }
    if (request.headers.get("content-type")?.split(";")[0]?.trim() !== "application/json") {
      return { status: 415 };
    }
    const parsed = yield* Effect.result(integration(() => request.clone().json() as Promise<unknown>));
    if (parsed._tag === "Failure" || !isRecord(parsed.success)) return failure(400, "Invalid subscription request.");
    const rpc = parsed.success;
    const id = rpc.id;
    if ((typeof id !== "number" && typeof id !== "string") || rpc.method !== SUBSCRIBE_METHOD || rpc.jsonrpc !== "2.0" ||
        !isRecord(rpc.params) || !isRecord(rpc.params._meta) ||
        rpc.params._meta[MCP_VERSION_METADATA] !== MCP_PROTOCOL_VERSION ||
        !isRecord(rpc.params._meta[MCP_CLIENT_CAPABILITIES]) ||
        request.headers.get("mcp-protocol-version") !== MCP_PROTOCOL_VERSION ||
        !isRecord(rpc.params.notifications)) {
      return failure(400, "Invalid MCP subscription parameters.");
    }
    const toolsListChanged = rpc.params.notifications.toolsListChanged === true;
    if (active >= MAX_LISTENERS) return failure(503, "MCP subscription capacity reached.", id);
    const initial = toolsListChanged
      ? yield* Effect.result(integration(readTools))
      : undefined;
    if (initial?._tag === "Failure") return failure(503, "Unable to read the App tool catalogue.", id);
    const _meta = { [SUBSCRIPTION_ID]: id };
    const encoder = new TextEncoder();
    const event = (value: object) => encoder.encode(`data: ${JSON.stringify({ jsonrpc: "2.0", ...value })}\n\n`);
    const ack = event({
      method: "notifications/subscriptions/acknowledged",
      params: { _meta, notifications: toolsListChanged ? { toolsListChanged: true } : {} },
    });
    const complete = event({
      id,
      result: { resultType: "complete", _meta: { ..._meta, "io.modelcontextprotocol/serverInfo": { name: "zelavis-app", version: "2.0.0" } } },
    });

    const changes = Stream.unwrap(Effect.gen(function* () {
      if (active >= MAX_LISTENERS) return Stream.empty;
      yield* Effect.acquireRelease(
        Effect.sync(() => { active += 1; }),
        () => Effect.sync(() => { active -= 1; }),
      );
      let current = JSON.stringify(initial?.success);
      return Stream.fromEffectRepeat(Effect.gen(function* () {
        yield* Effect.sleep(POLL_INTERVAL);
        const tools = yield* integration(readTools, { interruptible: true });
        const revision = JSON.stringify(tools);
        if (revision === current) return encoder.encode(": keep-alive\n\n");
        current = revision;
        return event({ method: "notifications/tools/list_changed", params: { _meta } });
      })).pipe(Stream.interruptWhen(Effect.sleep(LISTEN_WINDOW)), Stream.catch(() => Stream.empty));
    }));
    const body = Stream.make(ack).pipe(
      Stream.concat(toolsListChanged ? changes : Stream.empty),
      Stream.concat(Stream.make(complete)),
    );
    return {
      status: 200,
      headers: { "content-type": "text/event-stream", "cache-control": "no-store", "x-accel-buffering": "no" },
      body: Stream.toReadableStream(body),
    };
  });
}
