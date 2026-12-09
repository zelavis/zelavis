import { Effect } from "effect";
import { integrationValue, present, type IntegrationFailure } from "../../core/runtime/effect-boundary.js";
import type { ZelavisBackendHostProbes } from "../host.js";
import type {
  ZelavisDeploymentBackendAdapter,
  ZelavisDeploymentBackendDetection,
} from "../registry.js";
import type { ZelavisProjectRuntimeDriver } from "../../project.js";
import type { IsolationPolicyValidationResult } from "../isolation.js";

export interface FirecrackerJailerSpec {
  readonly enabled: boolean;
  readonly chrootBaseDir: string;
  readonly uid: number;
  readonly gid: number;
  readonly seccompLevel: 0 | 1 | 2;
}

export interface FirecrackerNetworkSpec {
  readonly tapDevice: string;
  readonly netnsName: string;
  readonly provisionedByHostOperation: boolean;
  readonly macAddress: string;
}

export interface FirecrackerMicroVmSpec {
  readonly projectId: string;
  readonly vcpuCount: number;
  readonly memSizeMib: number;
  readonly diskBytes: number;
  readonly kernelImagePath: string;
  readonly rootfsImagePath: string;
  readonly apiSocketPath: string;
  readonly apiSocketMode: number;
  readonly jailer: FirecrackerJailerSpec;
  readonly network: FirecrackerNetworkSpec;
  readonly dockerInMicroVm?: boolean;
}

const PROJECT_ID_PATTERN = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;
const TAP_DEVICE_PATTERN = /^fc-[a-z0-9-]{1,12}$/;
const NETNS_PATTERN = /^zelavis-ns-[a-z0-9-]{1,40}$/;
const MAC_PATTERN = /^([0-9a-f]{2}:){5}[0-9a-f]{2}$/i;
const MIN_UNPRIVILEGED_ID = 1_000;
const MAX_UNPRIVILEGED_ID = 65_533;
const MIN_VCPU = 1;
const MAX_VCPU = 32;
const MIN_MEM_MIB = 64;
const MAX_MEM_MIB = 65_536;
const MIN_DISK_BYTES = 32 * 1024 * 1024;

function isSafeAbsolutePath(value: string): boolean {
  if (typeof value !== "string" || !value.startsWith("/") || value.includes("\u0000")) {
    return false;
  }
  return !value.split("/").some((segment) => segment === ".." || segment === ".");
}

function parseVersionToken(stdout: string): string | undefined {
  const match = stdout.match(/\bv?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\b/);
  return match?.[1];
}

/**
 * Validates a Firecracker microVM launch specification.
 * Requires jailer confinement, non-root UID/GID, seccomp level 2,
 * owner-only protected API socket, and host-operation-provisioned TAP/netns.
 */
export function validateFirecrackerMicroVmSpec(
  spec: FirecrackerMicroVmSpec,
): IsolationPolicyValidationResult {
  const violations: string[] = [];

  if (!PROJECT_ID_PATTERN.test(spec.projectId)) {
    violations.push("projectId must be a valid Project identifier.");
  }
  if (!Number.isInteger(spec.vcpuCount) || spec.vcpuCount < MIN_VCPU || spec.vcpuCount > MAX_VCPU) {
    violations.push(`vcpuCount must be an integer between ${MIN_VCPU} and ${MAX_VCPU}.`);
  }
  if (!Number.isInteger(spec.memSizeMib) || spec.memSizeMib < MIN_MEM_MIB || spec.memSizeMib > MAX_MEM_MIB) {
    violations.push(`memSizeMib must be an integer between ${MIN_MEM_MIB} and ${MAX_MEM_MIB}.`);
  }
  if (!Number.isFinite(spec.diskBytes) || spec.diskBytes < MIN_DISK_BYTES) {
    violations.push("diskBytes must be at least 32 MiB.");
  }
  if (!isSafeAbsolutePath(spec.kernelImagePath)) {
    violations.push("kernelImagePath must be a safe absolute POSIX path.");
  }
  if (!isSafeAbsolutePath(spec.rootfsImagePath)) {
    violations.push("rootfsImagePath must be a safe absolute POSIX path.");
  }
  if (!isSafeAbsolutePath(spec.apiSocketPath) || spec.apiSocketPath.startsWith("/tmp/")) {
    violations.push("apiSocketPath must be a private non-/tmp absolute POSIX path.");
  }
  if (spec.apiSocketMode !== 0o600) {
    violations.push("apiSocketMode must be 0o600 (owner-only).");
  }

  if (!spec.jailer.enabled) {
    violations.push("Firecracker jailer confinement is mandatory.");
  }
  if (!isSafeAbsolutePath(spec.jailer.chrootBaseDir) || spec.jailer.chrootBaseDir === "/") {
    violations.push("jailer.chrootBaseDir must be a safe non-root absolute POSIX path.");
  }
  if (
    !Number.isInteger(spec.jailer.uid) ||
    spec.jailer.uid < MIN_UNPRIVILEGED_ID ||
    spec.jailer.uid > MAX_UNPRIVILEGED_ID
  ) {
    violations.push(`jailer.uid must be an unprivileged integer between ${MIN_UNPRIVILEGED_ID} and ${MAX_UNPRIVILEGED_ID}.`);
  }
  if (
    !Number.isInteger(spec.jailer.gid) ||
    spec.jailer.gid < MIN_UNPRIVILEGED_ID ||
    spec.jailer.gid > MAX_UNPRIVILEGED_ID
  ) {
    violations.push(`jailer.gid must be an unprivileged integer between ${MIN_UNPRIVILEGED_ID} and ${MAX_UNPRIVILEGED_ID}.`);
  }
  if (spec.jailer.seccompLevel !== 2) {
    violations.push("jailer.seccompLevel must be 2 (enforcing advanced seccomp filter).");
  }

  if (!spec.network.provisionedByHostOperation) {
    violations.push("TAP and network namespace must be provisioned through registered host operations.");
  }
  if (!TAP_DEVICE_PATTERN.test(spec.network.tapDevice)) {
    violations.push("network.tapDevice must match ^fc-[a-z0-9-]{1,12}$.");
  }
  if (!NETNS_PATTERN.test(spec.network.netnsName)) {
    violations.push("network.netnsName must match ^zelavis-ns-[a-z0-9-]{1,40}$.");
  }
  if (!MAC_PATTERN.test(spec.network.macAddress)) {
    violations.push("network.macAddress must be a valid colon-delimited MAC address.");
  }

  return Object.freeze({
    ok: violations.length === 0,
    violations: Object.freeze(violations),
  });
}

/**
 * Read-only detection for Firecracker microVM isolation.
 * Refuses with a plain-language explanation whenever Linux, /dev/kvm,
 * firecracker, or jailer is missing, and never silently falls back to native.
 */
export function detectFirecrackerBackend(
  host: ZelavisBackendHostProbes,
): Promise<ZelavisDeploymentBackendDetection> {
  return present(Effect.gen(function* (): Effect.fn.Return<ZelavisDeploymentBackendDetection, IntegrationFailure> {
    const checkedAt = new Date().toISOString();
    if (host.platform !== "linux") {
      return {
        state: "unavailable",
        installed: false,
        healthy: false,
        checkedAt,
        details: {
          platform: host.platform,
          kvmAvailable: false,
          firecrackerInstalled: false,
          jailerInstalled: false,
        },
        error: `Firecracker microVM isolation requires Linux with KVM (/dev/kvm); this host is "${host.platform}". Zelavis will not fall back to native execution.`,
      };
    }

    const [kvmAvailable, firecrackerProbe, jailerProbe] = yield* Effect.all([
      integrationValue(host.pathExists("/dev/kvm")),
      integrationValue(host.runProbeCommand("firecracker", ["--version"])),
      integrationValue(host.runProbeCommand("jailer", ["--version"])),
    ], { concurrency: 3 });

    const firecrackerInstalled = !firecrackerProbe.missing && !firecrackerProbe.timedOut && firecrackerProbe.code === 0;
    const jailerInstalled = !jailerProbe.missing && !jailerProbe.timedOut && jailerProbe.code === 0;
    const details = {
      platform: host.platform,
      kvmAvailable,
      firecrackerInstalled,
      jailerInstalled,
    };

    if (!kvmAvailable) {
      return {
        state: "unavailable",
        installed: firecrackerInstalled && jailerInstalled,
        healthy: false,
        checkedAt,
        details,
        error: "KVM virtualization (/dev/kvm) is unavailable on this host; Firecracker microVM isolation cannot run and Zelavis will not fall back to native execution.",
      };
    }
    if (!firecrackerInstalled) {
      return {
        state: "unavailable",
        installed: false,
        healthy: false,
        checkedAt,
        details,
        error: firecrackerProbe.timedOut
          ? "Firecracker version probe timed out."
          : "Firecracker binary was not found on this host.",
      };
    }
    if (!jailerInstalled) {
      return {
        state: "degraded",
        installed: true,
        healthy: false,
        checkedAt,
        details,
        error: "Firecracker jailer binary is missing; enforcing microVM confinement requires jailer.",
      };
    }

    const version = parseVersionToken(firecrackerProbe.stdout);
    return {
      state: "ready",
      installed: true,
      healthy: true,
      ...(version ? { version } : {}),
      checkedAt,
      details,
    };
  }));
}

/** Firecracker / microVM backend adapter (supports optional Docker-in-microVM workloads). */
export function createFirecrackerDeploymentBackend(options: {
  readonly host: ZelavisBackendHostProbes;
  readonly projectRuntime?: ZelavisProjectRuntimeDriver;
}): ZelavisDeploymentBackendAdapter {
  return Object.freeze({
    id: "firecracker",
    title: "Firecracker microVM",
    ...(options.projectRuntime ? { projectRuntime: options.projectRuntime } : {}),
    capabilities: Object.freeze({
      isolationBoundary: "microvm" as const,
      filesystemIsolation: "available" as const,
      processIsolation: "available" as const,
      networkIsolation: "available" as const,
      resourceControls: Object.freeze({
        cpu: "available" as const,
        memory: "available" as const,
        pids: "available" as const,
        disk: "available" as const,
      }),
      exec: "available" as const,
      persistentStorage: "available" as const,
      snapshots: "available" as const,
      images: "available" as const,
      description:
        "Hardware-virtualized microVM isolation using Firecracker, jailer confinement, seccomp level 2, protected API sockets, and host-operation TAP/netns networking. Explicitly refused without fallback when /dev/kvm or jailer is unavailable.",
    }),
    detect: () => detectFirecrackerBackend(options.host),
  });
}
