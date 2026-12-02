// @effect-diagnostics unstableApiUsage:off
// Effect 4.0.0's `effect/ai/McpServer`, `McpProtocol`, `McpSchema`, and `effect/http/HttpRouter`
// are tagged `@stability unstable`: they can evolve in minor releases. Isolating
// their usage in this single bridge module (matching `db/key-value-effect.ts`
// and `db/workflow-engine.ts`) keeps the rest of Zelavis free of unstable API
// references while giving Zelavis native Effect MCP protocol support across
// Streamable HTTP/SSE and Stdio with zero third-party SDK dependencies.
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import { constVoid } from "effect/Function";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as References from "effect/References";
import * as Schema from "effect/Schema";
import * as Stdio from "effect/Stdio";
import * as Stream from "effect/Stream";
import * as McpProtocol from "effect/ai/McpProtocol";
import * as McpSchema from "effect/ai/McpSchema";
import * as McpServer from "effect/ai/McpServer";
import { integration, present, unwrapFailure, IntegrationFailure } from "../runtime/effect-boundary.js";
import type { ZelavisServerExecutionContext } from "../runtime/contracts.js";
import {
  buildMcpToolRequest,
  ZelavisMcpInvalidParamsError,
  type ZelavisMcpToolDefinition,
} from "./tools.js";

/**
 * Supported MCP protocol revisions, ordered newest stateful first so standard
 * clients negotiate `2025-11-25` / `2025-06-18` / `2025-03-26` / `2024-11-05`
 * while stateless `2026-07-28` clients remain supported on the same endpoint.
 */
export const ZELAVIS_MCP_PROTOCOLS = [
  McpProtocol.v2025_11_25,
  McpProtocol.v2025_06_18,
  McpProtocol.v2025_03_26,
  McpProtocol.v2024_11_05,
  McpProtocol.v2026_07_28,
] as const;

const INTERNAL_CALL_ID_HEADER = "x-zelavis-mcp-internal-call-id";
const MAX_TOOL_RESPONSE_TEXT_CHARS = 512 * 1024;

interface McpCallContextValue {
  readonly baseOrigin: string;
  readonly callerHeaders?: Headers;
  readonly executionContext?: ZelavisServerExecutionContext;
}

class CurrentMcpCallContext extends Context.Service<CurrentMcpCallContext, McpCallContextValue>()(
  "zelavis/mcp/CurrentMcpCallContext",
) {}

export interface ZelavisMcpDispatcher {
  (request: Request, executionContext?: ZelavisServerExecutionContext): Promise<Response>;
}

export interface ZelavisMcpServerOptions {
  readonly name?: string;
  readonly version?: string;
  readonly instructions?: string;
  readonly description?: string;
  readonly defaultBaseOrigin?: string;
  readonly defaultHeaders?: HeadersInit | (() => HeadersInit | Promise<HeadersInit>);
  /** Returns the current tool definitions (supports dynamic plugins added at runtime). */
  readonly getTools: () => readonly ZelavisMcpToolDefinition[] | Promise<readonly ZelavisMcpToolDefinition[]>;
  /** Optional OpenAPI JSON provider exposed as the `zelavis://openapi.json` MCP Resource. */
  readonly getOpenApiDocument?: (baseOrigin: string) => unknown | Promise<unknown>;
  /** Executes the HTTP `Request` built for a tool invocation (in-process or remote). */
  readonly dispatch: ZelavisMcpDispatcher;
}

function isPlainJsonObject(value: unknown): value is Schema.JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function truncateText(text: string): string {
  if (text.length <= MAX_TOOL_RESPONSE_TEXT_CHARS) return text;
  return `${text.slice(0, MAX_TOOL_RESPONSE_TEXT_CHARS)}\n… [truncated ${text.length - MAX_TOOL_RESPONSE_TEXT_CHARS} characters]`;
}

function formatResponseForMcp(status: number, contentType: string, rawText: string, byteLength: number): {
  isError: boolean;
  text: string;
  structuredContent?: Schema.JsonObject;
} {
  const isError = status >= 400;
  const isJson = contentType.includes("application/json") || contentType.includes("+json");
  if (isJson && rawText.trim().length > 0) {
    try {
      const parsed: unknown = JSON.parse(rawText);
      const formatted = truncateText(JSON.stringify(parsed, null, 2));
      if (isError) {
        const errorEnvelope = isPlainJsonObject(parsed)
          ? { status, ...parsed }
          : { status, error: parsed };
        return {
          isError: true,
          text: truncateText(JSON.stringify(errorEnvelope, null, 2)),
        };
      }
      return {
        isError: false,
        text: formatted,
        ...(isPlainJsonObject(parsed) ? { structuredContent: parsed } : {}),
      };
    } catch {
      return {
        isError,
        text: truncateText(
          isError
            ? JSON.stringify({ status, error: rawText.trim() }, null, 2)
            : rawText,
        ),
      };
    }
  }

  const isTextual =
    contentType === "" ||
    contentType.startsWith("text/") ||
    contentType.includes("xml") ||
    contentType.includes("javascript");

  if (!isTextual && byteLength > 0) {
    const summary: Schema.JsonObject = {
      status,
      contentType: contentType || "application/octet-stream",
      bytes: byteLength,
    };
    return {
      isError,
      text: JSON.stringify(summary, null, 2),
      ...(isError ? {} : { structuredContent: summary }),
    };
  }

  if (isError) {
    return {
      isError: true,
      text: truncateText(
        rawText.trim().length > 0
          ? JSON.stringify({ status, error: rawText.trim() }, null, 2)
          : JSON.stringify({ status, error: `Request failed with status ${status}.` }, null, 2),
      ),
    };
  }

  if (rawText.length === 0) {
    const empty: Schema.JsonObject = { ok: true, status };
    return {
      isError: false,
      text: JSON.stringify(empty),
      structuredContent: empty,
    };
  }

  return {
    isError: false,
    text: truncateText(rawText),
  };
}

function readToolResponseBody(response: Response): Effect.Effect<Uint8Array, IntegrationFailure> {
  const body = response.body;
  if (!body) return Effect.succeed(new Uint8Array());
  return Effect.gen(function* () {
    const chunks: Uint8Array[] = [];
    let bytes = 0;
    yield* Stream.fromReadableStream({
      evaluate: () => body,
      onError: (cause) => new IntegrationFailure(cause),
    }).pipe(Stream.runForEach((chunk) => {
      bytes += chunk.byteLength;
      if (bytes > MAX_TOOL_RESPONSE_TEXT_CHARS) {
        return Effect.fail(new IntegrationFailure(new RangeError("Tool response exceeded 512 KiB.")));
      }
      chunks.push(chunk);
      return Effect.void;
    }));
    const result = new Uint8Array(bytes);
    let offset = 0;
    for (const chunk of chunks) {
      result.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return result;
  });
}

function buildToolRegistration(
  definition: ZelavisMcpToolDefinition,
  options: ZelavisMcpServerOptions,
  resolveCallContext: Effect.Effect<McpCallContextValue>,
): Parameters<McpServer.McpServer["Service"]["addTool"]>[0] {
  const mcpTool = new McpSchema.Tool({
    name: definition.name,
    ...(definition.title ? { title: definition.title } : {}),
    description: definition.description,
    inputSchema: definition.inputSchema as McpSchema.ToolJson,
    ...(definition.outputSchema ? { outputSchema: definition.outputSchema as McpSchema.ToolOutputJson } : {}),
    annotations: McpSchema.ToolAnnotations.make({
      ...(definition.annotations.title ? { title: definition.annotations.title } : {}),
      readOnlyHint: definition.annotations.readOnlyHint,
      destructiveHint: definition.annotations.destructiveHint,
      idempotentHint: definition.annotations.idempotentHint,
      openWorldHint: definition.annotations.openWorldHint,
    }),
    _meta: {
      "zelavis/routeId": definition.routeId,
      "zelavis/method": definition.method,
      "zelavis/path": definition.pathTemplate,
      ...(definition.tags ? { "zelavis/tags": [...definition.tags] } : {}),
    },
  });

  return {
    tool: mcpTool,
    annotations: Context.empty(),
    handle: (payload: unknown) =>
      Effect.gen(function* () {
        const callCtx = yield* resolveCallContext;
        let callerHeaders: Headers | undefined = callCtx.callerHeaders;
        const defaultHeaders = options.defaultHeaders;
        if (!callerHeaders && defaultHeaders) {
          const resolvedInit = typeof defaultHeaders === "function"
            ? yield* integration(() => Promise.resolve(defaultHeaders())).pipe(
                Effect.mapError((failure) => new McpSchema.InternalError({ message: unwrapFailure(failure) instanceof Error ? (unwrapFailure(failure) as Error).message : "Failed to resolve credentials." })),
              )
            : defaultHeaders;
          callerHeaders = new Headers(resolvedInit);
        }

        const request = yield* Effect.try({
          try: () =>
            buildMcpToolRequest(definition, payload, {
              baseOrigin: callCtx.baseOrigin,
              callerHeaders,
            }),
          catch: (error) =>
            error instanceof ZelavisMcpInvalidParamsError
              ? new McpSchema.InvalidParams({ message: error.message })
              : new McpSchema.InvalidParams({
                  message: error instanceof Error ? error.message : "Invalid tool arguments.",
                }),
        });

        const responseResult = yield* Effect.result(
          integration(() => options.dispatch(request, callCtx.executionContext)),
        );
        if (responseResult._tag === "Failure") {
          const err = unwrapFailure(responseResult.failure);
          const message = err instanceof Error ? err.message : String(err);
          return new McpSchema.CallToolResult({
            isError: true,
            content: [McpSchema.TextContent.make({ text: JSON.stringify({ error: message }, null, 2) })],
          });
        }

        const response = responseResult.success;
        const contentType = response.headers.get("content-type")?.toLowerCase() ?? "";
        const body = yield* Effect.result(readToolResponseBody(response));
        if (body._tag === "Failure") {
          return new McpSchema.CallToolResult({
            isError: true,
            content: [McpSchema.TextContent.make({ text: body.failure.message })],
          });
        }
        const rawBytes = body.success;
        const isTextualOrJson =
          contentType === "" ||
          contentType.includes("json") ||
          contentType.startsWith("text/") ||
          contentType.includes("xml") ||
          contentType.includes("javascript");
        const rawText = isTextualOrJson ? new TextDecoder().decode(rawBytes) : "";
        const formatted = formatResponseForMcp(
          response.status,
          contentType,
          rawText,
          rawBytes.byteLength,
        );

        return new McpSchema.CallToolResult({
          ...(formatted.isError ? { isError: true } : {}),
          ...(formatted.structuredContent !== undefined ? { structuredContent: formatted.structuredContent } : {}),
          content: [McpSchema.TextContent.make({ text: formatted.text })],
        });
      }),
  };
}

const registerZelavisCapabilities = (
  options: ZelavisMcpServerOptions,
  inFlightCalls?: ReadonlyMap<string, McpCallContextValue>,
) =>
  Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    const defaultOrigin = options.defaultBaseOrigin ?? "http://zelavis.local";

    const resolveCallContext: Effect.Effect<McpCallContextValue> = Effect.gen(function* () {
      const direct = yield* Effect.serviceOption(CurrentMcpCallContext);
      if (Option.isSome(direct)) {
        return direct.value;
      }
      const httpReq = yield* Effect.serviceOption(HttpServerRequest.HttpServerRequest);
      if (Option.isSome(httpReq)) {
        const callId = httpReq.value.headers[INTERNAL_CALL_ID_HEADER];
        if (typeof callId === "string" && inFlightCalls?.has(callId)) {
          return inFlightCalls.get(callId)!;
        }
        const headers = new Headers();
        for (const [k, v] of Object.entries(httpReq.value.headers)) {
          if (typeof v === "string" && k.toLowerCase() !== INTERNAL_CALL_ID_HEADER) {
            headers.set(k, v);
          }
        }
        return { baseOrigin: defaultOrigin, callerHeaders: headers };
      }
      return { baseOrigin: defaultOrigin };
    });

    const registeredSignatures = new Map<string, string>();

    const syncTools = Effect.gen(function* () {
      const tools = yield* integration(() => Promise.resolve(options.getTools())).pipe(
        Effect.orDie,
      );
      for (const definition of tools) {
        const signature = JSON.stringify(definition);
        if (registeredSignatures.get(definition.name) === signature) {
          continue;
        }
        registeredSignatures.set(definition.name, signature);
        yield* server.addTool(buildToolRegistration(definition, options, resolveCallContext));
      }
    });

    yield* syncTools;

    yield* McpServer.registerResource({
      uri: "zelavis://mcp/tools.json",
      name: "Zelavis MCP Tool Catalog",
      description: "Machine-readable catalog of all registered Zelavis operations exposed as MCP tools.",
      mimeType: "application/json",
      content: Effect.gen(function* () {
        const tools = yield* integration(() => Promise.resolve(options.getTools())).pipe(Effect.orDie);
        return JSON.stringify(
          {
            count: tools.length,
            tools: tools.map((t) => ({
              name: t.name,
              title: t.title,
              method: t.method,
              path: t.pathTemplate,
              tags: t.tags ?? [],
              readOnly: t.annotations.readOnlyHint,
              destructive: t.annotations.destructiveHint,
            })),
          },
          null,
          2,
        );
      }),
    });

    if (options.getOpenApiDocument) {
      yield* McpServer.registerResource({
        uri: "zelavis://openapi.json",
        name: "Zelavis OpenAPI 3.1 Specification",
        description: "Live OpenAPI 3.1 document describing all HTTP routes mounted on this Zelavis runtime.",
        mimeType: "application/json",
        content: Effect.gen(function* () {
          const ctx = yield* resolveCallContext;
          const doc = yield* integration(() => Promise.resolve(options.getOpenApiDocument!(ctx.baseOrigin))).pipe(
            Effect.orDie,
          );
          return JSON.stringify(doc, null, 2);
        }),
      });
    }

    return { syncTools };
  });

export interface ZelavisMcpHttpHandlerOptions extends ZelavisMcpServerOptions {
  /** Additional browser origins permitted to call the Streamable HTTP endpoint alongside same-origin. */
  readonly allowedOrigins?: readonly string[];
}

export interface ZelavisMcpHttpHandler {
  handle(request: Request, executionContext?: ZelavisServerExecutionContext): Promise<Response>;
  sync(): Promise<void>;
  close(): Promise<void>;
}

const silentLoggerLayer = Layer.succeed(
  References.CurrentLoggers,
  new Set([Logger.make(constVoid)]),
);

/**
 * Creates a runtime-neutral Streamable HTTP / SSE MCP handler backed by
 * Effect's `McpServer.layerHttp` and `HttpRouter.toWebHandler`.
 */
export function createZelavisMcpHttpHandler(
  options: ZelavisMcpHttpHandlerOptions,
): ZelavisMcpHttpHandler {
  const inFlightCalls = new Map<string, McpCallContextValue>();
  let syncEffect: Effect.Effect<void> = Effect.void;

  const serverLayer = McpServer.layerHttp({
    name: options.name ?? "zelavis",
    version: options.version ?? "2.0.0",
    instructions:
      options.instructions ??
      "Zelavis App Platform MCP Server. Discover available capabilities via tools/list and invoke them with tools/call.",
    description: options.description ?? "Auto-generated Zelavis MCP interface layer.",
    path: "/mcp",
    protocols: [...ZELAVIS_MCP_PROTOCOLS],
  });

  const registrationLayer = Layer.effectDiscard(
    Effect.gen(function* () {
      const { syncTools } = yield* registerZelavisCapabilities(options, inFlightCalls);
      syncEffect = syncTools;
    }),
  );

  const appLayer = registrationLayer.pipe(
    Layer.provideMerge(serverLayer),
    Layer.provideMerge(silentLoggerLayer),
  );

  const { handler: webHandler, dispose } = HttpRouter.toWebHandler(appLayer, {
    disableLogger: true,
  });

  let closed = false;
  let closePromise: Promise<void> | undefined;

  return {
    handle(request: Request, executionContext?: ZelavisServerExecutionContext): Promise<Response> {
      return present(Effect.gen(function* (): Effect.fn.Return<Response, IntegrationFailure> {
        if (closed) {
          return new Response(JSON.stringify({ error: "MCP server is closed." }), {
            status: 503,
            headers: { "content-type": "application/json" },
          });
        }

        const requestUrl = new URL(request.url);
        const originHeader = request.headers.get("origin");
        if (originHeader !== null) {
          const sameOrigin = originHeader === requestUrl.origin;
          const explicitlyAllowed = (options.allowedOrigins ?? []).includes(originHeader);
          if (!sameOrigin && !explicitlyAllowed) {
            return new Response(null, { status: 403 });
          }
        }

        // Refresh dynamic plugin/route registrations before handling the MCP request.
        yield* syncEffect;

        const callId = crypto.randomUUID();
        const callerHeaders = new Headers(request.headers);
        const callContext: McpCallContextValue = {
          baseOrigin: requestUrl.origin,
          callerHeaders,
          executionContext,
        };

        const internalHeaders = new Headers(request.headers);
        // Verified above; remove `origin` on the inner transport request so
        // dynamic local ports pass `layerHttp` while `callerHeaders` retains the
        // real Origin for downstream CSRF checks.
        internalHeaders.delete("origin");
        internalHeaders.set(INTERNAL_CALL_ID_HEADER, callId);

        const rawAccept = internalHeaders.get("accept")?.trim();
        if (!rawAccept || rawAccept === "*/*") {
          internalHeaders.set("accept", "application/json, text/event-stream");
        } else if (
          rawAccept === "application/json" &&
          !rawAccept.includes("text/event-stream")
        ) {
          internalHeaders.set("accept", "application/json, text/event-stream");
        }

        const canCarryBody = request.method !== "GET" && request.method !== "HEAD";
        const bodyBytes = canCarryBody
          ? yield* integration(() => request.arrayBuffer()).pipe(
              Effect.map((buf) => (buf.byteLength > 0 ? new Uint8Array(buf) : undefined)),
            )
          : undefined;

        const internalRequest = new Request(new URL("/mcp", requestUrl.origin).toString(), {
          method: request.method,
          headers: internalHeaders,
          ...(bodyBytes ? { body: bodyBytes } : {}),
          signal: request.signal,
        });

        inFlightCalls.set(callId, callContext);
        return yield* integration(() =>
          webHandler(
            internalRequest,
            Context.make(CurrentMcpCallContext, callContext) as unknown as Context.Context<never>,
          ),
        ).pipe(
          Effect.ensuring(Effect.sync(() => {
            inFlightCalls.delete(callId);
          })),
        );
      }));
    },
    sync(): Promise<void> {
      return present(syncEffect);
    },
    close(): Promise<void> {
      closed = true;
      closePromise ??= present(integration(() => dispose()));
      return closePromise;
    },
  };
}

export interface ZelavisMcpStdioOptions extends ZelavisMcpServerOptions {
  /** Custom Effect `Stdio` service (defaults to the caller-supplied layer/streams). */
  readonly stdio: Stdio.Stdio;
  /** Optional abort signal to stop the Stdio server cleanly. */
  readonly signal?: AbortSignal;
}

/**
 * Runs the Zelavis MCP Server over standard input/output (NDJSON JSON-RPC 2.0)
 * using Effect's `McpServer.layerStdio`. Terminates cleanly when `stdin` closes
 * or `signal` aborts.
 */
export function runZelavisMcpStdio(options: ZelavisMcpStdioOptions): Promise<void> {
  return present(Effect.gen(function* (): Effect.fn.Return<void, IntegrationFailure> {
    const done = yield* Deferred.make<void>();
    let gracefulStop = false;
    const trackedStdio = Stdio.make({
      args: options.stdio.args,
      stdinIsTerminal: options.stdio.stdinIsTerminal,
      stdoutIsTerminal: options.stdio.stdoutIsTerminal,
      stdout: (opts) => options.stdio.stdout(opts),
      stderr: (opts) => options.stdio.stderr(opts),
      stdin: options.stdio.stdin.pipe(
        Stream.ensuring(
          Effect.sleep(25).pipe(
            Effect.tap(() => Effect.sync(() => { gracefulStop = true; })),
            Effect.andThen(Deferred.succeed(done, undefined)),
          ),
        ),
      ),
    });

    const serverLayer = McpServer.layerStdio({
      name: options.name ?? "zelavis",
      version: options.version ?? "2.0.0",
      instructions:
        options.instructions ??
        "Zelavis App Platform MCP Server. Discover available capabilities via tools/list and invoke them with tools/call.",
      description: options.description ?? "Auto-generated Zelavis MCP interface layer.",
      protocols: [...ZELAVIS_MCP_PROTOCOLS],
    }).pipe(
      Layer.provide(Layer.succeed(Stdio.Stdio, trackedStdio)),
      Layer.provideMerge(silentLoggerLayer),
    );

    const registrationLayer = Layer.effectDiscard(
      registerZelavisCapabilities(options),
    );

    const fullLayer = registrationLayer.pipe(Layer.provideMerge(serverLayer));

    const ready = yield* Deferred.make<void>();
    const serverFiber = yield* Effect.gen(function* () {
      yield* Layer.build(fullLayer);
      yield* Deferred.succeed(ready, undefined);
      return yield* Effect.never;
    }).pipe(
      Effect.scoped,
      Effect.forkChild,
    );

    yield* Deferred.await(ready);
    if (!options.signal?.aborted) {
      yield* Deferred.await(done).pipe(
        Effect.raceFirst(
          Effect.callback<void>((resume) => {
            if (!options.signal) return;
            const onAbort = () => {
              gracefulStop = true;
              resume(Effect.void);
            };
            options.signal.addEventListener("abort", onAbort, { once: true });
            return Effect.sync(() => {
              options.signal?.removeEventListener("abort", onAbort);
            });
          }),
        ),
      );
    }
    yield* Fiber.interrupt(serverFiber);
    void gracefulStop;
  }));
}
