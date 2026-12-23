import type { ServiceModuleSourcePolicy } from "../../core/service/module-source.js";
import type { ZelavisServiceAcquisitionSources } from "../../platform/package-sources.js";

/**
 * Where a local host will load service code from.
 *
 * Installing a service is a code-execution-level action: `system.services.manage`
 * runs host code by design, and plugins are not sandboxed. The point of this
 * policy is to make that authority hard to *misuse* — not to pretend it is
 * bounded. Every source is therefore opt-in rather than inferred, and the safe
 * default is the one that only runs code already installed for the host.
 */
export type LocalRuntimeServiceSourcePolicy = ServiceModuleSourcePolicy & ZelavisServiceAcquisitionSources;

/** What the installer asks of an allow-list before and after fetching a package. */
export interface LocalAcquisitionGate {
  authorize(input: { name: string; version: string }): Promise<unknown>;
  verifyAcquired(input: { name: string; version: string; integrity: string }): Promise<void>;
}

export interface LocalRuntimeServiceOptions {
  directory?: string;
  /**
   * Further directories whose contents count as host-managed code.
   *
   * The services folder is one: an operator putting a package there is
   * the same deliberate act as installing one, so it is not gated behind the
   * filesystem source policy meant for arbitrary developer paths. It is still
   * an explicit list — nothing outside these roots is trusted.
   */
  managedDirectories?: readonly string[];
  sources?: LocalRuntimeServiceSourcePolicy;
  /**
   * Decides which packages may be installed from a registry. When set, an npm
   * reference must name an exact version the gate vouches for, and what arrives
   * must have the digest it vouches for, or the install is refused. The
   * marketplace allow-list is the gate a host normally supplies; without one,
   * the `sources` policy alone decides.
   */
  acquisitionGate?: LocalAcquisitionGate;
  /** Registry used when a reference does not name one. */
  defaultRegistry?: string;
  /**
   * How long a create package may run while scaffolding a frontend.
   *
   * A create package runs with no network and no ability to spawn anything, so
   * a run that has not finished is stuck rather than slow.
   */
  scaffoldTimeoutMs?: number;
}
