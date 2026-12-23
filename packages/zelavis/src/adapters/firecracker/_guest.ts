/** Entry point inside the immutable Firecracker guest image. */
import { createServer, type IncomingMessage } from "node:http";
import { fstatSync, readFileSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Effect, Semaphore } from "effect";
import { evaluate, integration, IntegrationFailure, present } from "../../core/runtime/effect-boundary.js";
import { arrayOf, isNonNegativeInteger, isString, objectFields, optional, parseJson } from "../../core/json-validation.js";
import { createNodeProcessProjectRuntime } from "../projects/_node-project-runtime.js";
import { projectDescriptorRecord } from "../projects/_project-record-validation.js";
import { resolveBundledServiceDirectory } from "../services/local-services.js";
import { createNodeRuntimeIngress } from "../runtime/_node-runtime-ingress.js";
import { ZELAVIS_VERSION } from "../../version.js";
import type { ZelavisProjectGatewayAuthorityInput, ZelavisProjectRecord } from "../../project.js";
import { capturePortableProject, isMigrationAttempt, MAX_MIGRATION_BODY_BYTES, restorePortableProject } from "./_project-snapshot.js";

const hardened = process.argv.includes("--hardened");
const DATA = hardened ? (process.env.STATE_DIRECTORY ?? "") : "/var/lib/zelavis/guest";
if (hardened) {
  const listenerPid = process.env.LISTEN_PID ?? "";
  // Some systemd releases supply the host PID even when the sandbox sees PID 1.
  const ownsListeners = listenerPid === String(process.pid) || (process.pid === 1 && /^[1-9][0-9]{0,9}$/.test(listenerPid));
  if (!/^\/var\/lib\/zelavis-hardened-[a-f0-9]{24}$/.test(DATA) || !ownsListeners ||
      process.env.LISTEN_FDS !== "2" || !fstatSync(3).isSocket() || !fstatSync(4).isSocket()) {
    throw new Error("Hardened Project requires its dedicated state directory and two systemd sockets.");
  }
}
const isolationMode = hardened ? "hardened-os" : "microvm";
const IDENTITY = join(DATA, "project-id");
const MAX_BYTES = 64 * 1024;
const gatewayClaims = objectFields<ZelavisProjectGatewayAuthorityInput>({
  projectId: isString, scopeId: isString, generation: isNonNegativeInteger, runtimeNodeId: isString,
  subject: isString, subjectType: isString, tenantId: isString, permissions: arrayOf(isString),
  accountAccessDigest: optional(isString), clientAddress: optional(isString),
});
const app = resolveBundledServiceDirectory("@zelavis/app");
if (!app) throw new Error("Firecracker guest image is missing its bundled Zelavis App.");
const { version: appVersion } = parseJson(readFileSync(join(app, "package.json"), "utf8"), objectFields<{ version: string }>({ version: isString }));
const runtime = createNodeProcessProjectRuntime({ directory: join(DATA, "projects"), recipePackageDirectory: () => app });
let current: ZelavisProjectRecord | undefined;
let target = "http://127.0.0.1:1";
const ingress = createNodeRuntimeIngress({ target: () => target });
const lifecycle = Semaphore.makeUnsafe(1);

function readBody(request: IncomingMessage, limit = MAX_BYTES) {
  return Effect.callback<string, IntegrationFailure>((resume) => {
    let bytes = 0;
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => {
      bytes += chunk.length;
      if (bytes > limit) {
        resume(Effect.fail(new IntegrationFailure(new Error("Guest management request exceeded its body limit."))));
        request.destroy();
        return;
      }
      chunks.push(chunk);
    });
    request.once("error", (error) => resume(Effect.fail(new IntegrationFailure(error))));
    request.once("end", () => resume(Effect.succeed(Buffer.concat(chunks).toString("utf8"))));
    return Effect.sync(() => request.destroy());
  });
}

const configure = Effect.fn("FirecrackerGuest.configure")(function* (body: string) {
  const descriptor = yield* evaluate(() => {
    const value = parseJson(body, projectDescriptorRecord);
    if (value.id.length > 256 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value.id) || value.recipe.name !== "@zelavis/app" ||
        value.recipe.version !== appVersion || value.runtimeKind !== "native" || value.isolationMode !== isolationMode ||
        value.recipe.managed || value.recipe.install || value.engineVersion !== ZELAVIS_VERSION) {
      throw new Error("Firecracker guest received an incompatible Project assignment.");
    }
    return value;
  });
  // The disk has a single identity for its lifetime. A restart can prepare
  // the same App again, including after an interrupted first preparation.
  const identity = yield* integration(() => readFile(IDENTITY, "utf8")).pipe(Effect.catch((failure) => {
    const cause = failure.cause as NodeJS.ErrnoException;
    return cause?.code === "ENOENT" ? Effect.succeed(undefined) : Effect.fail(failure);
  }));
  if (identity === undefined) yield* integration(() => writeFile(IDENTITY, descriptor.id, { flag: "wx", mode: 0o600, flush: true }));
  else if (identity !== descriptor.id) return yield* new IntegrationFailure(new Error("Firecracker disk belongs to a different Project."));
  const now = new Date().toISOString();
  const project: ZelavisProjectRecord = {
    ...descriptor, engineVersion: hardened ? ZELAVIS_VERSION : undefined,
    capabilities: runtime.capabilities(descriptor), desiredState: "running",
    runtime: { driver: runtime.name, status: "provisioning" }, createdAt: now, updatedAt: now,
  };
  yield* integration(() => runtime.prepare(project, project.recipe));
  const result = yield* integration(() => runtime.start(project));
  if (result.status !== "running" || !result.url) return yield* new IntegrationFailure(new Error("Project engine did not start in the guest."));
  current = project;
  target = result.url;
  return { running: true };
}, lifecycle.withPermit);

function route(request: IncomingMessage) {
  return Effect.gen(function* () {
    if (request.method === "GET" && request.url === "/health") {
      const state = current && (yield* integration(() => runtime.status(current!.id)));
      return { status: 200, body: { version: ZELAVIS_VERSION, appVersion, ...(hardened ? {} : { migrationVersion: 1 }),
        projectId: current?.id, running: state?.status === "running" } };
    }
    if (hardened && request.method === "POST" && request.url === "/shutdown") {
      // PID namespace teardown can kill children immediately. Drain them before
      // the Agent stops the socket and the sandbox's namespace leader.
      yield* lifecycle.withPermit(Effect.gen(function* () {
        yield* ingress.close;
        yield* integration(() => runtime.close());
        current = undefined;
      }));
      return { status: 200, body: { stopped: true } };
    }
    if (request.method === "POST" && request.url === "/start") {
      const body = yield* readBody(request);
      return { status: 200, body: yield* configure(body) };
    }
    if (!hardened && request.method === "POST" && request.url === "/migration/import") {
      const body = yield* readBody(request, MAX_MIGRATION_BODY_BYTES);
      return yield* lifecycle.withPermit(Effect.gen(function* () {
        if (current) return { status: 409, body: {} };
        return { status: 200, body: yield* restorePortableProject(DATA, body) };
      }));
    }
    if (!hardened && request.method === "POST" && request.url === "/migration/verify") {
      const body = yield* readBody(request);
      return yield* lifecycle.withPermit(Effect.gen(function* () {
        if (current) return { status: 409, body: {} };
        const { projectId, attempt } = yield* evaluate(() => {
          const value = parseJson(body, objectFields<{ projectId: string; attempt: string }>({ projectId: isString, attempt: isString }));
          if (value.projectId.length > 256 || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value.projectId) || !isMigrationAttempt(value.attempt)) throw new Error("Invalid Firecracker migration identity.");
          return value;
        });
        const checked = yield* capturePortableProject(join(DATA, "projects", projectId, ".zelavis"), projectId, attempt);
        return { status: 200, body: { checksum: checked.checksum } };
      }));
    }
    const project = current;
    if (!project) return { status: 404, body: {} };
    if (request.method === "POST" && request.url === "/stop") {
      yield* lifecycle.withPermit(integration(() => runtime.stop(project.id)));
      current = undefined;
      target = "http://127.0.0.1:1";
      return { status: 200, body: {} };
    }
    if (request.method === "POST" && request.url === "/sign") {
      const input = yield* readBody(request);
      const claims = yield* evaluate(() => parseJson(input, gatewayClaims));
      if (claims?.projectId !== project.id) return { status: 400, body: {} };
      const token = yield* integration(() => runtime.signGatewayAuthority?.(project.id, claims));
      return { status: 200, body: { token } };
    }
    if (request.method === "GET" && request.url === "/logs") {
      const logs = yield* integration(() => runtime.logs(project.id));
      return { status: 200, body: logs.slice(-50) };
    }
    return { status: 404, body: {} };
  });
}

// socat in the guest image exposes these loopback ports over two separate
// AF_VSOCK ports. The public Project proxy can only reach the ingress port.
const control = createServer((request, response) => {
  const reply = (status: number, body: unknown) => {
    response.writeHead(status, { "content-type": "application/json", connection: "close" });
    if (hardened && status === 200 && request.url === "/shutdown") {
      response.once("finish", () => process.exit(0));
    }
    response.end(JSON.stringify(body));
  };
  void present(route(request)).then(({ status, body }) => reply(status, body), (error) => {
    console.error(error instanceof Error ? error.message : String(error));
    reply(500, {});
  });
});
control.requestTimeout = 60_000;
if (hardened) {
  control.listen({ fd: 3 });
  ingress.server.listen({ fd: 4 });
  const shutdown = () => {
    control.close();
    void present(ingress.close.pipe(Effect.andThen(integration(() => runtime.close())))).then(
      () => process.exit(0), () => process.exit(1),
    );
  };
  process.once("SIGTERM", shutdown);
  process.once("SIGINT", shutdown);
} else {
  control.listen(1024, "127.0.0.1");
  Effect.runFork(ingress.listen({ port: 1025, host: "127.0.0.1" }).pipe(Effect.catchCause((failure) => Effect.sync(() => {
    console.error(String(failure));
    process.exit(1);
  }))));
}
