export * from "./registry.js";
export * from "./host.js";
export * from "./native/index.js";
export * from "./docker/index.js";
export * from "./firecracker/index.js";
export * from "./isolation.js";

import { detectDockerEngine, CONTAINER_CAPABILITIES } from "./docker/index.js";
import { capabilitiesForNativeIsolationMode, detectNativeIsolation } from "./native/index.js";
import type { ZelavisIsolationHost, ZelavisIsolationDetection } from "./registry.js";
import type { ZelavisProjectRuntimeDriver } from "../project.js";

export function createIsolationHost(options: Parameters<typeof detectNativeIsolation>[0] & {
  readonly httpRuntime?: ZelavisProjectRuntimeDriver;
  readonly remoteHttpReplicas?: boolean;
  readonly sampleReplicaLoad?: ZelavisIsolationHost["sampleReplicaLoad"];
  readonly dockerRuntime?: ZelavisProjectRuntimeDriver;
  readonly storage?: ZelavisIsolationHost["storage"];
  readonly dockerProbe?: () => Promise<ZelavisIsolationDetection>;
  readonly engineVersion?: string;
}): ZelavisIsolationHost {
  return {
    remoteHttpReplicas: options.remoteHttpReplicas,
    sampleReplicaLoad: options.sampleReplicaLoad,
    drivers: Object.freeze({ http: options.httpRuntime, process: options.projectRuntime, "hardened-os": options.hardenedProjectRuntime,
      microvm: options.microVmProjectRuntime, container: options.dockerRuntime }),
    storage: options.storage,
    detect: () => detectNativeIsolation(options),
    docker: options.dockerProbe ?? (() => detectDockerEngine(options.host)),
    supports(mode, target, version, owner) {
      if (target.kind === "zelavis") {
        if (mode === "process") return true;
        if (mode === "container") return false;
        if (owner || (version !== undefined && version !== options.engineVersion)) return false;
        const qualification = mode === "microvm" ? options.microVmQualification : options.hardenedQualification;
        return qualification?.supports(target) === true;
      }
      const recipe = target.recipe;
      if (mode === "process") return recipe.install?.driver !== "oci";
      if (mode === "container") return !owner && !version && recipe.install?.driver === "oci" && !recipe.managed;
      if (owner || (version !== undefined && version !== options.engineVersion)) return false;
      const qualification = mode === "microvm" ? options.microVmQualification : options.hardenedQualification;
      return qualification?.supports(target) === true;
    },
    capabilities: mode => mode === "container" ? CONTAINER_CAPABILITIES : capabilitiesForNativeIsolationMode(mode)!,
  };
}
