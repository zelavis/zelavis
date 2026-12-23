import { Worker, type ResourceLimits } from "node:worker_threads";
import { Effect } from "effect";
import { integration, present, type IntegrationFailure } from "../../core/runtime/effect-boundary.js";
import {
  MAX_ISOLATE_RESULT_BYTES,
  PluginIsolateCrashError,
  PluginIsolateOverloadError,
  PluginIsolateRevokedError,
  PluginIsolateTimeoutError,
  PluginIsolateValidationError,
  assertPluginGrantsSatisfied,
  getPluginIsolateEvaluator,
  intersectPluginGrants,
  setPluginIsolateEvaluator,
  validateIsolatedPayload,
  validatePluginIsolateAdmissionResult,
  type PluginIsolateAdmissionRequest,
  type PluginIsolateAdmissionResult,
  type PluginIsolateEvaluator,
} from "../../core/service/isolate.js";

const DEFAULT_MAX_WORKERS = 2;
const DEFAULT_MAX_QUEUE_SIZE = 16;
const DEFAULT_TIMEOUT_MS = 5_000;
const DEFAULT_REVOCATION_POLL_MS = 20;
const DEFAULT_RESOURCE_LIMITS: ResourceLimits = Object.freeze({
  maxOldGenerationSizeMb: 128,
  maxYoungGenerationSizeMb: 32,
  codeRangeSizeMb: 32,
});

export interface NodePluginWorkerIsolateOptions {
  readonly maxWorkers?: number;
  readonly maxQueueSize?: number;
  readonly defaultTimeoutMs?: number;
  readonly maxResultBytes?: number;
  readonly resourceLimits?: ResourceLimits;
  readonly revocationPollMs?: number;
}

export interface PluginIsolateInvokeRequest {
  readonly packageName: string;
  readonly entrypoint: string;
  readonly exportName?: string;
  readonly payload?: unknown;
  readonly timeoutMs?: number;
  readonly requestedGrants?: readonly string[];
  readonly allowedGrants?: readonly string[];
  readonly requiredGrants?: readonly string[];
  readonly isRevoked?: () => boolean;
  readonly maxResultBytes?: number;
}

export interface NodePluginWorkerIsolateStats {
  readonly active: number;
  readonly queued: number;
  readonly idle: number;
  readonly spawned: number;
  readonly terminated: number;
  readonly recovered: number;
  readonly rejectedOverload: number;
}

export interface NodePluginWorkerIsolate extends PluginIsolateEvaluator {
  readonly stage: "worker-thread";
  invoke(request: PluginIsolateInvokeRequest): Promise<unknown>;
  stats(): NodePluginWorkerIsolateStats;
  close(): Promise<void>;
}

interface WorkerReplyMessage {
  readonly id: number;
  readonly ok: boolean;
  readonly result?: unknown;
  readonly error?: { readonly name?: string; readonly message?: string };
}

type IsolateFailure =
  | PluginIsolateTimeoutError
  | PluginIsolateOverloadError
  | PluginIsolateRevokedError
  | PluginIsolateValidationError
  | PluginIsolateCrashError
  | IntegrationFailure;

function assertPositiveInt(value: number, name: string, max: number): number {
  if (!Number.isSafeInteger(value) || value < 1 || value > max) {
    throw new RangeError(`${name} must be an integer between 1 and ${max}.`);
  }
  return value;
}

function assertNonNegativeInt(value: number, name: string, max: number): number {
  if (!Number.isSafeInteger(value) || value < 0 || value > max) {
    throw new RangeError(`${name} must be an integer between 0 and ${max}.`);
  }
  return value;
}

/**
 * Stage 1 plugin worker isolate backed by Node `worker_threads`.
 *
 * Isolates synchronous runaway package code (infinite loops, allocation bombs)
 * off the host event loop with bounded concurrency, bounded queueing, hard
 * wall-clock termination, grant intersection, live revocation, strict result
 * validation, and automatic worker recovery after crash or termination.
 */
export function createNodePluginWorkerIsolate(
  options: NodePluginWorkerIsolateOptions = {},
): NodePluginWorkerIsolate {
  const maxWorkers = assertPositiveInt(options.maxWorkers ?? DEFAULT_MAX_WORKERS, "maxWorkers", 16);
  const maxQueueSize = assertNonNegativeInt(options.maxQueueSize ?? DEFAULT_MAX_QUEUE_SIZE, "maxQueueSize", 256);
  const defaultTimeoutMs = assertPositiveInt(options.defaultTimeoutMs ?? DEFAULT_TIMEOUT_MS, "defaultTimeoutMs", 300_000);
  const defaultMaxResultBytes = assertPositiveInt(
    options.maxResultBytes ?? MAX_ISOLATE_RESULT_BYTES,
    "maxResultBytes",
    16 * 1024 * 1024,
  );
  const revocationPollMs = assertPositiveInt(
    options.revocationPollMs ?? DEFAULT_REVOCATION_POLL_MS,
    "revocationPollMs",
    5_000,
  );
  const resourceLimits: ResourceLimits = {
    ...DEFAULT_RESOURCE_LIMITS,
    ...options.resourceLimits,
  };
  const runnerUrl = new URL("./_plugin-worker-runner.js", import.meta.url);

  const idleWorkers: Worker[] = [];
  const activeWorkers = new Set<Worker>();
  const terminatedWorkers = new WeakSet<Worker>();
  const waiters: Array<() => void> = [];
  let active = 0;
  let nextTaskId = 1;
  let spawned = 0;
  let terminated = 0;
  let recovered = 0;
  let rejectedOverload = 0;
  let pendingRecovery = 0;
  let closed = false;

  const terminateWorker = (worker: Worker, countAsRecoveryTrigger: boolean): void => {
    if (terminatedWorkers.has(worker)) return;
    terminatedWorkers.add(worker);
    activeWorkers.delete(worker);
    const idleIndex = idleWorkers.indexOf(worker);
    if (idleIndex >= 0) idleWorkers.splice(idleIndex, 1);
    terminated += 1;
    if (countAsRecoveryTrigger) pendingRecovery += 1;
    Effect.runFork(
      integration(() => worker.terminate()).pipe(Effect.orElseSucceed(() => 0)),
    );
  };

  const acquireSlot = Effect.gen(function* (): Effect.fn.Return<void, PluginIsolateOverloadError> {
    if (closed) {
      return yield* Effect.fail(new PluginIsolateOverloadError(active, waiters.length));
    }
    if (active < maxWorkers) {
      active += 1;
      return;
    }
    if (waiters.length >= maxQueueSize) {
      rejectedOverload += 1;
      return yield* Effect.fail(new PluginIsolateOverloadError(active, waiters.length));
    }
    yield* Effect.callback<void>((resume) => {
      const wake = () => resume(Effect.void);
      waiters.push(wake);
      return Effect.sync(() => {
        const index = waiters.indexOf(wake);
        if (index >= 0) waiters.splice(index, 1);
      });
    });
    active += 1;
  });

  const releaseSlot = (): void => {
    active -= 1;
    const next = waiters.shift();
    if (next) next();
  };

  const borrowWorker = (): Worker => {
    const existing = idleWorkers.pop();
    if (existing) {
      existing.ref();
      activeWorkers.add(existing);
      return existing;
    }
    const worker = new Worker(runnerUrl, { resourceLimits });
    spawned += 1;
    if (pendingRecovery > 0) {
      pendingRecovery -= 1;
      recovered += 1;
    }
    activeWorkers.add(worker);
    return worker;
  };

  const recycleWorker = (worker: Worker): void => {
    activeWorkers.delete(worker);
    if (closed) {
      terminateWorker(worker, false);
      return;
    }
    worker.unref();
    idleWorkers.push(worker);
  };

  const executeTask = Effect.fn("PluginWorkerIsolate.execute")(function* (params: {
    readonly packageName: string;
    readonly timeoutMs: number;
    readonly isRevoked?: () => boolean;
    readonly message: (id: number) => Record<string, unknown>;
  }): Effect.fn.Return<unknown, IsolateFailure> {
    if (params.isRevoked?.()) {
      return yield* Effect.fail(new PluginIsolateRevokedError(params.packageName));
    }
    yield* acquireSlot;
    return yield* Effect.gen(function* () {
      if (params.isRevoked?.()) {
        return yield* Effect.fail(new PluginIsolateRevokedError(params.packageName));
      }
      const worker = borrowWorker();
      const taskId = nextTaskId++;
      let keepWorker = false;

      const reply = yield* Effect.callback<unknown, IsolateFailure>((resume) => {
        let settled = false;
        let pollTimer: ReturnType<typeof setInterval> | undefined;

        const cleanup = () => {
          worker.off("message", onMessage);
          worker.off("error", onError);
          worker.off("exit", onExit);
          if (pollTimer !== undefined) {
            clearInterval(pollTimer);
            pollTimer = undefined;
          }
        };

        const finish = (effect: Effect.Effect<unknown, IsolateFailure>) => {
          if (settled) return;
          settled = true;
          cleanup();
          resume(effect);
        };

        const onMessage = (raw: unknown) => {
          if (!raw || typeof raw !== "object") return;
          const msg = raw as WorkerReplyMessage;
          if (msg.id !== taskId) return;
          if (params.isRevoked?.()) {
            terminateWorker(worker, true);
            finish(Effect.fail(new PluginIsolateRevokedError(params.packageName)));
            return;
          }
          keepWorker = true;
          if (msg.ok) {
            finish(Effect.succeed(msg.result));
          } else {
            const detail = msg.error?.message ?? "Isolated plugin threw an error.";
            finish(Effect.fail(new PluginIsolateCrashError(params.packageName, detail)));
          }
        };

        const onError = (error: Error) => {
          terminateWorker(worker, true);
          finish(Effect.fail(new PluginIsolateCrashError(params.packageName, error.message || "worker error")));
        };

        const onExit = (code: number) => {
          activeWorkers.delete(worker);
          if (!terminatedWorkers.has(worker)) {
            terminatedWorkers.add(worker);
            terminated += 1;
            pendingRecovery += 1;
          }
          finish(
            Effect.fail(
              new PluginIsolateCrashError(
                params.packageName,
                `worker exited unexpectedly with code ${code}`,
              ),
            ),
          );
        };

        worker.on("message", onMessage);
        worker.on("error", onError);
        worker.on("exit", onExit);

        if (params.isRevoked) {
          pollTimer = setInterval(() => {
            if (params.isRevoked?.()) {
              terminateWorker(worker, true);
              finish(Effect.fail(new PluginIsolateRevokedError(params.packageName)));
            }
          }, revocationPollMs);
          pollTimer.unref();
        }

        worker.postMessage(params.message(taskId));

        return Effect.sync(() => {
          if (!settled) {
            settled = true;
            cleanup();
            terminateWorker(worker, true);
          }
        });
      }).pipe(
        Effect.timeoutOrElse({
          duration: params.timeoutMs,
          orElse: () =>
            Effect.suspend(() => {
              terminateWorker(worker, true);
              return Effect.fail(new PluginIsolateTimeoutError(params.packageName, params.timeoutMs));
            }),
        }),
        Effect.ensuring(
          Effect.sync(() => {
            if (keepWorker && activeWorkers.has(worker)) {
              recycleWorker(worker);
            }
          }),
        ),
      );

      if (params.isRevoked?.()) {
        return yield* Effect.fail(new PluginIsolateRevokedError(params.packageName));
      }
      return reply;
    }).pipe(Effect.ensuring(Effect.sync(() => releaseSlot())));
  });

  return {
    stage: "worker-thread",

    preflight(request: PluginIsolateAdmissionRequest): Promise<PluginIsolateAdmissionResult> {
      return present(
        Effect.gen(function* () {
          const timeoutMs = assertPositiveInt(request.timeoutMs, "timeoutMs", 300_000);
          const requestedGrants = request.requestedGrants ?? request.manifest.zelavis?.principal?.permissions ?? [];
          const effectiveGrants =
            request.allowedGrants !== undefined
              ? intersectPluginGrants(requestedGrants, request.allowedGrants)
              : intersectPluginGrants(requestedGrants, requestedGrants);
          if (request.allowedGrants !== undefined) {
            assertPluginGrantsSatisfied(requestedGrants, effectiveGrants, request.manifest.name);
          }
          const raw = yield* executeTask({
            packageName: request.manifest.name,
            timeoutMs,
            isRevoked: request.isRevoked,
            message: (id) => ({
              kind: "preflight",
              id,
              manifest: request.manifest,
              entrypoint: request.entrypoint,
              configuration: request.configuration,
              effectiveGrants,
            }),
          });
          return validatePluginIsolateAdmissionResult(raw, {
            packageName: request.manifest.name,
            namespace: request.manifest.zelavis?.namespace,
            effectiveGrants,
            maxBytes: defaultMaxResultBytes,
          });
        }),
      );
    },

    invoke(request: PluginIsolateInvokeRequest): Promise<unknown> {
      return present(
        Effect.gen(function* () {
          const timeoutMs = assertPositiveInt(request.timeoutMs ?? defaultTimeoutMs, "timeoutMs", 300_000);
          const requestedGrants = request.requestedGrants ?? [];
          const effectiveGrants =
            request.allowedGrants !== undefined
              ? intersectPluginGrants(requestedGrants, request.allowedGrants)
              : intersectPluginGrants(requestedGrants, requestedGrants);
          if (request.requiredGrants && request.requiredGrants.length > 0) {
            assertPluginGrantsSatisfied(request.requiredGrants, effectiveGrants, request.packageName);
          }
          const raw = yield* executeTask({
            packageName: request.packageName,
            timeoutMs,
            isRevoked: request.isRevoked,
            message: (id) => ({
              kind: "invoke",
              id,
              packageName: request.packageName,
              entrypoint: request.entrypoint,
              exportName: request.exportName ?? "default",
              payload: request.payload,
              effectiveGrants,
            }),
          });
          return validateIsolatedPayload(raw, request.maxResultBytes ?? defaultMaxResultBytes);
        }),
      );
    },

    stats(): NodePluginWorkerIsolateStats {
      return {
        active,
        queued: waiters.length,
        idle: idleWorkers.length,
        spawned,
        terminated,
        recovered,
        rejectedOverload,
      };
    },

    close(): Promise<void> {
      return present(
        Effect.gen(function* () {
          closed = true;
          const all = [...idleWorkers, ...activeWorkers];
          idleWorkers.length = 0;
          activeWorkers.clear();
          yield* Effect.forEach(
            all,
            (worker) => integration(() => worker.terminate()).pipe(Effect.orElseSucceed(() => 0)),
            { concurrency: 4, discard: true },
          );
        }),
      );
    },
  };
}

/**
 * Installs the default Stage 1 Node worker-thread isolate evaluator once per
 * process so `loadPluginPackage` can terminate synchronous runaway third-party
 * package loads before they ever touch the main event loop.
 */
export function installNodePluginWorkerIsolate(
  options?: NodePluginWorkerIsolateOptions,
): NodePluginWorkerIsolate {
  const existing = getPluginIsolateEvaluator();
  if (existing && existing.stage === "worker-thread" && !options) {
    return existing as NodePluginWorkerIsolate;
  }
  const isolate = createNodePluginWorkerIsolate(options);
  setPluginIsolateEvaluator(isolate);
  return isolate;
}
