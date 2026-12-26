import { trimTrailing } from "../core/trim.js";
import { createInterface } from "node:readline";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Stream from "effect/Stream";
import { evaluate, integration, integrationValue, present, IntegrationFailure } from "../core/runtime/effect-boundary.js";
import { MCP_VERSION_METADATA, mcpRoutingHeaders, readMcpMessages } from "../sdk/app-client.js";
import { createZelavisClient, type ZelavisClient, type ZelavisMcpClient } from "../sdk/fetch.js";
import { withAuthSessionFile } from "./auth-session-file.js";

export const mcpUsage =
  "zelavis mcp [stdio|tools|call|ping] [tool] [--data JSON] [--project ID | --app] [--tenant ID] [--url URL] [--token TOKEN] [--session-file FILE] [--json]";

export interface NodeStdioStreams {
  readonly stdin?: NodeJS.ReadableStream;
  readonly stdout?: NodeJS.WritableStream;
  readonly stderr?: NodeJS.WritableStream;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Relay stdio to the same live catalogue and authority as the HTTP transport. */
const relayMcpStdio = Effect.fn("Mcp.relayStdio")(function* (
  mcp: ZelavisMcpClient,
  streams: NodeStdioStreams = {},
) {
  const output = streams.stdout ?? process.stdout;
  const write = (message: unknown) => Effect.callback<void, IntegrationFailure>((resume) => {
    output.write(`${JSON.stringify(message)}\n`, (error) =>
      resume(error ? Effect.fail(new IntegrationFailure(error)) : Effect.void),
    );
  });
  let version: string | undefined;
  let sessionId: string | null = null;
  const subscriptions = new Map<string | number, Fiber.Fiber<void, IntegrationFailure>>();
  const lines = yield* Effect.acquireRelease(
    Effect.sync(() => createInterface({ input: streams.stdin ?? process.stdin, crlfDelay: Infinity })),
    (input) => Effect.sync(() => input.close()),
  );
  yield* Stream.fromAsyncIterable(lines, (cause) => new IntegrationFailure(cause)).pipe(
    Stream.runForEach((line) => Effect.gen(function* () {
      if (!line.trim()) return;
      const parsed = yield* Effect.result(evaluate(() => JSON.parse(line) as unknown));
      if (parsed._tag === "Failure") {
        yield* write({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Invalid JSON." } });
        return;
      }
      const message = parsed.success;
      if (!isObject(message) || typeof message.method !== "string" || message.jsonrpc !== "2.0") {
        yield* write({ jsonrpc: "2.0", id: null, error: { code: -32600, message: "Invalid MCP request." } });
        return;
      }
      const method = message.method;
      const params = isObject(message.params) ? message.params : {};
      const requestId = params.requestId;
      if (method === "notifications/cancelled" && (typeof requestId === "string" || typeof requestId === "number")) {
        const listener = subscriptions.get(requestId);
        if (listener) {
          yield* Fiber.interrupt(listener);
          return;
        }
      }
      const forward = Effect.gen(function* () {
        const meta = params._meta;
        const declaredVersion = isObject(meta) ? meta[MCP_VERSION_METADATA] : undefined;
        const modern = typeof declaredVersion === "string" ? declaredVersion : undefined;
        const headers = modern ? mcpRoutingHeaders(method, params, modern) : new Headers();
        if (!modern) {
          if (version) headers.set("MCP-Protocol-Version", version);
          if (sessionId) headers.set("Mcp-Session-Id", sessionId);
        }
        const response = yield* integration((signal) => mcp.request(message, headers, signal), { interruptible: true });
        if (method === "subscriptions/listen" && response.body && response.headers.get("content-type")?.startsWith("text/event-stream")) {
          yield* Stream.fromReadableStream({ evaluate: () => response.body!, onError: (cause) => new IntegrationFailure(cause) }).pipe(
            Stream.decodeText(),
            Stream.splitLines,
            Stream.filter((line) => line.startsWith("data: ")),
            Stream.runForEach((line) => evaluate(() => JSON.parse(line.slice(6)) as unknown).pipe(Effect.flatMap(write))),
          );
          return;
        }
        const replies = yield* integration(() => readMcpMessages(response));
        if (!response.ok && replies.length === 0) return yield* new IntegrationFailure(new Error(`MCP HTTP ${response.status}`));
        if (method === "initialize") {
          const reply = replies.find((candidate) => isObject(candidate) && candidate.id === message.id);
          if (isObject(reply) && isObject(reply.result) && typeof reply.result.protocolVersion === "string") {
            version = reply.result.protocolVersion;
            sessionId = response.headers.get("Mcp-Session-Id");
          }
        }
        for (const reply of replies) yield* write(reply);
      }).pipe(Effect.catchCause(() => "id" in message
        ? write({ jsonrpc: "2.0", id: message.id, error: { code: -32603, message: "MCP upstream request failed." } })
        : Effect.void));
      const id = message.id;
      if (method === "subscriptions/listen" && (typeof id === "string" || typeof id === "number") &&
          subscriptions.size < 16 && !subscriptions.has(id)) {
        const fiber = yield* forward.pipe(
          Effect.ensuring(Effect.sync(() => { subscriptions.delete(id); })),
          Effect.forkScoped,
        );
        subscriptions.set(id, fiber);
      } else if (method === "subscriptions/listen") {
        yield* write({ jsonrpc: "2.0", id: id ?? null, error: { code: -32602, message: "Cannot open this subscription." } });
      } else {
        yield* forward;
      }
    })),
  );
});

export function runMcpCommand(
  args: readonly string[],
  streams?: NodeStdioStreams,
): Promise<void> {
  return present(Effect.gen(function* (): Effect.fn.Return<void, IntegrationFailure> {
    const positional: string[] = [];
    let url = "http://localhost:3000/zelavis";
    let token: string | undefined;
    let sessionFile: string | undefined;
    let projectId: string | undefined;
    let tenantId: string | undefined;
    let appOrigin = false;
    let dataJson: string | undefined;
    let apiPrefix = "/api";
    let apiVersion = "v1";
    let jsonOutput = false;
    let help = false;

    for (let i = 0; i < args.length; i += 1) {
      const arg = args[i]!;
      if (arg === "--help" || arg === "-h") {
        help = true;
        continue;
      }
      if (arg === "--app") {
        appOrigin = true;
        continue;
      }
      if (arg === "--json") {
        jsonOutput = true;
        continue;
      }
      if (!arg.startsWith("-")) {
        positional.push(arg);
        continue;
      }
      const sep = arg.indexOf("=");
      const flag = sep === -1 ? arg : arg.slice(0, sep);
      if (!["--url", "--token", "--session-file", "--data", "--api-prefix", "--api-version", "--project", "--tenant"].includes(flag)) {
        throw new Error(`Unknown mcp option "${arg}". ${mcpUsage}`);
      }
      const value = sep === -1 ? args[++i] : arg.slice(sep + 1);
      if (value === undefined || value === "") {
        throw new Error(`${flag} requires a value.`);
      }
      if (flag === "--project") projectId = value;
      else if (flag === "--tenant") tenantId = value;
      else if (flag === "--url") url = value;
      else if (flag === "--token") token = value;
      else if (flag === "--session-file") sessionFile = value;
      else if (flag === "--data") dataJson = value;
      else if (flag === "--api-prefix") apiPrefix = value;
      else if (flag === "--api-version") apiVersion = value;
    }

    if (help) {
      console.log(mcpUsage);
      return;
    }
    if (token && sessionFile) {
      throw new Error("Use either --session-file or --token.");
    }

    if (projectId && appOrigin) throw new Error("Use either --project or --app.");
    if (tenantId && !projectId && !appOrigin) throw new Error("--tenant requires --project or --app.");

    const action = positional[0] ?? "stdio";
    if (!["stdio", "tools", "call", "ping"].includes(action)) {
      throw new Error(`Unknown mcp command "${action}". ${mcpUsage}`);
    }

    const base = new URL(url);
    const rootPath = base.pathname === "/" ? "" : trimTrailing(base.pathname, "/");
    const baseClientOptions = {
      baseUrl: base.origin,
      rootPath: rootPath || "/zelavis",
      apiPrefix,
      apiVersion,
      headers: token ? { authorization: `Bearer ${token}` } : undefined,
    };

    const runWithClient = (client: ZelavisClient): Promise<void> =>
      present(Effect.gen(function* () {
        const mcp = projectId || appOrigin ? client.app(projectId, { tenantId }).mcp : client.mcp;
        if (action === "ping") {
          const result = yield* integrationValue(mcp.rpc("server/discover"));
          console.log(JSON.stringify({ ok: true, result: result ?? {} }, null, 2));
          return;
        }

        if (action === "tools") {
          const tools = yield* integrationValue(mcp.listTools());
          if (jsonOutput) {
            console.log(JSON.stringify({ tools }, null, 2));
          } else {
            for (const tool of tools) {
              console.log(`${tool.name}${tool.title ? ` — ${tool.title}` : ""}`);
            }
          }
          return;
        }

        if (action === "call") {
          const toolName = positional[1];
          if (!toolName) {
            throw new Error(`mcp call requires a tool name. ${mcpUsage}`);
          }
          const parsedArgs = dataJson !== undefined
            ? yield* Effect.try({
                try: (): Record<string, unknown> => {
                  const decoded: unknown = JSON.parse(dataJson);
                  if (!decoded || typeof decoded !== "object" || Array.isArray(decoded)) {
                    throw new Error("--data requires a JSON object.");
                  }
                  return decoded as Record<string, unknown>;
                },
                catch: (error) =>
                  new IntegrationFailure(
                    error instanceof SyntaxError ? new Error("--data requires valid JSON.") : error,
                  ),
              })
            : {};
          const result = yield* integrationValue(mcp.callTool(toolName, parsedArgs));
          console.log(JSON.stringify(result, null, 2));
          if (result.isError) {
            process.exitCode = 1;
          }
          return;
        }

        yield* relayMcpStdio(mcp, streams).pipe(Effect.scoped);
      }));

    yield* integrationValue(
      sessionFile === undefined
        ? runWithClient(createZelavisClient(baseClientOptions))
        : withAuthSessionFile(sessionFile, (storage) =>
            runWithClient(createZelavisClient({ ...baseClientOptions, authSession: { storage } })),
          ),
    );
  }));
}
