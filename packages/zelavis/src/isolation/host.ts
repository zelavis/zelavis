/**
 * Read-only host probes Zelavis Isolation uses for detection.
 *
 * Capability detection and policy stay runtime-neutral. The concrete
 * filesystem and command access belongs to a runtime adapter
 * (`src/adapters/runtime/_node-isolation-host.ts` for Node) that supplies these. A probe
 * reports what it observed and never installs, configures or elevates.
 */
export interface ZelavisIsolationHostProbes {
  /** Host operating system as the runtime reports it (`linux`, `darwin`, `win32`). */
  readonly platform: string;
  pathExists(path: string): Promise<boolean>;
  /** Resolves `undefined` when the file cannot be read. */
  readTextFile(path: string): Promise<string | undefined>;
  /** Runs a fixed read-only probe without a shell, stdin, or unbounded output. */
  runProbeCommand(
    executable: string,
    args: readonly string[],
  ): Promise<ZelavisIsolationProbeCommandResult>;
}

export interface ZelavisIsolationProbeCommandResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
  /** The executable was not found. */
  readonly missing: boolean;
  readonly timedOut: boolean;
}
