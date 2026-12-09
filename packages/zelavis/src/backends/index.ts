export * from "./registry.js";
export * from "./host.js";
export * from "./native/index.js";
export * from "./docker/index.js";
export * from "./firecracker/index.js";
export * from "./isolation.js";
export * from "./migration.js";

import { createDockerDeploymentBackend } from "./docker/index.js";
import { createFirecrackerDeploymentBackend } from "./firecracker/index.js";
import { createNativeDeploymentBackend } from "./native/index.js";
import type { ZelavisBackendHostProbes } from "./host.js";
import type { ZelavisDeploymentBackendAdapter } from "./registry.js";
import type { ZelavisProjectRuntimeDriver } from "../project.js";

/**
 * The built-in backend adapter set. The runtime adapter supplies the host
 * probes, so this module stays free of runtime-specific imports.
 */
export function createBuiltinDeploymentBackends(options: {
  readonly host: ZelavisBackendHostProbes;
  readonly nativeProjectRuntime?: ZelavisProjectRuntimeDriver;
  readonly includeFirecracker?: boolean;
  readonly firecrackerProjectRuntime?: ZelavisProjectRuntimeDriver;
}): readonly ZelavisDeploymentBackendAdapter[] {
  return Object.freeze([
    createNativeDeploymentBackend({
      host: options.host,
      projectRuntime: options.nativeProjectRuntime,
    }),
    createDockerDeploymentBackend({ host: options.host }),
    ...(options.includeFirecracker
      ? [
          createFirecrackerDeploymentBackend({
            host: options.host,
            projectRuntime: options.firecrackerProjectRuntime,
          }),
        ]
      : []),
  ]);
}

/**
 * Full enforcing backend set including native, Docker/OCI, and Firecracker microVM.
 */
export function createEnforcingDeploymentBackends(options: {
  readonly host: ZelavisBackendHostProbes;
  readonly nativeProjectRuntime?: ZelavisProjectRuntimeDriver;
  readonly firecrackerProjectRuntime?: ZelavisProjectRuntimeDriver;
}): readonly ZelavisDeploymentBackendAdapter[] {
  return createBuiltinDeploymentBackends({
    ...options,
    includeFirecracker: true,
  });
}
