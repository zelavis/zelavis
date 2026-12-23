import { Effect } from "effect";
import { integrationValue, present, type IntegrationFailure } from "../../core/runtime/effect-boundary.js";
import type { ZelavisIsolationHostProbes } from "../host.js";
import type {
  ZelavisIsolationCapabilities,
  ZelavisIsolationDetection,
} from "../registry.js";

function parseVersionToken(stdout: string): string | undefined {
  const match = stdout.match(/\bv?(\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?)\b/);
  return match?.[1];
}

/** Read-only host diagnostics. Execution also needs a qualified Agent guest profile. */
export function detectFirecrackerMicroVm(
  host: ZelavisIsolationHostProbes,
): Promise<ZelavisIsolationDetection> {
  return present(Effect.gen(function* (): Effect.fn.Return<ZelavisIsolationDetection, IntegrationFailure> {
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
        error: `Firecracker microVM isolation requires Linux with KVM (/dev/kvm); this host is "${host.platform}".`,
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
        error: "KVM virtualization (/dev/kvm) is unavailable on this host; Firecracker microVM isolation cannot run and",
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

/** Capabilities advertised when Native runs Projects inside Firecracker microVMs. */
export const FIRECRACKER_MICROVM_CAPABILITIES: ZelavisIsolationCapabilities = Object.freeze({
  isolationBoundary: "microvm" as const,
  filesystemIsolation: "available" as const,
  processIsolation: "available" as const,
  networkIsolation: "available" as const,
  resourceControls: Object.freeze({
    cpu: "unavailable" as const,
    memory: "unavailable" as const,
    pids: "unavailable" as const,
    disk: "unavailable" as const,
  }),
  exec: "unavailable" as const,
  persistentStorage: "available" as const,
  snapshots: "unavailable" as const,
  images: "unavailable" as const,
  description:
    "Hardware-virtualized Firecracker guest with jailer confinement, default seccomp filters, and private vsock transport.",
});
