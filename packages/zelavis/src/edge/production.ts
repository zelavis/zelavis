import { Effect, Scope } from "effect";
import type { ZelavisCertificateController } from "./certificates.js";
import { evaluate, integration } from "../core/runtime/effect-boundary.js";
import { ZelavisEdgeConflictError, type ZelavisEdgeManager } from "./index.js";
import { toPublicationSummary, type ZelavisEdgeRouteStore } from "./routes.js";

/** Restage the live publication so certificate renewal cannot publish pending route changes. */
export const applyRenewedEdgeCertificates = Effect.fn("Edge.applyRenewedCertificates")(function* (options: {
  readonly routes?: ZelavisEdgeRouteStore;
  readonly manager?: ZelavisEdgeManager;
  readonly renewed: readonly string[];
}) {
  const { manager, routes, renewed } = options;
  if (!manager || !routes || renewed.length === 0) return;
  const { activeAdapterId, activePublication } = yield* integration(() => manager.getPolicy());
  if (!activeAdapterId || activePublication?.id !== "zelavis-edge-routes") return;
  const active = yield* integration(() => routes.getPublication(Number(activePublication.revision)));
  if (!active?.certificateRefs.some(ref => renewed.includes(ref))) return;
  const current = yield* integration(() => routes.getCurrentPublication());
  if (current?.revision !== active.revision) {
    return yield* evaluate(() => {
      throw new ZelavisEdgeConflictError("A newer Edge publication is pending. Apply it to serve the renewed certificates.");
    });
  }
  yield* integration(() => manager.switchAdapter(activeAdapterId, toPublicationSummary(active)));
});

interface ProductionCertificates {
  readonly routes: ZelavisEdgeRouteStore;
  readonly manager: ZelavisEdgeManager;
  readonly certificates: ZelavisCertificateController;
}

/** Reapply on the first pass, too. The previous engine may have stopped
 * between committing new material and notifying the proxy. Reapplying is
 * independent of issuance, so recovery does not spend another ACME order. */
export function productionCertificateCheck(options: ProductionCertificates) {
  const { routes, manager, certificates } = options;
  let restage = true;
  return Effect.fn("Edge.checkProductionCertificates")(function* (signal: AbortSignal) {
    const policy = yield* integration(() => manager.getPolicy());
    const active = policy.activePublication;
    if (!policy.activeAdapterId || active?.id !== "zelavis-edge-routes") return;
    const publication = yield* integration(() => routes.getPublication(Number(active.revision)));
    if (!publication) return yield* Effect.logWarning("edge.renewal.publication-missing");
    const hosts = new Set(publication.routes.map(route => route.hostname));
    const certificateRefs = publication.hostnames.flatMap(row =>
      row.tlsMode === "managed" && row.certificateRef && hosts.has(row.host) ? [row.certificateRef] : []);
    if (certificateRefs.length === 0) return;
    const result = yield* integration(() => certificates.checkRenewals({ certificateRefs, signal }));
    if (signal.aborted) return;
    if (result.failed.length) yield* Effect.logWarning("edge.renewal.order-failed", { refs: result.failed.map(item => item.ref) });
    if (!restage && result.renewed.length === 0) return;
    restage = true;
    yield* applyRenewedEdgeCertificates({ manager, routes, renewed: certificateRefs });
    restage = false;
    if (result.renewed.length) yield* Effect.logInfo("edge.renewal.applied", { refs: result.renewed });
  });
}

/** One serial worker per serving Platform engine. Scope finalizers run in
 * reverse order: abort network work, then join the fiber before store close. */
export const startCertificateRenewal = Effect.fn("Edge.startCertificateRenewal")(function* (
  options: ProductionCertificates, scope: Scope.Scope,
) {
  const shutdown = new AbortController();
  const check = productionCertificateCheck(options);
  yield* Effect.forkIn(Effect.gen(function* () {
    // Let the host start accepting challenges after cold start or handover.
    yield* Effect.sleep("1 minute");
    while (!shutdown.signal.aborted) {
      yield* check(shutdown.signal).pipe(Effect.catch(() => Effect.logWarning("edge.renewal.check-failed")));
      yield* Effect.sleep("12 hours");
    }
  }), scope);
  yield* Scope.addFinalizer(scope, Effect.sync(() => shutdown.abort()));
});

/** Production ingress is Platform state, compiled by the ordinary Edge adapter. */
export const ensureProductionEdge = Effect.fn("Edge.ensureProductionIngress")(function* (options: {
  readonly routes: ZelavisEdgeRouteStore;
  readonly manager: ZelavisEdgeManager;
  readonly port: number;
}) {
  yield* evaluate(() => {
    if (!Number.isInteger(options.port) || options.port < 1 || options.port > 65535 || [80, 443].includes(options.port)) {
      throw new Error("The Platform management listener must use a port distinct from production ingress ports 80 and 443.");
    }
  });
  const target = `http://127.0.0.1:${options.port}`;
  const existing = yield* integration(() => options.routes.getRoute("platform:default"));
  const matches = existing?.hostname === "*" && existing.scope === "platform" && existing.pathPrefix === "/" &&
    existing.pathMatch === "prefix" && existing.priority === 1 && existing.targets.length === 1 &&
    existing.targets[0]?.url === target && existing.targets[0]?.weight === 100 &&
    JSON.stringify(existing.protocols) === JSON.stringify(["http", "websocket", "sse"]);
  if (!matches) {
    const timestamp = new Date().toISOString();
    yield* integration(() => options.routes.putRoute({ id: "platform:default", scope: "platform", hostname: "*",
      pathPrefix: "/", pathMatch: "prefix", priority: 1, protocols: ["http", "websocket", "sse"],
      targets: [{ url: target, weight: 100 }], createdAt: timestamp, updatedAt: timestamp }));
  }
  let publication = yield* integration(() => options.routes.getCurrentPublication());
  const published = publication?.routes.find(route => route.id === "platform:default");
  if (!matches || !published || JSON.stringify(published) !== JSON.stringify(existing)) {
    publication = yield* integration(() => options.routes.compile());
  }
  const policy = yield* integration(() => options.manager.getPolicy());
  const adapters = yield* integration(() => options.manager.listAdapters());
  if (policy.activeAdapterId === "traefik" && policy.activePublication?.revision === String(publication!.revision) &&
    adapters.some(adapter => adapter.id === "traefik" && adapter.detection.detail === "active")) return;
  yield* integration(() => options.manager.switchAdapter("traefik", toPublicationSummary(publication!)));
});
