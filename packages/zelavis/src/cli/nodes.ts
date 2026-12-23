import { readFile, writeFile } from "node:fs/promises";
import { Data, Effect } from "effect";
import { integration, present } from "../core/runtime/effect-boundary.js";
import { createZelavisClient } from "../sdk/fetch.js";
import { ZELAVIS_VERSION } from "../version.js";

const usage =
  "zelavis nodes <list|platform|trust|audit|update-policy|set-update-policy|enroll-token|enroll|remove> [node-id] [--ttl-minutes N] [--replace] " +
  "[--mode manual|auto] [--channel patch|minor] [--drain true|false] [--max-concurrent N] [--window-start H] [--window-end H] " +
  "[--enrollment-token TOKEN --cert-file FILE --agent-url URL [--trust-out FILE]] " +
  "[--url URL] [--token API_TOKEN] [--json]";

interface NodesArgs {
  readonly action: string | undefined;
  readonly nodeId: string | undefined;
  readonly url: string;
  readonly apiToken: string | undefined;
  readonly json: boolean;
  readonly ttlMinutes: number | undefined;
  readonly replace: boolean;
  readonly mode: string | undefined;
  readonly channel: string | undefined;
  readonly drain: boolean | undefined;
  readonly maxConcurrent: number | undefined;
  readonly windowStart: number | undefined;
  readonly windowEnd: number | undefined;
  readonly enrollmentToken: string | undefined;
  readonly certFile: string | undefined;
  readonly agentUrl: string | undefined;
  readonly trustOut: string | undefined;
  readonly help: boolean;
}

const VALUE_FLAGS = [
  "--url",
  "--token",
  "--ttl-minutes",
  "--mode",
  "--channel",
  "--drain",
  "--max-concurrent",
  "--window-start",
  "--window-end",
  "--enrollment-token",
  "--cert-file",
  "--agent-url",
  "--trust-out",
];

/** Plain synchronous parsing; every failure is a thrown Error the dispatcher reports. */
function parseNodesArgs(args: readonly string[]): NodesArgs {
  const positional: string[] = [];
  const values = new Map<string, string>();
  let json = false;
  let replace = false;
  let help = false;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    if (arg === "--json") { json = true; continue; }
    if (arg === "--replace") { replace = true; continue; }
    if (arg === "--help" || arg === "-h") { help = true; continue; }
    if (!arg.startsWith("-")) { positional.push(arg); continue; }
    const separator = arg.indexOf("=");
    const flag = separator === -1 ? arg : arg.slice(0, separator);
    if (!VALUE_FLAGS.includes(flag)) throw new Error(`Unknown nodes option "${arg}".`);
    const value = separator === -1 ? args[++index] : arg.slice(separator + 1);
    if (!value) throw new Error(`${flag} requires a value.`);
    values.set(flag, value);
  }
  const [action, nodeId, ...rest] = positional;
  if (rest.length > 0) throw new Error(`Unexpected argument "${rest[0]}". ${usage}`);
  const ttl = values.get("--ttl-minutes");
  if (ttl !== undefined && !/^[1-9][0-9]*$/.test(ttl)) throw new Error("--ttl-minutes must be a whole number.");
  const drainRaw = values.get("--drain");
  if (drainRaw !== undefined && drainRaw !== "true" && drainRaw !== "false") {
    throw new Error("--drain must be true or false.");
  }
  const maxConcurrentRaw = values.get("--max-concurrent");
  if (maxConcurrentRaw !== undefined && !/^[1-9][0-9]*$/.test(maxConcurrentRaw)) {
    throw new Error("--max-concurrent must be a whole number.");
  }
  const windowStartRaw = values.get("--window-start");
  if (windowStartRaw !== undefined && !/^[0-9]{1,2}$/.test(windowStartRaw)) {
    throw new Error("--window-start must be an integer hour 0-23.");
  }
  const windowEndRaw = values.get("--window-end");
  if (windowEndRaw !== undefined && !/^[0-9]{1,2}$/.test(windowEndRaw)) {
    throw new Error("--window-end must be an integer hour 0-23.");
  }
  return {
    action, nodeId, json, replace, help,
    url: values.get("--url") ?? "http://localhost:3000/zelavis",
    apiToken: values.get("--token"),
    ttlMinutes: ttl === undefined ? undefined : Number(ttl),
    mode: values.get("--mode"),
    channel: values.get("--channel"),
    drain: drainRaw === undefined ? undefined : drainRaw === "true",
    maxConcurrent: maxConcurrentRaw === undefined ? undefined : Number(maxConcurrentRaw),
    windowStart: windowStartRaw === undefined ? undefined : Number(windowStartRaw),
    windowEnd: windowEndRaw === undefined ? undefined : Number(windowEndRaw),
    enrollmentToken: values.get("--enrollment-token"),
    certFile: values.get("--cert-file"),
    agentUrl: values.get("--agent-url"),
    trustOut: values.get("--trust-out"),
  };
}

/** Bad usage: reported with its message and a non-zero exit, never a stack trace. */
class NodesUsageError extends Data.TaggedError("NodesUsageError")<{ readonly message: string }> {}

const need = (value: string | undefined, label: string) =>
  value ? Effect.succeed(value) : Effect.fail(new NodesUsageError({ message: `${label} is required. ${usage}` }));

/**
 * `zelavis nodes` — machines that join this Platform, through the JS SDK client
 * (`client.nodes`), the same contract as `/runtime/nodes`.
 *
 * `enroll-token` issues a single-use credential and shows it once. `enroll` is
 * what the joining machine runs: it presents the credential and its own
 * certificate, and can write the Platform's trust keys to a file for its Agent.
 */
export function runNodesCommand(args: readonly string[]): Promise<void> {
  return present(Effect.gen(function* () {
    const parsed = yield* Effect.try({
      try: () => parseNodesArgs(args),
      catch: (error) => new NodesUsageError({ message: error instanceof Error ? error.message : String(error) }),
    });
    if (parsed.help || !parsed.action) {
      console.log(usage);
      return;
    }
    const base = new URL(parsed.url);
    const client = createZelavisClient({
      baseUrl: base.origin,
      rootPath: base.pathname,
      headers: parsed.apiToken ? { authorization: `Bearer ${parsed.apiToken}` } : undefined,
    });
    const print = (value: unknown, text: () => string) =>
      console.log(parsed.json ? JSON.stringify(value, null, 2) : text());

    switch (parsed.action) {
      case "list": {
        const result = yield* integration(() => client.nodes.list());
        print(result, () => [
          ...result.nodes.map((node) => `${node.nodeId}  ${node.state}  ${node.url}  ${node.version ?? "unknown version"}${node.compatibility === "behind" ? " (behind the Platform)" : ""}  enrolled ${new Date(node.enrolledAt).toISOString()}`),
          ...result.enrollments.filter((e) => e.state === "unused").map((e) => `${e.nodeId}  pending  expires ${new Date(e.expiresAt).toISOString()}`),
        ].join("\n") || "No nodes.");
        return;
      }
      case "platform": {
        const endpoint = yield* integration(() => client.nodes.platform());
        print({ endpoint }, () => endpoint
          ? `${endpoint.url}\nsha256:${endpoint.fingerprint}`
          : "This installation serves no enrollment endpoint.");
        return;
      }
      case "trust": {
        const trust = yield* integration(() => client.nodes.trust());
        print({ trust }, () => trust.keys.map((key) => `${key.keyId}\t${key.notBefore} – ${key.notAfter}`).join("\n") || "No keys.");
        return;
      }
      case "audit": {
        const entries = yield* integration(() => client.nodes.audit());
        print({ entries }, () => entries.map((entry) => `${new Date(entry.at).toISOString()}  ${entry.outcome}${entry.reason ? ` (${entry.reason})` : ""}${entry.nodeId ? `  ${entry.nodeId}` : ""}${entry.version ? `  ${entry.version}` : ""}`).join("\n") || "No enrollment attempts recorded.");
        return;
      }
      case "update-policy": {
        const policy = yield* integration(() => client.nodes.updatePolicy());
        print({ policy }, () =>
          `mode=${policy.mode}  channel=${policy.channel}  drain=${policy.drainBeforeUpdate}  maxConcurrent=${policy.maxConcurrent}${policy.window ? `  window=${policy.window.startHourUtc}:00-${policy.window.endHourUtc}:00 UTC` : ""}`);
        return;
      }
      case "set-update-policy": {
        let mode: "manual" | "auto" | undefined;
        if (parsed.mode !== undefined) {
          if (parsed.mode !== "manual" && parsed.mode !== "auto") {
            return yield* new NodesUsageError({ message: '--mode must be "manual" or "auto".' });
          }
          mode = parsed.mode;
        }
        let channel: "patch" | "minor" | undefined;
        if (parsed.channel !== undefined) {
          if (parsed.channel !== "patch" && parsed.channel !== "minor") {
            return yield* new NodesUsageError({ message: '--channel must be "patch" or "minor".' });
          }
          channel = parsed.channel;
        }
        if ((parsed.windowStart !== undefined) !== (parsed.windowEnd !== undefined)) {
          return yield* new NodesUsageError({ message: "Provide both --window-start and --window-end together." });
        }
        const policy = yield* integration(() => client.nodes.setUpdatePolicy({
          ...(mode ? { mode } : {}),
          ...(channel ? { channel } : {}),
          ...(parsed.drain === undefined ? {} : { drainBeforeUpdate: parsed.drain }),
          ...(parsed.maxConcurrent === undefined ? {} : { maxConcurrent: parsed.maxConcurrent }),
          ...(parsed.windowStart !== undefined && parsed.windowEnd !== undefined
            ? { window: { startHourUtc: parsed.windowStart, endHourUtc: parsed.windowEnd } }
            : {}),
        }));
        print({ policy }, () =>
          `Updated worker policy: mode=${policy.mode} channel=${policy.channel} drain=${policy.drainBeforeUpdate} maxConcurrent=${policy.maxConcurrent}`);
        return;
      }
      case "enroll-token": {
        const nodeId = yield* need(parsed.nodeId, "A node id");
        const issued = yield* integration(() => client.nodes.createEnrollment({
          nodeId,
          ...(parsed.ttlMinutes === undefined ? {} : { ttlMinutes: parsed.ttlMinutes }),
          ...(parsed.replace ? { replace: true } : {}),
        }));
        print(issued, () =>
          `Enrollment token for ${issued.nodeId} (expires ${new Date(issued.expiresAt).toISOString()}). It is shown once:\n${issued.token}`);
        return;
      }
      case "enroll": {
        const nodeId = yield* need(parsed.nodeId, "A node id");
        const token = yield* need(parsed.enrollmentToken, "--enrollment-token");
        const certFile = yield* need(parsed.certFile, "--cert-file");
        const agentUrl = yield* need(parsed.agentUrl, "--agent-url");
        const certPem = yield* integration(() => readFile(certFile, "utf8"));
        const result = yield* integration(() => client.nodes.enroll({ nodeId, token, certPem, url: agentUrl, version: ZELAVIS_VERSION }));
        if (parsed.trustOut) {
          yield* integration(() => writeFile(parsed.trustOut!, `${JSON.stringify(result.trust, null, 2)}\n`, { mode: 0o644 }));
        }
        print(result, () => `Enrolled ${result.nodeId} as ${result.agentId}.${parsed.trustOut ? ` Trust keys written to ${parsed.trustOut}.` : ""}`);
        return;
      }
      case "remove": {
        const nodeId = yield* need(parsed.nodeId, "A node id");
        const result = yield* integration(() => client.nodes.remove(nodeId));
        print(result, () => `Revoked ${nodeId}.`);
        return;
      }
      default:
        return yield* new NodesUsageError({ message: `Unknown nodes command "${parsed.action}". ${usage}` });
    }
  }));
}
