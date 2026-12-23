import { chmod, mkdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { Effect } from "effect";
import { acquireLocalDataOwnership } from "../adapters/runtime/_local-ownership.js";
import { createNodeMasterSecretProvider, installedLegacyMasterSecretReader } from "../adapters/storage/_node-master-secret.js";
import { createLocalSqliteSystemStore } from "../adapters/storage/_sqlite-system-store.js";
import { evaluate, integration, IntegrationFailure, present } from "../core/runtime/effect-boundary.js";
import { AUTH_TENANT_ID } from "../db/naming.js";
import { openNodeDatabase, type OpenNodeDatabase } from "../db/node-host.js";
import {
  attachMasterSecretProvider,
  createMasterSecretRecoveryPayload,
  inspectPlatformMasterSecret,
  MasterSecretCustodyError,
  masterSecretFingerprint,
  parseMasterSecretRecoveryPayload,
  rotatePlatformMasterSecret,
} from "../platform/master-secret.js";
import { resolveCliDataDirectory } from "./data-directory.js";

const USAGE = [
  "Usage:",
  "  zelavis master-secret status [--data-dir <dir>] [--config-dir <dir>] [--json]",
  "  zelavis master-secret export-recovery --output <file> [--data-dir <dir>] [--config-dir <dir>]",
  "  zelavis master-secret restore --from <file> [--data-dir <dir>] [--config-dir <dir>]",
  "  zelavis master-secret rotate [--output <recovery-file>] [--data-dir <dir>] [--config-dir <dir>] [--json]",
  "",
  "Host-local master-secret custody commands (no HTTP endpoint).",
].join("\n");

interface ParsedMasterSecretArgs {
  readonly subcommand?: string;
  readonly dataDirectory?: string;
  readonly configDirectory?: string;
  readonly output?: string;
  readonly from?: string;
  readonly json: boolean;
  readonly help: boolean;
}

function parseMasterSecretArgs(args: readonly string[]): ParsedMasterSecretArgs {
  let subcommand: string | undefined;
  let dataDirectory: string | undefined;
  let configDirectory: string | undefined;
  let output: string | undefined;
  let from: string | undefined;
  let json = false;
  let help = false;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--help" || arg === "-h") { help = true; continue; }
    if (arg === "--json") { json = true; continue; }
    if (arg === "--data-dir") {
      dataDirectory = args[++i];
      if (!dataDirectory) throw new Error("--data-dir requires a path.");
      continue;
    }
    if (arg === "--config-dir") {
      configDirectory = args[++i];
      if (!configDirectory) throw new Error("--config-dir requires a path.");
      continue;
    }
    if (arg === "--output") {
      output = args[++i];
      if (!output) throw new Error("--output requires a file path.");
      continue;
    }
    if (arg === "--from") {
      from = args[++i];
      if (!from) throw new Error("--from requires a file path.");
      continue;
    }
    if (!arg.startsWith("-") && !subcommand) {
      subcommand = arg;
      continue;
    }
    throw new Error(`Unknown master-secret option: ${arg}`);
  }

  return { subcommand, dataDirectory, configDirectory, output, from, json, help };
}

export function runMasterSecretCommand(args: readonly string[]): Promise<void> {
  return present(Effect.gen(function* (): Effect.fn.Return<void, IntegrationFailure> {
    const parsed = yield* evaluate(() => parseMasterSecretArgs(args));
    if (parsed.help || !parsed.subcommand) {
      console.log(USAGE);
      return;
    }

    const dataDirectory = resolveCliDataDirectory(parsed.dataDirectory);
    const configDirectory = parsed.configDirectory ? resolve(parsed.configDirectory) : undefined;
    const provider = createNodeMasterSecretProvider({
      dataDirectory,
      ...(configDirectory ? { configDirectory } : {}),
    });
    const storeFile = join(dataDirectory, "system", "zelavis.sqlite");

    const openStoreIfPresent = Effect.gen(function* () {
      const exists = yield* integration(() => readFile(storeFile).then(() => true)).pipe(
        Effect.orElseSucceed(() => false),
      );
      return exists ? createLocalSqliteSystemStore({ filename: storeFile }) : undefined;
    });

    if (parsed.subcommand === "status") {
      const store = yield* openStoreIfPresent;
      const status = yield* Effect.gen(function* () {
        return yield* integration(() => inspectPlatformMasterSecret(store, provider));
      }).pipe(Effect.ensuring(integration(() => Promise.resolve(store?.close?.())).pipe(Effect.orElseSucceed(() => undefined))));

      if (parsed.json) {
        console.log(JSON.stringify(status, null, 2));
        return;
      }
      console.log([
        `Master secret custody: ${status.kind}`,
        `Location: ${status.location}`,
        `Present: ${status.present ? "yes" : "no"}`,
        ...(status.fingerprint ? [`Fingerprint: ${status.fingerprint}`] : []),
        ...(status.expectedFingerprint ? [`Expected fingerprint: ${status.expectedFingerprint}`] : []),
        ...(status.matchesExpected !== undefined ? [`Matches store: ${status.matchesExpected ? "yes" : "NO"}`] : []),
        ...(status.legacyInStore ? ["Legacy in-store secret: present"] : []),
      ].join("\n"));
      if (status.matchesExpected === false || (status.expectedFingerprint && !status.present)) {
        process.exitCode = 1;
      }
      return;
    }

    if (parsed.subcommand === "export-recovery") {
      if (!parsed.output) {
        return yield* new IntegrationFailure(new Error("export-recovery requires --output <file>."));
      }
      const secret = yield* integration(() => provider.read());
      if (!secret) {
        return yield* new IntegrationFailure(new MasterSecretCustodyError(
          "MISSING",
          `No master secret found in ${provider.kind} custody (${provider.location}). Start Zelavis once or restore a recovery file first.`,
          { location: provider.location },
        ));
      }
      const payload = yield* integration(() => createMasterSecretRecoveryPayload(secret));
      const outputPath = resolve(parsed.output);
      const temporary = `${outputPath}.tmp-${process.pid}-${Date.now()}`;
      yield* integration(() => mkdir(dirname(outputPath), { recursive: true }));
      yield* Effect.gen(function* () {
        yield* integration(() => writeFile(temporary, `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600, flag: "wx" }));
        yield* integration(() => chmod(temporary, 0o600));
        yield* integration(() => rename(temporary, outputPath));
      }).pipe(Effect.ensuring(
        integration(() => rm(temporary, { force: true })).pipe(Effect.orElseSucceed(() => undefined)),
      ));
      console.log(`Recovery file written to ${outputPath} (mode 0600, fingerprint ${payload.fingerprint.slice(0, 12)}…).`);
      console.log("Store this file separately from your data backups — anyone with both can decrypt your Platform secrets.");
      return;
    }

    if (parsed.subcommand === "restore") {
      if (!parsed.from) {
        return yield* new IntegrationFailure(new Error("restore requires --from <file>."));
      }
      const sourcePath = resolve(parsed.from);
      const raw = yield* integration(() => readFile(sourcePath, "utf8"));
      const payload = yield* integration(() => parseMasterSecretRecoveryPayload(raw));
      const store = yield* openStoreIfPresent;
      yield* Effect.gen(function* () {
        if (store) {
          const expected = yield* integration(() => store.get("platform", "master-secret-fingerprint"));
          if (typeof expected?.value === "string" && expected.value !== payload.fingerprint) {
            return yield* new IntegrationFailure(new MasterSecretCustodyError(
              "MISMATCH",
              `Recovery file fingerprint (${payload.fingerprint.slice(0, 12)}…) does not match this data directory's expected fingerprint (${expected.value.slice(0, 12)}…). Refusing to overwrite custody.`,
              { location: provider.location, expectedFingerprint: expected.value, actualFingerprint: payload.fingerprint },
            ));
          }
        }
        yield* integration(() => provider.write(payload.secret));
        const verify = yield* integration(() => provider.read());
        if (!verify || (yield* integration(() => masterSecretFingerprint(verify))) !== payload.fingerprint) {
          return yield* new IntegrationFailure(new Error(`Master secret could not be verified after writing to ${provider.location}.`));
        }
      }).pipe(Effect.ensuring(integration(() => Promise.resolve(store?.close?.())).pipe(Effect.orElseSucceed(() => undefined))));
      console.log(`Master secret restored into ${provider.kind} custody (${provider.location}, fingerprint ${payload.fingerprint.slice(0, 12)}…).`);
      return;
    }

    if (parsed.subcommand === "rotate") {
      const store = yield* openStoreIfPresent;
      if (!store) {
        return yield* new IntegrationFailure(new Error(`No Platform System Store found at ${storeFile}.`));
      }
      const lease = yield* integration(() => acquireLocalDataOwnership(dataDirectory, "maintenance"));
      attachMasterSecretProvider(store, provider, yield* installedLegacyMasterSecretReader());
      let identityDb: OpenNodeDatabase | undefined;
      yield* Effect.gen(function* () {
        const identityShardsDir = join(dataDirectory, "identity-database", "shards");
        const hasIdentity = yield* integration(() => stat(identityShardsDir).then((s) => s.isDirectory())).pipe(
          Effect.orElseSucceed(() => false),
        );
        if (hasIdentity) {
          identityDb = yield* integration(() => openNodeDatabase({
            directory: identityShardsDir,
            nodeId: "local",
            shards: ["identity-0"],
            backups: false,
          }));
        }
        const rotated = yield* integration(() => rotatePlatformMasterSecret({
          store,
          provider,
          ...(identityDb ? { authTenant: identityDb.database.forTenant(AUTH_TENANT_ID) } : {}),
        }));
        if (parsed.output) {
          const freshSecret = yield* integration(() => provider.read());
          if (!freshSecret) {
            return yield* new IntegrationFailure(new Error("Rotated master secret could not be read back for recovery export."));
          }
          const payload = yield* integration(() => createMasterSecretRecoveryPayload(freshSecret));
          const outputPath = resolve(parsed.output);
          const temporary = `${outputPath}.tmp-${process.pid}-${Date.now()}`;
          yield* integration(() => mkdir(dirname(outputPath), { recursive: true }));
          yield* Effect.gen(function* () {
            yield* integration(() => writeFile(temporary, `${JSON.stringify(payload, null, 2)}\n`, { mode: 0o600, flag: "wx" }));
            yield* integration(() => chmod(temporary, 0o600));
            yield* integration(() => rename(temporary, outputPath));
          }).pipe(Effect.ensuring(
            integration(() => rm(temporary, { force: true })).pipe(Effect.orElseSucceed(() => undefined)),
          ));
        }
        if (parsed.json) {
          console.log(JSON.stringify(rotated, null, 2));
        } else {
          console.log([
            `Master secret rotated in ${provider.kind} custody (${provider.location}).`,
            `Previous fingerprint: ${rotated.previousFingerprint.slice(0, 12)}…`,
            `New fingerprint:      ${rotated.fingerprint.slice(0, 12)}…`,
            `Re-encrypted records: ${rotated.rotatedStoreRecords} System Store, ${rotated.rotatedAuthRecords} Auth`,
            ...(parsed.output ? [`Recovery file saved:  ${resolve(parsed.output)} (mode 0600)`] : []),
          ].join("\n"));
        }
      }).pipe(
        Effect.ensuring(
          integration(() => Promise.resolve(identityDb?.close())).pipe(
            Effect.orElseSucceed(() => undefined),
            Effect.ensuring(integration(() => Promise.resolve(store.close?.())).pipe(Effect.orElseSucceed(() => undefined))),
            Effect.ensuring(integration(() => lease.release()).pipe(Effect.orElseSucceed(() => undefined))),
          ),
        ),
      );
      return;
    }

    return yield* new IntegrationFailure(new Error(`Unknown master-secret subcommand: ${parsed.subcommand}\n\n${USAGE}`));
  }));
}
