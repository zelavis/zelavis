import { isUnknown, optional, objectFields, recordOf, parseJson } from "../core/json-validation.js";
import { readFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { Effect, Exit, Scope } from "effect";
import { serveAgentEngineControl } from "./agent/_agent-engine-control.js";
import { Zelavis, defineAdapter, type ZelavisPlatformResources } from "../index.js";
import { nodeAdapter, type NodeAdapterProjectOptions } from "./node.js";
import { provideHostPackagesTo } from "./services/_service-resolution.js";
import { resolveBundledServiceDirectory } from "./services/local-services.js";
import { resolveBundledFrontend } from "../cli/bundled-frontend.js";
import { effectOperations, evaluate, integration, present, type TaggedFailure } from "../core/runtime/effect-boundary.js";
import type { ZelavisProjectManager, ZelavisProjectRecord, ZelavisProjectRuntimeDriver } from "../project.js";
import { createZelavisEdgePreviews, type ZelavisEdgePreviews } from "../edge/previews.js";
import { requestNodeRuntimeControl, NODE_RUNTIME_PREVIEW_ID, NODE_RUNTIME_PREVIEW_KEY } from "./runtime/_node-runtime-control.js";
import type { NodeRuntimeEngine } from "./_node-runtime-worker.js";
import { ensureProductionEdge } from "../edge/production.js";
import { classifyProjectPublicAuthIngress, hasCanonicalSitePath } from "../platform/project-public-auth.js";
import { isolationDriver } from "../isolation/registry.js";
import { describeInstallation } from "../cli/installation.js";
import { ZELAVIS_VERSION } from "../version.js";
import { readNodeRuntimeJournal } from "./runtime/_node-runtime-journal.js";
import { createNodeRuntimeCatalog } from "./runtime/_node-runtime-catalog.js";
import { assertProjectStateCanReturn, returnProjectState } from "./runtime/_project-state-upgrade.js";
import { returnStoredPermissions } from "./runtime/_stored-permissions.js";
import { fileURLToPath } from "node:url";

export const prepare = Effect.fn("PlatformEngine.prepare")(function* (configuration: Readonly<Record<string, unknown>>): Effect.fn.Return<NodeRuntimeEngine, TaggedFailure> {
  const options = yield* evaluate(() => {
    if (typeof configuration.dataDirectory !== "string" || typeof configuration.host !== "string") throw new Error("Platform engine requires data and ingress configuration.");
    const controlDirectory = typeof configuration.controlDirectory === "string" ? resolve(configuration.controlDirectory) : resolve(configuration.dataDirectory);
    if (configuration.custody !== undefined) {
      const custody = configuration.custody as Record<string, unknown>;
      if (!custody || typeof custody.ownerSession !== "string" || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(custody.ownerSession) || typeof custody.endpoint !== "string" || custody.endpoint !== resolve(controlDirectory, "runtime-control.sock") || typeof custody.token !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(custody.token) || typeof custody.preserveOnShutdown !== "boolean") throw new Error("Platform engine requires qualified persistent host custody.");
    }
    return { dataDirectory: resolve(configuration.dataDirectory), controlDirectory, host: configuration.host,
      servicesDirectory: typeof configuration.servicesDirectory === "string" ? resolve(configuration.servicesDirectory) : undefined,
      custody: configuration.custody as { ownerSession: string; endpoint: string; token: string; preserveOnShutdown: boolean } | undefined,
      installation: configuration.installation as { prefix: string; instance: string; edge: boolean; configDirectory?: string } | undefined,
      enrollmentEndpoint: configuration.enrollmentEndpoint as { url: string; fingerprint: string } | undefined };
  });
  const frontend = yield* integration(() => resolveBundledFrontend({ bundledDirectory: name => {
    const directory = resolveBundledServiceDirectory(name);
    if (directory) provideHostPackagesTo(directory);
    return directory;
  } }));
  let remoteDispatch: NodeAdapterProjectOptions["remoteDispatch"];
  const dispatchFile = process.env.ZELAVIS_PROJECT_DISPATCH_CONFIG;
  if (dispatchFile) {
    const file = resolve(dispatchFile);
    const source = yield* integration(() => readFile(file, "utf8"));
    remoteDispatch = yield* evaluate(() => {
      const input = parseJson(source, objectFields<{ localNodeId?: unknown; nodes?: Record<string, { url?: unknown; agentId?: unknown; caFile?: unknown }> }>({localNodeId: optional(isUnknown), nodes: optional(recordOf(objectFields<{ url?: unknown; agentId?: unknown; caFile?: unknown }>({url: optional(isUnknown), agentId: optional(isUnknown), caFile: optional(isUnknown)})))}));
      if (typeof input.localNodeId !== "string" || !input.nodes || typeof input.nodes !== "object" || Array.isArray(input.nodes) ||
        Object.values(input.nodes).some(node => !node || typeof node.url !== "string" || typeof node.agentId !== "string" || typeof node.caFile !== "string"))
        throw new Error("Project dispatch config needs localNodeId and TLS-pinned Agent nodes.");
      return { localNodeId: input.localNodeId, nodes: Object.fromEntries(Object.entries(input.nodes).map(([nodeId, node]) => [nodeId,
        { url: node.url as string, agentId: node.agentId as string, caFile: resolve(dirname(file), node.caFile as string) }])) };
    });
  }
  const journalFile = resolve(options.controlDirectory, "runtime-handover.json");
  const storeFile = resolve(options.dataDirectory, "system", "zelavis.sqlite");
  /** False only while a host is still handing over to this release from another one, which may yet have to take over again. */
  const releaseCommitted = readNodeRuntimeJournal(journalFile).pipe(Effect.map(journal => {
    const transition = journal?.transition;
    return !transition || transition.phase === "ready" || transition.previous.version === ZELAVIS_VERSION;
  }));
  /** The release this engine is being replaced by, when that release was published before the direct Project role. */
  const releaseWithoutProjectRole = Effect.gen(function* () {
    const target = (yield* readNodeRuntimeJournal(journalFile))?.transition?.target;
    if (!target || target.version === ZELAVIS_VERSION) return undefined;
    const installation = describeInstallation(fileURLToPath(new URL("../cli.js", import.meta.url)));
    if (installation.kind !== "packaged" || !installation.root) return undefined;
    const catalog = createNodeRuntimeCatalog({ directory: resolve(installation.root, "releases"), rootOwned: false });
    return (yield* catalog.projectRole(target.version)) ? undefined : target.version;
  });
  return {
    open: Effect.fn("PlatformEngine.open")(function* (generation) {
      let resources: ZelavisPlatformResources | undefined;
      let previews: ZelavisEdgePreviews | undefined;
      let conversionHoldsPreviews = false;
      let incomingContinuity: ZelavisProjectRecord[] = [];
      let initialProbe = true;
      const previewFetch = new Map<string, (request: Request) => Promise<Response>>();
      // Abort and handover leave independently supervised Projects in the host's
      // custody. An explicit supervisor shutdown closes the whole fleet instead.
      let preserve = Boolean(options.custody);
      const custody = options.custody ? { ownerSession: options.custody.ownerSession, preserveOnClose: () => preserve } : undefined;
      const wrapped = new Map<ZelavisProjectRuntimeDriver, ZelavisProjectRuntimeDriver>();
      const wrap = (driver: ZelavisProjectRuntimeDriver) => {
        const existing = wrapped.get(driver);
        if (existing) return existing;
        const selected = { ...driver, ...(custody ? { custody } : {}),
          close: () => present(preserve ? (effectOperations(driver).detach?.() ?? evaluate(() => { throw new Error("Project driver cannot relinquish Agent custody."); })) : effectOperations(driver).close()),
        };
        wrapped.set(driver, selected); return selected;
      };
      const adapter = nodeAdapter({ dataDirectory: options.dataDirectory,
          // Also without a handover: a first start that fails leaves records the release before it can still read.
          releaseCommitted: () => initialProbe ? Promise.resolve(false) : present(releaseCommitted),
          ...(process.env.ZELAVIS_HOST_OPERATIONS_ENDPOINT ? { hostOperationsEndpoint: process.env.ZELAVIS_HOST_OPERATIONS_ENDPOINT } : {}),
          ...(options.installation ? { installation: options.installation, ...(!options.installation.edge ? { edge: false as const } : {}) } : {}),
          ...(process.env.ZELAVIS_EXTERNAL_PROJECT_DOMAIN_TARGET ? {
            externalProjectDomainTarget: process.env.ZELAVIS_EXTERNAL_PROJECT_DOMAIN_TARGET,
          } : {}),
          ...(options.servicesDirectory ? { services: { directory: options.servicesDirectory } } : {}),
          ...(options.enrollmentEndpoint ? { enrollmentEndpoint: options.enrollmentEndpoint } : {}),
          projects: { previewHost: options.custody ? false : options.host,
            ...(process.env.ZELAVIS_AGENT_ENDPOINT ? { agentEndpoint: process.env.ZELAVIS_AGENT_ENDPOINT } : {}),
            // A Platform that accepts machines dispatches to them: enrolled nodes arrive through the registry.
            ...(remoteDispatch ? { remoteDispatch } : options.enrollmentEndpoint ? { remoteDispatch: { localNodeId: "local", nodes: {} } } : {}),
          },
      });
      const ownedAdapter = defineAdapter({ name: adapter.name,
        close: () => present(integration(() => adapter.close?.())),
        resolve: input => present(Effect.gen(function* () {
          const resolved = yield* integration(() => adapter.resolve!(input));
          resources = resolved.resources;
          if (configuration.handover === true && options.custody && resources?.systemStore) incomingContinuity = (yield* integration(() => resources!.systemStore!.list("projects")))
            .map(record => record.value as unknown as ZelavisProjectRecord).filter(project => project.runtime?.status === "running");
          if (resources?.systemStore && options.custody) {
            const authority = options.custody;
            previews = createZelavisEdgePreviews({ store: resources.systemStore, host: {
              open: ({ projectId, port, fetch }) => present(Effect.gen(function* () {
                const result = yield* requestNodeRuntimeControl(authority.endpoint, { action: "preview-open", projectId, port }, authority.token);
                yield* evaluate(() => { if (!Number.isInteger(result.port) || Number(result.port) < 1024 || Number(result.port) > 65535) throw new Error("Persistent preview host returned an invalid port."); });
                previewFetch.set(projectId, fetch);
                return { port: Number(result.port), close: () => present(Effect.gen(function* () {
                  // Conversion observes stopped runtime snapshots while desired
                  // Projects are being restored. Keep the persistent public
                  // listener and queued sockets through that temporary state.
                  if (conversionHoldsPreviews) return;
                  previewFetch.delete(projectId);
                  yield* requestNodeRuntimeControl(authority.endpoint, { action: "preview-close", projectId }, authority.token);
                })) };
              })),
            } });
          }
          return { ...resolved, resources: { ...resources,
            ...(resources?.projectRuntime ? { projectRuntime: wrap(resources.projectRuntime) } : {}),
            ...(resources?.isolationHost ? { isolationHost: {
              ...resources.isolationHost,
              drivers: Object.fromEntries(Object.entries(resources.isolationHost.drivers)
                .map(([mode, driver]) => [mode, driver ? wrap(driver) : undefined])),
            } } : {}),
            ...(previews ? { edgePreviews: previews } : {}),
            // A registry change reaches traffic through a fresh engine of this release.
            ...(options.custody ? { engineReload: () => present(requestNodeRuntimeControl(options.custody!.endpoint, { action: "reload" }, options.custody!.token).pipe(
              Effect.flatMap(reply => evaluate(() => { if (reply.scheduled !== true) throw new Error("The persistent host did not schedule the reload."); })))) } : {}),
          } };
        })),
      });
      const zv = new Zelavis({ ...(frontend ? { frontend } : {}), adapter: ownedAdapter,
        onError: ({ error }) => ({ status: 400, body: { error: error instanceof Error ? error.message : "Unknown error" } }),
      });
      const runtime = yield* integration(() => zv.runtime()).pipe(Effect.onError(() => integration(() => zv.close()).pipe(Effect.ignore)));
      yield* Effect.gen(function* () {
        if (options.installation?.edge) {
          yield* evaluate(() => { if (!resources?.edge || !resources.edgeRoutes) throw new Error("Production ingress requires the installation's Edge manager and host operation Agent."); });
          // The installer-owned descriptor selects the persistent listener's
          // port independently of the replaceable engine worker.
          const descriptor = yield* integration(() => readFile(resolve(options.installation!.prefix, "runtime.json"), "utf8"));
          const port = yield* evaluate(() => {
            const value = JSON.parse(descriptor);
            if (value.prefix !== options.installation!.prefix || value.instance !== options.installation!.instance || value.dataDirectory !== options.dataDirectory || value.edge !== true) throw new Error("Production ingress disagrees with installer-selected runtime paths.");
            return Number(value.port);
          });
          yield* ensureProductionEdge({ manager: resources!.edge!, routes: resources!.edgeRoutes!, port });
        }
        if (previews) yield* effectOperations(previews, ["configure"]).restore();
      }).pipe(
        Effect.onError(() => integration(() => zv.close()).pipe(Effect.ignore)),
      );
      const qualify = Effect.gen(function* () {
        // Ordinary startup restores desired-running Projects asynchronously.
        // Only an engine transfer must prove continuity before readiness.
        if (initialProbe) {
          initialProbe = false;
          if (configuration.handover !== true) return;
        } else {
          // Asked again, this engine is about to be replaced. Refuse here, while it still serves, what cannot be handed back.
          const earlier = yield* releaseWithoutProjectRole;
          if (earlier) yield* assertProjectStateCanReturn(storeFile, earlier);
        }
        if (!options.custody || !resources?.systemStore) return;
        const records = yield* integration(() => resources!.systemStore!.list("projects"));
        const current = records.map(record => record.value as unknown as ZelavisProjectRecord).filter(project => project.runtime?.status === "running");
        const projects = new Map([...incomingContinuity, ...current].map(project => [project.id, project]));
        yield* Effect.forEach([...projects.values()], project => Effect.gen(function* () {
          const driver = resources!.isolationHost
            ? isolationDriver(resources!.isolationHost.drivers, project.isolationMode)
            : project.runtimeKind === "native" ? resources!.projectRuntime : undefined;
          if (!driver) return yield* evaluate(() => { throw new Error(`Project ${project.id} has no driver for its locked isolation mode ${project.isolationMode}.`); });
          yield* evaluate(() => {
            if (!driver.capabilities(project).survivesControlPlaneRestart) throw new Error(`Project ${project.id} has no qualified Agent custody for a Platform handover.`);
          });
          const state = yield* effectOperations(driver, ["capabilities", "supportsLiveUpdate"]).status(project.id);
          // A Project that is down (stopped, or failed to start) is not one this update could keep serving: the
          // outgoing engine could not serve it either, and rolling the whole Platform back would not bring it up.
          // It is reported, and ordinary restoration of desired-running Projects keeps trying. A Project that runs
          // elsewhere than its stable address, or is stuck mid-transition, is a broken takeover and still fails.
          if (state.status === "stopped" || state.status === "failed") {
            return yield* Effect.logWarning(`Project ${project.id} is ${state.status} after the engine handover and was left for restoration${state.error ? `: ${state.error}` : ""}.`);
          }
          yield* evaluate(() => { if (state.status !== "running" || state.url !== project.runtime.url) throw new Error(`Project ${project.id} was not adopted at its stable address: ${state.error ?? state.status}.`); });
        }), { concurrency: 4, discard: true });
        incomingContinuity = [];
      });
      const controlScope = yield* Scope.make();
      const agentAdmission = yield* serveAgentEngineControl({ directory: options.controlDirectory, generation,
        projects: runtime.endpointGroups["platform.control-plane"]?.context.projects as ZelavisProjectManager | undefined,
        holdPreviews: held => { conversionHoldsPreviews = held; },
      }).pipe(Scope.provide(controlScope), Effect.onError(() => Scope.close(controlScope, Exit.void)));
      const fetch = (request: Request, context?: Parameters<typeof runtime.fetch>[1]) => {
        const projectId = request.headers.get(NODE_RUNTIME_PREVIEW_ID);
        if (!projectId) return runtime.fetch(request, context);
        if (!options.custody || request.headers.get(NODE_RUNTIME_PREVIEW_KEY) !== options.custody.token) return Promise.resolve(new Response("Private preview authority required.", { status: 401 }));
        if (!hasCanonicalSitePath(request, context) && classifyProjectPublicAuthIngress(request.method, new URL(request.url).pathname)) {
          return Promise.resolve(new Response("Not found", { status: 404, headers: { "cache-control": "no-store" } }));
        }
        const headers = new Headers(request.headers); headers.delete(NODE_RUNTIME_PREVIEW_ID); headers.delete(NODE_RUNTIME_PREVIEW_KEY);
        return previewFetch.get(projectId)?.(new Request(request, { headers })) ?? Promise.resolve(new Response("Preview unavailable.", { status: 503 }));
      };
      return { runtime: { fetch: (request, context) => {
        // Conversion coordinates Project traffic and lifecycle changes, never
        // the management plane needed to diagnose or repair a failed recovery.
        const path = new URL(request.url).pathname;
        const projectRequest = /^\/zelavis\/api\/v1\/runtime\/projects(?:\/|$)/.test(path);
        const projectTraffic = /^\/zelavis\/api\/v1\/runtime\/projects\/[^/]+\/(?:proxy|data)(?:\/|$)/.test(path);
        if (!request.headers.has(NODE_RUNTIME_PREVIEW_ID) && !projectTraffic &&
          !(projectRequest && request.method !== "GET" && request.method !== "HEAD")) return fetch(request, context);
        return present(Effect.acquireUseRelease(agentAdmission.enter,
        () => integration(() => fetch(request, context)), release => Effect.sync(release)).pipe(
          Effect.catch(() => Effect.succeed(new Response("Agent conversion could not restore serving Projects.", { status: 503 }))),
        ));
      } }, qualify, close: reason => Effect.gen(function* () {
        preserve = Boolean(options.custody) && (reason !== "shutdown" || options.custody!.preserveOnShutdown);
        yield* Scope.close(controlScope, Exit.void);
        yield* integration(() => zv.close());
        const earlier = reason === "handover" ? yield* releaseWithoutProjectRole : undefined;
        if (earlier) yield* returnStoredPermissions(resolve(options.dataDirectory, "identity-database", "shards"));
        if (earlier) yield* returnProjectState({ storeFile, backupFile: `${storeFile}.before-project-return`, version: earlier });
      }) };
    }),
  };
});
