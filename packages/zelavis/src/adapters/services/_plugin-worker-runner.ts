import { parentPort } from "node:worker_threads";
import { dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { Cause, Effect } from "effect";
import { installAsyncPluginContextStorage } from "./_async-plugin-context.js";
import { provideHostPackagesTo } from "./_service-resolution.js";
import {
  activePluginStorage,
  createPluginExecutionContext,
} from "../../core/service/context.js";
import { integration, unwrapFailure } from "../../core/runtime/effect-boundary.js";
import type { ZelavisPackageManifest } from "../../core/service/manifest.js";

/**
 * Worker-thread runner for Stage 1 plugin isolation.
 *
 * Executes package module evaluation (`import()` + optional `register()`) and
 * isolated function invocations off the host event loop so a synchronous
 * infinite loop or allocation bomb can be terminated cleanly via
 * `worker.terminate()` without wedging the Platform process.
 */

installAsyncPluginContextStorage();

function registerResolutionRoot(entrypoint: string): void {
  if (entrypoint.startsWith("data:") || entrypoint.startsWith("http:") || entrypoint.startsWith("https:")) {
    return;
  }
  const filePath = entrypoint.startsWith("file:") ? fileURLToPath(entrypoint) : entrypoint;
  provideHostPackagesTo(dirname(filePath));
}

interface PreflightTaskMessage {
  readonly kind: "preflight";
  readonly id: number;
  readonly manifest: ZelavisPackageManifest;
  readonly entrypoint: string;
  readonly configuration?: unknown;
  readonly effectiveGrants: readonly string[];
}

interface InvokeTaskMessage {
  readonly kind: "invoke";
  readonly id: number;
  readonly packageName: string;
  readonly entrypoint: string;
  readonly exportName: string;
  readonly payload: unknown;
  readonly effectiveGrants: readonly string[];
}

type WorkerTaskMessage = PreflightTaskMessage | InvokeTaskMessage;

function toImportSpecifier(entrypoint: string): string {
  if (
    entrypoint.startsWith("file:") ||
    entrypoint.startsWith("data:") ||
    entrypoint.startsWith("http:") ||
    entrypoint.startsWith("https:")
  ) {
    return entrypoint;
  }
  return pathToFileURL(entrypoint).href;
}

const handlePreflight = Effect.fn("PluginWorkerRunner.preflight")(function* (task: PreflightTaskMessage) {
  registerResolutionRoot(task.entrypoint);
  const context = createPluginExecutionContext(task.manifest);
  context.metadata.effectiveGrants = [...task.effectiveGrants];
  const specifier = toImportSpecifier(task.entrypoint);
  return yield* integration(() =>
    activePluginStorage.run(context, () =>
      Effect.runPromise(
        Effect.gen(function* () {
          const loaded = yield* integration(() => import(specifier));
          const mod = loaded && typeof loaded === "object" ? (loaded as Record<string, unknown>) : undefined;
          if (mod && "register" in mod) {
            if (typeof mod.register !== "function") {
              throw new TypeError("A package register export must be a function.");
            }
            const registerFn = mod.register as (configuration?: unknown) => unknown;
            yield* integration(() => registerFn(task.configuration));
          }
          const rawExport = mod && "default" in mod ? mod.default : loaded;
          const exportObj =
            rawExport && typeof rawExport === "object"
              ? (rawExport as Record<string, unknown>)
              : mod;
          const hasSetup =
            typeof rawExport === "function" ||
            typeof exportObj?.setup === "function" ||
            typeof mod?.setup === "function";
          const forbiddenMenuExport =
            exportObj?.menu !== undefined || exportObj?.menus !== undefined;
          const exportedNamespace =
            typeof exportObj?.namespace === "string" ? exportObj.namespace : undefined;
          return {
            packageName: task.manifest.name,
            ...(exportedNamespace !== undefined ? { namespace: exportedNamespace } : {}),
            forbiddenMenuExport,
            hasDefaultExport: mod !== undefined && "default" in mod,
            hasRegister: typeof mod?.register === "function",
            hasSetup,
            registered: {
              routes: context.routes.length,
              commands: context.commands.size,
              menus: context.menus.length,
              events: context.events.length,
              providers: [...context.providers.keys()].sort(),
            },
          };
        }),
      ),
    ),
  );
});

const handleInvoke = Effect.fn("PluginWorkerRunner.invoke")(function* (task: InvokeTaskMessage) {
  registerResolutionRoot(task.entrypoint);
  const specifier = toImportSpecifier(task.entrypoint);
  const loaded = yield* integration(() => import(specifier));
  const mod = loaded && typeof loaded === "object" ? (loaded as Record<string, unknown>) : undefined;
  const target =
    task.exportName === "default"
      ? mod?.default
      : mod?.[task.exportName];
  if (typeof target !== "function") {
    throw new TypeError(
      `Package "${task.packageName}" does not export callable "${task.exportName}".`,
    );
  }
  const fn = target as (payload: unknown, ctx: { readonly grants: readonly string[] }) => unknown;
  return yield* integration(() =>
    fn(task.payload, Object.freeze({ grants: Object.freeze([...task.effectiveGrants]) })),
  );
});

if (parentPort) {
  const port = parentPort;
  port.on("message", (task: WorkerTaskMessage) => {
    const program = (task.kind === "preflight" ? handlePreflight(task) : handleInvoke(task)).pipe(
      Effect.matchCause({
        onFailure: (cause) => {
          const error = unwrapFailure(Cause.squash(cause));
          const message = error instanceof Error ? error.message : String(error);
          const name = error instanceof Error ? error.name : "Error";
          port.postMessage({ id: task.id, ok: false, error: { name, message } });
        },
        onSuccess: (result) => {
          port.postMessage({ id: task.id, ok: true, result });
        },
      }),
    );
    Effect.runFork(program);
  });
}
