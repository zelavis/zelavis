export * from "./registry.js";
export * from "./host.js";
export * from "./native/index.js";
export * from "./docker/index.js";
export * from "./firecracker/index.js";
export * from "./isolation.js";
export * from "./migration.js";

import { createDockerDeploymentBackend } from "./docker/index.js";
import { createNativeDeploymentBackend, type ZelavisMicroVmQualification, type ZelavisNativeIsolationQualification } from "./native/index.js";
import type { ZelavisBackendHostProbes } from "./host.js";
import type { ZelavisDeploymentBackendAdapter } from "./registry.js";
import type { ZelavisProjectRuntimeDriver } from "../project.js";

/**
 * The built-in deployment backend set: Zelavis Native (with optional Linux
 * Hardened OS and Firecracker microVM isolation modes when supported by the
 * host VPS) and Docker. The runtime adapter supplies the host probes, so this
 * module stays free of runtime-specific imports.
 */
export function createBuiltinDeploymentBackends(options: {
  readonly host: ZelavisBackendHostProbes;
  readonly nativeProjectRuntime?: ZelavisProjectRuntimeDriver;
  readonly nativeHardenedProjectRuntime?: ZelavisProjectRuntimeDriver;
  readonly nativeHardenedQualification?: ZelavisNativeIsolationQualification;
  readonly nativeMicroVmProjectRuntime?: ZelavisProjectRuntimeDriver;
  readonly nativeMicroVmQualification?: ZelavisMicroVmQualification;
}): readonly ZelavisDeploymentBackendAdapter[] {
  return Object.freeze([
    createNativeDeploymentBackend({
      host: options.host,
      projectRuntime: options.nativeProjectRuntime,
      hardenedProjectRuntime: options.nativeHardenedProjectRuntime,
      hardenedQualification: options.nativeHardenedQualification,
      microVmProjectRuntime: options.nativeMicroVmProjectRuntime,
      microVmQualification: options.nativeMicroVmQualification,
    }),
    createDockerDeploymentBackend({ host: options.host }),
  ]);
}
