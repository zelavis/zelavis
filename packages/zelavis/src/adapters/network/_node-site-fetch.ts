import * as Effect from "effect/Effect";
import { IntegrationFailure, present } from "../../core/runtime/effect-boundary.js";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { Readable } from "node:stream";

/** The application's answer as a web response, with its headers as they were sent. */
export function nodeSiteResponse(incoming: IncomingMessage, method?: string): Response {
  const headers = new Headers();
  for (let i = 0; i < incoming.rawHeaders.length; i += 2) {
    headers.append(incoming.rawHeaders[i]!, incoming.rawHeaders[i + 1]!);
  }
  const status = incoming.statusCode ?? 502;
  const empty = method === "HEAD" || [204, 205, 304].includes(status);
  if (empty) incoming.resume();
  return new Response(empty ? null : Readable.toWeb(incoming) as ReadableStream<Uint8Array>, { status, headers });
}

/** Native ingress transport preserves the visitor Host when dialing a private target. */
export function fetchNodeSite(url: URL, init: RequestInit, tls?: { servername: string; rejectUnauthorized?: boolean; ca?: string; cert?: string; key?: string; checkServerIdentity?: typeof import("node:tls").checkServerIdentity }): Promise<Response> {
  return present(Effect.callback<Response, IntegrationFailure>((resume) => {
    const headers: Record<string, string> = {};
    new Headers(init.headers).forEach((value, name) => { headers[name] = value; });
    const request = (url.protocol === "https:" ? httpsRequest : httpRequest)(url, {
      // Fresh private connections avoid reusing an idle socket as the target closes it.
      agent: false,
      method: init.method, headers, signal: init.signal ?? undefined, ...tls,
    }, (incoming) => {
      resume(Effect.succeed(nodeSiteResponse(incoming, init.method)));
    });
    if (tls?.cert) {
      // The public response deadline also covers the application. Do not spend
      // it on TCP retries to a former coordinator that disappeared silently.
      const timer = setTimeout(() => request.destroy(new Error("HTTP pool peer unavailable.")), 3000);
      request.once("close", () => clearTimeout(timer));
      request.once("socket", socket => socket.once("secureConnect", () => clearTimeout(timer)));
    }
    request.once("error", (error) => resume(Effect.fail(new IntegrationFailure(error))));
    request.end(init.body);
  }));
}
