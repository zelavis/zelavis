import { randomUUID } from "node:crypto";
import { open, readFile, realpath, rename, rm, symlink } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Deferred, Effect } from "effect";
import { installationInstanceScope } from "../../core/runtime/installation-instance.js";
import { evaluate, integration, IntegrationFailure, unwrapFailure, type TaggedFailure } from "../../core/runtime/effect-boundary.js";
import { isRecord } from "../../core/json-validation.js";
import type { RuntimeRelease } from "../../core/runtime/handover.js";
import { createNodeInstallHost, nodeInstallationPaths } from "../installation/_install-host.js";
import { planZelavisRuntimeHostAssetsProgram, readNativeInstallationReceiptProgram } from "../../core/runtime/installation-plan.js";
import { assertInstallationPath, planZelavisProductionEdgeDirectories } from "../../core/runtime/installation-plan.js";
import { assertProductionEdgePortsProgram } from "../../core/runtime/installation-health.js";
import { isExactVersion } from "../../updates.js";
import { prepareInstalledProjectAgentUpdate } from "../agent/_agent-update.js";
import { requestNodeRuntimeControl } from "./_node-runtime-control.js";
import { applyUnitOomScores, unitsWithOomScores } from "../installation/_systemd-oom-score.js";
import { upgradeLegacyIsolationStateIfCrossing } from "./_isolation-state-upgrade.js";
import { upgradeLegacyNativeProjectStore } from "./_native-project-state-upgrade.js";

const flushDirectory = (path: string) => process.platform === "win32" ? Effect.void : Effect.acquireUseRelease(
  integration(() => open(path, "r")), handle => integration(() => handle.sync()), handle => integration(() => handle.close()).pipe(Effect.orDie));
const writeReceipt = Effect.fn("RuntimeSelection.writeInventory")(function* (path: string, value: Readonly<Record<string, unknown>> | string, mode = 0o600) {
  const temporary = `${path}.${randomUUID()}`;
  yield* Effect.gen(function* () {
    yield* Effect.acquireUseRelease(integration(() => open(temporary, "wx", mode)), handle => Effect.gen(function* () {
      yield* integration(() => handle.writeFile(typeof value === "string" ? value : `${JSON.stringify(value, null, 2)}\n`)); yield* integration(() => handle.sync());
    }), handle => integration(() => handle.close()).pipe(Effect.orDie));
    yield* integration(() => rename(temporary, path)); yield* flushDirectory(dirname(path));
  }).pipe(Effect.ensuring(integration(() => rm(temporary, { force: true })).pipe(Effect.orDie)));
});

/** Root installer (or the owner of a user install) commits its own inventory.
 * The engine never escalates privileges or writes the root-owned release tree.
 * Both target and rollback selections require nonce-bound acknowledgement.
 */
export const selectNodeInstallationRuntime = Effect.fn("RuntimeSelection.select")(function* (options: {
  readonly prefix: string; readonly instance: string; readonly dataDirectory: string; readonly version: string;
}) {
  yield* evaluate(() => { if (!isExactVersion(options.version)) throw new Error("Runtime selection requires an exact version."); });
  const scope = installationInstanceScope(options.prefix, options.instance);
  yield* evaluate(() => {
    assertInstallationPath(options.prefix, "runtime selection prefix");
    assertInstallationPath(options.dataDirectory, "runtime selection data");
  });
  // The one reader of the receipt: it validates the shape and refuses a worker's.
  const found = yield* readNativeInstallationReceiptProgram(createNodeInstallHost(), options.prefix, options.instance);
  const receipt = yield* evaluate(() => {
    if (!found || found.prefix !== options.prefix || found.instance !== options.instance || found.dataDirectory !== options.dataDirectory || !isExactVersion(found.version)) throw new Error("Runtime selection disagrees with the installation receipt.");
    if (found.mode === "system" && process.getuid?.() !== 0) throw new Error("System installation inventory selection must run through its root installer.");
    return found;
  });
  const runtimeSource = yield* integration(() => readFile(scope.runtime, "utf8"));
  const runtime = yield* evaluate(() => {
    const value = JSON.parse(runtimeSource);
    if (value.version === undefined) throw new Error("This installation has no qualified runtime handover inventory. Run the full installer once to install the persistent host; that conversion requires a restart.");
    if (value.schemaVersion !== 1 || value.version !== receipt.version || value.prefix !== options.prefix || value.instance !== options.instance || value.dataDirectory !== options.dataDirectory) throw new Error("Public runtime descriptor disagrees with root inventory.");
    return value as Record<string, unknown>;
  });
  const previous = yield* integration(() => realpath(scope.current));
  const releases = yield* integration(() => realpath(join(options.prefix, "releases")));
  yield* evaluate(() => { if (previous !== join(releases, String(receipt.version))) throw new Error("Current release disagrees with the installation receipt."); });
  const endpoint = join(options.dataDirectory, "runtime-control.sock");
  const before = yield* requestNodeRuntimeControl(endpoint, { action: "status" });
  yield* evaluate(() => {
    if (before.ready !== true || before.requiresRecovery || (before.release as RuntimeRelease)?.version !== receipt.version) throw new Error("Platform host selection disagrees with installer inventory or requires fenced recovery.");
  });
  // Directory permissions are installed host inventory, prepared before the
  // candidate starts Traefik. The file provider must be able to watch its output
  // when it starts, including before the release-selection acknowledgement.
  if (receipt.mode === "system" && receipt.edge === true) {
    const host = createNodeInstallHost();
    const paths = { ...nodeInstallationPaths(process.env, options.instance), prefix: options.prefix,
      dataDirectory: options.dataDirectory, configDirectory: String(receipt.configDirectory), commandPath: String(receipt.commandPath) };
    yield* assertProductionEdgePortsProgram({ host, paths, port: Number(receipt.port), edge: true });
    for (const step of planZelavisProductionEdgeDirectories(paths)) yield* integration(() => host.execute(step.action));
  }
  const targetRelease = yield* integration(() => realpath(join(options.prefix, "releases", options.version)));
  yield* evaluate(() => {
    if (targetRelease !== join(releases, options.version)) throw new Error("Runtime inventory cannot select a linked or external release.");
  });
  yield* upgradeLegacyNativeProjectStore({ storeFile: join(options.dataDirectory, "system", "zelavis.sqlite") });
  yield* upgradeLegacyIsolationStateIfCrossing({ previousRelease: previous, targetRelease, dataDirectory: options.dataDirectory });
  const completed = Deferred.makeUnsafe<Readonly<Record<string, unknown>>, TaggedFailure>();
  let agentUpdate: Effect.Effect<void, TaggedFailure> | undefined;
  const result = yield* Effect.scoped(Effect.gen(function* () {
    yield* Effect.forkChild(requestNodeRuntimeControl(endpoint, { action: "select", version: options.version, commit: true }).pipe(
      Effect.onExit(exit => Deferred.done(completed, exit).pipe(Effect.asVoid)),
      Effect.ignore,
    ));
    const acknowledged = new Set<string>();
    let disconnected: TaggedFailure | undefined;
    let committedGeneration: number | undefined;
    for (;;) {
      if (disconnected === undefined && (yield* Deferred.isDone(completed))) {
        const answer = yield* Effect.result(Deferred.await(completed));
        if (answer._tag === "Success") return answer.success;
        const cause = unwrapFailure(answer.failure);
        if (!isRecord(cause) || cause.code !== "ECONNRESET") return yield* Effect.fail(answer.failure);
        // Losing the response does not cancel the host's transition. Continue
        // handling inventory acknowledgements and verify the committed generation.
        disconnected = answer.failure;
      }
      const status = yield* requestNodeRuntimeControl(endpoint, { action: "status" });
      if (disconnected !== undefined && status.pendingCommit === undefined) {
        if (status.requiresRecovery === true) {
          return yield* new IntegrationFailure(new Error("Platform handover requires fenced recovery after the control connection closed.", { cause: disconnected }));
        }
        if (status.ready === true && status.requiresRecovery === false &&
            committedGeneration !== undefined && status.generation === committedGeneration &&
            isRecord(status.release) && status.release.version === options.version &&
            isRecord(status.admission) && status.admission.paused === false && status.admission.closed === false) {
          return { release: status.release, generation: committedGeneration, cleanupFailures: status.cleanupFailures };
        }
      }
      const pending = status.pendingCommit as { nonce: string; release: RuntimeRelease; generation: number } | undefined;
      if (pending && !acknowledged.has(pending.nonce)) {
        const committed = yield* Effect.result(Effect.gen(function* () {
          yield* evaluate(() => {
            if (typeof pending.nonce !== "string" || !Number.isSafeInteger(pending.generation) || ![receipt.version, options.version].includes(pending.release?.version)) throw new Error("Host inventory request names an unauthorized runtime selection.");
          });
          const target = join(options.prefix, "releases", pending.release.version);
          const canonical = yield* integration(() => realpath(target));
          yield* evaluate(() => { if (canonical !== join(releases, pending.release.version)) throw new Error("Runtime inventory cannot select a linked or external release."); });
          if (receipt.mode === "system") {
            const host = createNodeInstallHost();
            const paths = { ...nodeInstallationPaths(process.env, options.instance), prefix: options.prefix,
              dataDirectory: options.dataDirectory, configDirectory: String(receipt.configDirectory), commandPath: String(receipt.commandPath) };
            const assets = yield* planZelavisRuntimeHostAssetsProgram({ host, paths, source: canonical,
              port: Number(receipt.port), public: runtime.host === "0.0.0.0" });
            for (const step of assets) {
              if (step.action.kind !== "write") return yield* new IntegrationFailure(new Error("Runtime host asset plan contains an unsupported action."));
              yield* writeReceipt(step.action.path, step.action.content, step.action.mode);
            }
            yield* integration(() => host.execute({ kind: "command", command: "systemctl", args: ["daemon-reload"] }));
            // What already runs takes the refreshed OOM ranking too; a failure only delays it to the units' next start.
            const writes = assets.flatMap(step => step.action.kind === "write" ? [{ path: step.action.path, content: step.action.content }] : []);
            yield* applyUnitOomScores(unitsWithOomScores(writes, options.instance));
          }
          const temporary = `${scope.current}.${randomUUID()}`;
          yield* Effect.gen(function* () {
            yield* integration(() => symlink(target, temporary));
            yield* integration(() => rename(temporary, scope.current));
            yield* flushDirectory(dirname(scope.current));
            yield* writeReceipt(scope.receipt, { ...receipt, version: pending.release.version });
            // Write public confirmation last: an interrupted partial inventory
            // update must not allow an unacknowledged engine to boot.
            yield* writeReceipt(scope.runtime, { ...runtime, version: pending.release.version }, receipt.mode === "system" ? 0o644 : 0o600);
            if (receipt.mode === "system" && receipt.edge === true) {
              yield* integration(() => createNodeInstallHost().execute({ kind: "command", command: "systemctl", args: ["enable", "zelavis-traefik.service"] }));
            }
          }).pipe(Effect.ensuring(integration(() => rm(temporary, { force: true })).pipe(Effect.orDie)));
          if (receipt.mode === "system") agentUpdate = yield* prepareInstalledProjectAgentUpdate({ prefix: options.prefix, instance: options.instance,
            dataDirectory: options.dataDirectory, target: pending.release.version, engineGeneration: pending.generation }).pipe(
              Effect.catch(error => Effect.logError(`Agent update preparation failed; selected engine retained: ${error.message}`).pipe(Effect.as(undefined))),
            );
        }));
        yield* requestNodeRuntimeControl(endpoint, { action: "commit", nonce: pending.nonce, version: pending.release.version,
          generation: pending.generation, accepted: committed._tag === "Success" });
        acknowledged.add(pending.nonce);
        if (committed._tag === "Success" && pending.release.version === options.version) committedGeneration = pending.generation;
      }
      yield* Effect.sleep(20);
    }
  })).pipe(Effect.timeoutOrElse({ duration: 150_000,
    orElse: () => Effect.fail(new IntegrationFailure(new Error("Runtime inventory selection did not complete within its bounded handover window."))),
  }));
  if (agentUpdate) yield* agentUpdate.pipe(Effect.catch(error => Effect.logError(`Agent update bookkeeping failed; selected engine retained: ${error.message}`)));
  return result;
});
