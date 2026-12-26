import { Effect } from "effect";
import { integration, integrationValue, present, type IntegrationFailure } from "../../core/runtime/effect-boundary.js";
import type { ZelavisIsolationHostProbes } from "../host.js";
import type {
  ZelavisIsolationOption,
  ZelavisIsolationCapabilities,
  ZelavisIsolationDetection,
} from "../registry.js";
import type { ZelavisProjectRuntimeDriver } from "../../project.js";
import type { ZelavisProjectRecipeLock } from "../../project.js";
import {
  FIRECRACKER_MICROVM_CAPABILITIES,
  detectFirecrackerMicroVm,
} from "../firecracker/index.js";

export type ZelavisNativeIsolationMode = "process" | "hardened-os" | "microvm";

export interface ZelavisNativeIsolationQualification {
  supports(target: { readonly kind: "zelavis"; readonly recipe?: never } | { readonly kind: "recipe"; readonly recipe: ZelavisProjectRecipeLock }): boolean;
  probe(): Promise<{ readonly ready: boolean; readonly error?: string }>;
}
export type ZelavisMicroVmQualification = ZelavisNativeIsolationQualification;

export const NATIVE_PROCESS_CAPABILITIES: ZelavisIsolationCapabilities = Object.freeze({
  isolationBoundary: "process" as const,
  filesystemIsolation: "planned" as const,
  processIsolation: "planned" as const,
  networkIsolation: "planned" as const,
  resourceControls: Object.freeze({
    cpu: "planned" as const,
    memory: "planned" as const,
    pids: "planned" as const,
    disk: "planned" as const,
  }),
  exec: "available" as const,
  persistentStorage: "available" as const,
  snapshots: "planned" as const,
  images: "unavailable" as const,
  description:
    "Native process execution for trusted code.",
});

export const NATIVE_HARDENED_OS_CAPABILITIES: ZelavisIsolationCapabilities = Object.freeze({
  isolationBoundary: "process" as const,
  filesystemIsolation: "available" as const,
  processIsolation: "available" as const,
  networkIsolation: "available" as const,
  resourceControls: Object.freeze({
    cpu: "available" as const,
    memory: "available" as const,
    pids: "available" as const,
    disk: "unavailable" as const,
  }),
  exec: "unavailable" as const,
  persistentStorage: "available" as const,
  snapshots: "planned" as const,
  images: "unavailable" as const,
  description:
    "Enforcing Linux OS sandbox with per-Project UID/GID, mount/PID/IPC/UTS namespaces, read-only code, seccomp, and cgroup v2 resource ceilings.",
});

export function capabilitiesForNativeIsolationMode(
  mode: string,
): ZelavisIsolationCapabilities | undefined {
  switch (mode) {
    case "process":
      return NATIVE_PROCESS_CAPABILITIES;
    case "hardened-os":
      return NATIVE_HARDENED_OS_CAPABILITIES;
    case "microvm":
      return FIRECRACKER_MICROVM_CAPABILITIES;
    default:
      return undefined;
  }
}

export function detectNativeIsolation(options: {
  readonly host: ZelavisIsolationHostProbes;
  readonly projectRuntime?: ZelavisProjectRuntimeDriver;
  readonly hardenedProjectRuntime?: ZelavisProjectRuntimeDriver;
  readonly hardenedQualification?: ZelavisNativeIsolationQualification;
  readonly microVmProjectRuntime?: ZelavisProjectRuntimeDriver;
  readonly microVmQualification?: ZelavisMicroVmQualification;
}): Promise<ZelavisIsolationDetection> {
  return present(Effect.gen(function* (): Effect.fn.Return<ZelavisIsolationDetection, IntegrationFailure> {
    const linux = options.host.platform === "linux";
    const [cgroupV2, systemd, userNamespaces, firecracker] = linux
      ? yield* Effect.all([
          integration(() => options.host.pathExists("/sys/fs/cgroup/cgroup.controllers")),
          integration(() => options.host.pathExists("/run/systemd/system")),
          integration(() => options.host.readTextFile("/proc/sys/user/max_user_namespaces")).pipe(
            Effect.map((value) => Number.parseInt(value?.trim() ?? "", 10) > 0),
          ),
          integrationValue(detectFirecrackerMicroVm(options.host)),
        ], { concurrency: 4 })
      : [
          false,
          false,
          false,
          yield* integrationValue(detectFirecrackerMicroVm(options.host)),
        ];

    const hardenedProfile = linux && cgroupV2 && systemd && options.hardenedQualification
      ? yield* integration(() => options.hardenedQualification!.probe()).pipe(Effect.orElseSucceed(() => ({
        ready: false, error: "The Hardened Linux root Agent could not qualify Project execution.",
      })))
      : undefined;
    const hardenedReady = hardenedProfile?.ready === true;
    const hardenedError = hardenedReady
      ? undefined
      : hardenedProfile?.error ?? (!linux
        ? `Hardened Linux isolation requires Linux with cgroup v2 and namespaces; this host is "${options.host.platform}".`
        : !cgroupV2
          ? "Linux cgroup v2 (/sys/fs/cgroup/cgroup.controllers) is unavailable on this host."
          : "Hardened Linux requires systemd and the qualified root Agent.");

    const qualified = linux && firecracker.details?.kvmAvailable === true && options.microVmQualification
      ? yield* integration(() => options.microVmQualification!.probe()).pipe(Effect.orElseSucceed(() => ({ ready: false, error: "The Firecracker host Agent could not qualify guest execution." })))
      : undefined;
    const microVmState = qualified ? (qualified.ready ? "ready" : "degraded")
      : firecracker.state === "ready" ? "unavailable" : firecracker.state;
    const microVmError = qualified ? qualified.error : firecracker.error ?? "A qualified Agent guest profile is required.";
    const isolationModes: readonly ZelavisIsolationOption[] = Object.freeze([
      Object.freeze({
        id: "process",
        title: "Standard process",
        description: "Fast operational process isolation for trusted single-owner apps.",
        boundary: "process" as const,
        state: "ready" as const,
        available: true,
        executable: Boolean(options.projectRuntime),
        capabilities: NATIVE_PROCESS_CAPABILITIES,
      }),
      Object.freeze({
        id: "hardened-os",
        title: "Hardened Linux sandbox",
        description: "Per-Project UID/GID, namespaces, seccomp, and cgroup v2 limits (shared host kernel).",
        boundary: "process" as const,
        state: hardenedReady ? ("ready" as const) : ("unavailable" as const),
        available: hardenedReady,
        executable: Boolean(options.hardenedProjectRuntime),
        capabilities: NATIVE_HARDENED_OS_CAPABILITIES,
        ...(hardenedError ? { error: hardenedError } : {}),
      }),
      Object.freeze({
        id: "microvm",
        title: "Firecracker microVM",
        description: "Dedicated guest kernel with KVM, jailer, seccomp and private vsock transport.",
        boundary: "microvm" as const,
        state: microVmState,
        available: microVmState === "ready",
        executable: Boolean(options.microVmProjectRuntime),
        capabilities: FIRECRACKER_MICROVM_CAPABILITIES,
        ...(firecracker.version ? { version: firecracker.version } : {}),
        ...(microVmError ? { error: microVmError } : {}),
      }),
    ]);

    return {
      state: "ready",
      installed: true,
      healthy: true,
      checkedAt: new Date().toISOString(),
      details: {
        platform: options.host.platform,
        cgroupV2,
        systemd,
        userNamespaces,
        kvmAvailable: firecracker.details?.kvmAvailable === true,
        firecrackerInstalled: firecracker.details?.firecrackerInstalled === true,
        jailerInstalled: firecracker.details?.jailerInstalled === true,
        microvmState: microVmState,
      },
      isolationModes,
    };
  }));
}
