import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { chmod, mkdir, readdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { homedir, tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { promisify } from "node:util";
import { fileURLToPath } from "node:url";
import { Effect } from "effect";
import { evaluate, integration, IntegrationFailure, present } from "../../core/runtime/effect-boundary.js";
import { inspectPlatformMasterSecret, type MasterSecretProvider } from "../../platform/master-secret.js";
import type { ZelavisSystemStore } from "../../system-store.js";
import { describeInstallation } from "../../cli/installation.js";
import { compareVersions, isExactVersion } from "../../updates.js";

const exec = promisify(execFile);
const KEYCHAIN_SERVICE = "com.zelavis.master-secret";
const KEY_FILE_MODE = 0o600;
const KEY_DIR_MODE = 0o700;

/** Before alpha.48, installed engines can read only the original System Store key. */
export const installedLegacyMasterSecretReader = Effect.fn("NodeMasterSecret.legacyRollback")(function* (prefix?: string) {
  const installed = describeInstallation(fileURLToPath(new URL("../../cli.js", import.meta.url)));
  const root = prefix ?? (installed.kind === "packaged" ? installed.root : undefined);
  if (!root) return false;
  return yield* integration(() => readdir(join(root, "releases"), { withFileTypes: true })).pipe(
    Effect.map(entries => entries.some(entry => entry.isDirectory() && isExactVersion(entry.name) &&
      compareVersions(entry.name, "2.0.0-alpha.48") < 0)),
    Effect.orElseSucceed(() => true),
  );
});

export interface NodeMasterSecretProviderOptions {
  readonly dataDirectory: string;
  readonly configDirectory?: string;
  readonly env?: Readonly<Record<string, string | undefined>>;
  readonly platform?: NodeJS.Platform;
  readonly homeDirectory?: string;
  /** Override Keychain probing in tests; undefined probes automatically on macOS. */
  readonly keychainAvailable?: boolean;
}

function errorCode(error: unknown): string | undefined {
  if (!error || typeof error !== "object") return undefined;
  const cause = "cause" in error ? (error as { cause?: unknown }).cause : undefined;
  if (cause && typeof cause === "object" && "code" in cause && typeof (cause as { code?: unknown }).code === "string") {
    return (cause as { code: string }).code;
  }
  if ("code" in error && typeof (error as { code?: unknown }).code === "string") {
    return (error as { code: string }).code;
  }
  return undefined;
}

function exitCodeOf(error: unknown): number | undefined {
  if (!error || typeof error !== "object") return undefined;
  const cause = "cause" in error ? (error as { cause?: unknown }).cause : error;
  if (cause && typeof cause === "object" && "code" in cause && typeof (cause as { code?: unknown }).code === "number") {
    return (cause as { code: number }).code;
  }
  return undefined;
}

function dataDirectoryKeyId(dataDirectory: string): string {
  return createHash("sha256").update(resolve(dataDirectory)).digest("hex").slice(0, 24);
}

function isTemporaryDirectory(path: string): boolean {
  const normalized = resolve(path);
  const candidates = [resolve(tmpdir()), "/tmp", "/private/tmp", "/var/folders"];
  return candidates.some((prefix) => normalized === prefix || normalized.startsWith(`${prefix}/`) || normalized.startsWith(`${prefix}\\`));
}

/** Creates a file-backed `MasterSecretProvider` storing one key in a `0600` file outside the data directory. */
export function createFileMasterSecretProvider(filePath: string): MasterSecretProvider {
  const location = resolve(filePath);
  const readKey = Effect.gen(function* (): Effect.fn.Return<string | undefined, IntegrationFailure> {
    const content = yield* integration(() => readFile(location, "utf8")).pipe(
      Effect.catch((failure) => errorCode(failure) === "ENOENT" ? Effect.succeed(undefined) : Effect.fail(failure)),
    );
    const trimmed = content?.trim();
    return trimmed ? trimmed : undefined;
  });

  const writeAtomic = (secret: string) => Effect.gen(function* (): Effect.fn.Return<void, IntegrationFailure> {
    yield* integration(() => mkdir(dirname(location), { recursive: true, mode: KEY_DIR_MODE }));
    const temporary = `${location}.tmp-${process.pid}-${Date.now()}`;
    yield* Effect.gen(function* () {
      yield* integration(() => writeFile(temporary, `${secret.trim()}\n`, { mode: KEY_FILE_MODE, flag: "wx" }));
      yield* integration(() => chmod(temporary, KEY_FILE_MODE));
      yield* integration(() => rename(temporary, location));
    }).pipe(Effect.ensuring(
      integration(() => rm(temporary, { force: true })).pipe(Effect.orElseSucceed(() => undefined)),
    ));
  });

  return {
    kind: "file",
    location,
    read: () => present(readKey),
    writeIfAbsent: (secret: string) => present(Effect.gen(function* (): Effect.fn.Return<string, IntegrationFailure> {
      yield* integration(() => mkdir(dirname(location), { recursive: true, mode: KEY_DIR_MODE }));
      const created = yield* integration(() =>
        writeFile(location, `${secret.trim()}\n`, { mode: KEY_FILE_MODE, flag: "wx" }).then(() => true),
      ).pipe(
        Effect.catch((failure) => errorCode(failure) === "EEXIST" ? Effect.succeed(false) : Effect.fail(failure)),
      );
      if (created) {
        yield* integration(() => chmod(location, KEY_FILE_MODE));
        return secret.trim();
      }
      const existing = yield* readKey;
      if (existing === undefined) {
        return yield* new IntegrationFailure(new Error(`Master secret file ${location} exists but is empty.`));
      }
      return existing;
    })),
    write: (secret: string) => present(writeAtomic(secret)),
  };
}

/** Creates a macOS login-Keychain provider via `/usr/bin/security`, with automatic file fallback if unavailable. */
function createMacOsKeychainMasterSecretProvider(
  account: string,
  fallbackFile: MasterSecretProvider,
): MasterSecretProvider {
  const location = `macos-keychain:${KEYCHAIN_SERVICE}/${account}`;

  const readKeychain = Effect.gen(function* (): Effect.fn.Return<{ available: boolean; value?: string }, IntegrationFailure> {
    return yield* integration(() =>
      exec("/usr/bin/security", ["find-generic-password", "-s", KEYCHAIN_SERVICE, "-a", account, "-w"], { timeout: 5_000 }),
    ).pipe(
      Effect.map((result) => ({ available: true, value: result.stdout.trim() || undefined })),
      Effect.catch((failure) => {
        const code = exitCodeOf(failure);
        // Exit 44 is errSecItemNotFound: Keychain is reachable, item simply does not exist yet.
        if (code === 44) return Effect.succeed({ available: true, value: undefined });
        // Keychain locked, headless SSH session, or unavailable: fall back to owner-only config file.
        return Effect.succeed({ available: false, value: undefined });
      }),
    );
  });

  const writeKeychain = (secret: string, update: boolean) => Effect.gen(function* (): Effect.fn.Return<boolean, IntegrationFailure> {
    const args = [
      "add-generic-password",
      "-s", KEYCHAIN_SERVICE,
      "-a", account,
      "-w", secret.trim(),
      ...(update ? ["-U"] : []),
    ];
    return yield* integration(() => exec("/usr/bin/security", args, { timeout: 5_000 })).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    );
  });

  return {
    kind: "keychain",
    location,
    read: () => present(Effect.gen(function* (): Effect.fn.Return<string | undefined, IntegrationFailure> {
      const result = yield* readKeychain;
      if (result.available && result.value !== undefined) return result.value;
      return yield* integration(() => fallbackFile.read());
    })),
    writeIfAbsent: (secret: string) => present(Effect.gen(function* (): Effect.fn.Return<string, IntegrationFailure> {
      const existing = yield* readKeychain;
      if (existing.available) {
        if (existing.value !== undefined) return existing.value;
        const stored = yield* writeKeychain(secret, false);
        if (stored) return secret.trim();
        const raced = yield* readKeychain;
        if (raced.available && raced.value !== undefined) return raced.value;
      }
      return yield* integration(() => fallbackFile.writeIfAbsent(secret));
    })),
    write: (secret: string) => present(Effect.gen(function* (): Effect.fn.Return<void, IntegrationFailure> {
      const stored = yield* writeKeychain(secret, true);
      if (!stored) {
        yield* integration(() => fallbackFile.write(secret));
      }
    })),
  };
}

/** Creates a Windows DPAPI-protected provider (CurrentUser scope, no admin privileges required). */
function createWindowsDpapiMasterSecretProvider(filePath: string): MasterSecretProvider {
  const location = resolve(filePath);
  const runPowerShell = (script: string, envExtra: Record<string, string>) =>
    integration(() =>
      exec(
        "powershell.exe",
        ["-NoProfile", "-NonInteractive", "-Command", script],
        { timeout: 10_000, env: { ...process.env, ...envExtra } },
      ),
    );

  const protect = (secret: string) =>
    runPowerShell(
      "Add-Type -AssemblyName System.Security; $b=[Text.Encoding]::UTF8.GetBytes($env:ZELAVIS_DPAPI_IN); [Convert]::ToBase64String([System.Security.Cryptography.ProtectedData]::Protect($b,$null,[System.Security.Cryptography.DataProtectionScope]::CurrentUser))",
      { ZELAVIS_DPAPI_IN: secret.trim() },
    ).pipe(Effect.map((result) => result.stdout.trim()));

  const unprotect = (encoded: string) =>
    runPowerShell(
      "Add-Type -AssemblyName System.Security; $b=[Convert]::FromBase64String($env:ZELAVIS_DPAPI_IN); [Text.Encoding]::UTF8.GetString([System.Security.Cryptography.ProtectedData]::Unprotect($b,$null,[System.Security.Cryptography.DataProtectionScope]::CurrentUser))",
      { ZELAVIS_DPAPI_IN: encoded.trim() },
    ).pipe(Effect.map((result) => result.stdout.trim()));

  const readDpapi = Effect.gen(function* (): Effect.fn.Return<string | undefined, IntegrationFailure> {
    const encoded = yield* integration(() => readFile(location, "utf8")).pipe(
      Effect.catch((failure) => errorCode(failure) === "ENOENT" ? Effect.succeed(undefined) : Effect.fail(failure)),
    );
    if (!encoded?.trim()) return undefined;
    const decoded = yield* unprotect(encoded);
    return decoded || undefined;
  });

  return {
    kind: "dpapi",
    location,
    read: () => present(readDpapi),
    writeIfAbsent: (secret: string) => present(Effect.gen(function* (): Effect.fn.Return<string, IntegrationFailure> {
      yield* integration(() => mkdir(dirname(location), { recursive: true }));
      const protectedText = yield* protect(secret);
      const created = yield* integration(() =>
        writeFile(location, `${protectedText}\n`, { flag: "wx" }).then(() => true),
      ).pipe(
        Effect.catch((failure) => errorCode(failure) === "EEXIST" ? Effect.succeed(false) : Effect.fail(failure)),
      );
      if (created) return secret.trim();
      const existing = yield* readDpapi;
      if (existing === undefined) {
        return yield* new IntegrationFailure(new Error(`DPAPI master secret file ${location} exists but could not be read.`));
      }
      return existing;
    })),
    write: (secret: string) => present(Effect.gen(function* (): Effect.fn.Return<void, IntegrationFailure> {
      yield* integration(() => mkdir(dirname(location), { recursive: true }));
      const protectedText = yield* protect(secret);
      const temporary = `${location}.tmp-${process.pid}-${Date.now()}`;
      yield* Effect.gen(function* () {
        yield* integration(() => writeFile(temporary, `${protectedText}\n`, { flag: "wx" }));
        yield* integration(() => rename(temporary, location));
      }).pipe(Effect.ensuring(
        integration(() => rm(temporary, { force: true })).pipe(Effect.orElseSucceed(() => undefined)),
      ));
    })),
  };
}

/**
 * Selects the zero-config OS-native master-secret provider for a Node host:
 * 1. Explicit `ZELAVIS_MASTER_SECRET` environment variable (optional override).
 * 2. Installed `configDirectory/master.key` (mode 0600, outside the data directory).
 * 3. macOS: login Keychain (falling back to owner-only config file); temp dirs use file custody.
 * 4. Windows: DPAPI-protected file under `%LOCALAPPDATA%\zelavis\keys\`.
 * 5. Linux / Unix user & dev: owner-only 0600 file under `${XDG_CONFIG_HOME:-~/.config}/zelavis/keys/`.
 */
export function createNodeMasterSecretProvider(
  options: NodeMasterSecretProviderOptions,
): MasterSecretProvider {
  const env = options.env ?? process.env;
  const platform = options.platform ?? process.platform;
  const home = options.homeDirectory ?? homedir();

  const envSecret = env.ZELAVIS_MASTER_SECRET?.trim();
  if (envSecret) {
    return {
      kind: "env",
      location: "env:ZELAVIS_MASTER_SECRET",
      read: () => present(Effect.succeed(envSecret)),
      writeIfAbsent: () => present(Effect.succeed(envSecret)),
      write: () => present(evaluate(() => {
        throw new Error("Cannot write to ZELAVIS_MASTER_SECRET environment variable. Update the environment variable or unset it to use OS custody.");
      })),
    };
  }

  if (options.configDirectory) {
    return createFileMasterSecretProvider(join(options.configDirectory, "master.key"));
  }

  const keyId = dataDirectoryKeyId(options.dataDirectory);

  if (platform === "win32") {
    const base = env.LOCALAPPDATA?.trim() || join(home, "AppData", "Local");
    return createWindowsDpapiMasterSecretProvider(join(base, "zelavis", "keys", `${keyId}.key.dpapi`));
  }

  const tempDir = isTemporaryDirectory(options.dataDirectory);
  const configBase = tempDir
    ? join(tmpdir(), "zelavis-keys")
    : join(env.XDG_CONFIG_HOME?.trim() || join(home, ".config"), "zelavis", "keys");
  const fileProvider = createFileMasterSecretProvider(join(configBase, `${keyId}.key`));

  if (
    platform === "darwin"
    && !tempDir
    && options.keychainAvailable !== false
    && env.ZELAVIS_MASTER_SECRET_PROVIDER !== "file"
    && env.CI !== "true"
  ) {
    return createMacOsKeychainMasterSecretProvider(keyId, fileProvider);
  }

  return fileProvider;
}

/** Older persistent hosts hand over without the installation's config directory. */
export const selectNodeMasterSecretProvider = Effect.fn("NodeMasterSecret.selectCustody")(function* (
  store: ZelavisSystemStore,
  options: NodeMasterSecretProviderOptions,
) {
  const configured = createNodeMasterSecretProvider(options);
  if (!options.configDirectory || configured.kind === "env") return configured;

  const recorded = yield* integration(() => inspectPlatformMasterSecret(store));
  const expected = recorded.expectedFingerprint ?? recorded.fingerprint;
  if (expected === undefined) return configured;

  const primary = yield* integration(() => inspectPlatformMasterSecret(undefined, configured));
  if (primary.fingerprint === expected) return configured;

  const serviceAccount = createNodeMasterSecretProvider({ ...options, configDirectory: undefined });
  const previous = yield* integration(() => inspectPlatformMasterSecret(undefined, serviceAccount));
  if (previous.fingerprint === expected) return serviceAccount;

  // An old system install has no provisioned key and its config directory is root-owned.
  if (recorded.expectedFingerprint === undefined && !primary.present && !previous.present) return serviceAccount;
  return configured;
});
