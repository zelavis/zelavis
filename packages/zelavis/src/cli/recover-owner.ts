import { stat } from "node:fs/promises";
import { join, resolve } from "node:path";
import { Effect } from "effect";
import { acquireLocalDataOwnership } from "../adapters/runtime/_local-ownership.js";
import { createNodeMasterSecretProvider, installedLegacyMasterSecretReader } from "../adapters/storage/_node-master-secret.js";
import { createLocalSqliteSystemStore } from "../adapters/storage/_sqlite-system-store.js";
import {
  recoverPlatformOwner,
  type RecoverPlatformOwnerResult,
} from "../auth/bootstrap/recover.js";
import { createAuth } from "../auth/create-auth.js";
import { systemStoreIdentitySource } from "../auth/import/sources.js";
import { evaluate, integration, IntegrationFailure, present } from "../core/runtime/effect-boundary.js";
import { AUTH_TENANT_ID } from "../db/naming.js";
import { openNodeDatabase, type OpenNodeDatabase } from "../db/node-host.js";
import { attachMasterSecretProvider, loadPlatformMasterSecret } from "../platform/master-secret.js";
import { resolveCliDataDirectory } from "./data-directory.js";
import { promptSecret, readAllStdin } from "./prompt.js";

const USAGE = [
  "Usage:",
  "  zelavis recover-owner [--username <username>] [--reset-mfa] [--password-stdin] [--data-dir <dir>] [--config-dir <dir>] [--json]",
  "",
  "Host-local Platform owner recovery when email delivery is unavailable.",
  "Requires the Platform to be stopped. Never pass --password on the command line;",
  "enter the new password interactively (echo off) or pipe it via --password-stdin.",
].join("\n");

interface ParsedRecoverOwnerArgs {
  readonly username?: string;
  readonly resetMfa: boolean;
  readonly passwordStdin: boolean;
  readonly dataDirectory?: string;
  readonly configDirectory?: string;
  readonly json: boolean;
  readonly help: boolean;
}

function parseRecoverOwnerArgs(args: readonly string[]): ParsedRecoverOwnerArgs {
  let username: string | undefined;
  let resetMfa = false;
  let passwordStdin = false;
  let dataDirectory: string | undefined;
  let configDirectory: string | undefined;
  let json = false;
  let help = false;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg === "--help" || arg === "-h") { help = true; continue; }
    if (arg === "--json") { json = true; continue; }
    if (arg === "--reset-mfa") { resetMfa = true; continue; }
    if (arg === "--password-stdin") { passwordStdin = true; continue; }
    if (arg === "--password" || arg.startsWith("--password=")) {
      throw new Error(
        "Refusing --password on the command line (command-line arguments leak into shell history and the process list). Use the interactive prompt or --password-stdin.",
      );
    }
    if (arg === "--username") {
      username = args[++i];
      if (!username) throw new Error("--username requires a value.");
      continue;
    }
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
    throw new Error(`Unknown recover-owner option: ${arg}`);
  }

  return { username, resetMfa, passwordStdin, dataDirectory, configDirectory, json, help };
}

function describeFailure(result: Exclude<RecoverPlatformOwnerResult, { readonly ok: true }>): string {
  switch (result.code) {
    case "bootstrap_required":
      return "This Platform has no owner yet (bootstrap is still open). Create the first owner with `zelavis setup` or `zelavis bootstrap`.";
    case "owner_account_missing":
      return "The recorded bootstrap owner account is missing from the identity database.";
    case "username_required":
      return "The owner account has no username recorded; pass `--username <username>` to assign one during recovery.";
    case "username_taken":
      return "That username is already assigned to another account.";
    case "invalid_username":
      return `Invalid username (${result.userError.error}).`;
    case "invalid_password":
      if (result.userError.error === "PASSWORD_TOO_SHORT") {
        return `New password must be at least ${result.userError.minimumLength} characters.`;
      }
      if (result.userError.error === "PASSWORD_TOO_LONG") {
        return `New password must be at most ${result.userError.maximumLength} characters.`;
      }
      if (result.userError.error === "PASSWORD_HAS_SURROUNDING_WHITESPACE") {
        return "New password must not start or end with whitespace.";
      }
      return "New password is too common; choose a stronger password.";
  }
}

export interface RecoverOwnerCommandIO {
  readonly input?: NodeJS.ReadableStream & { isTTY?: boolean };
  readonly output?: NodeJS.WriteStream;
}

export function runRecoverOwnerCommand(
  args: readonly string[],
  io: RecoverOwnerCommandIO = {},
): Promise<void> {
  return present(Effect.gen(function* (): Effect.fn.Return<void, IntegrationFailure> {
    const parsed = yield* evaluate(() => parseRecoverOwnerArgs(args));
    if (parsed.help) {
      console.log(USAGE);
      return;
    }

    const password = parsed.passwordStdin
      ? yield* integration(() => readAllStdin(io.input))
      : yield* Effect.gen(function* () {
          const first = yield* integration(() => promptSecret("New owner password: ", io));
          const confirm = yield* integration(() => promptSecret("Confirm new owner password: ", io));
          if (first !== confirm) {
            return yield* new IntegrationFailure(new Error("Passwords do not match."));
          }
          return first;
        });

    if (!password) {
      return yield* new IntegrationFailure(new Error("A replacement password is required."));
    }

    const dataDirectory = resolveCliDataDirectory(parsed.dataDirectory);
    const configDirectory = parsed.configDirectory ? resolve(parsed.configDirectory) : undefined;
    const identityShardsDir = join(dataDirectory, "identity-database", "shards");
    const storeFile = join(dataDirectory, "system", "zelavis.sqlite");

    const hasStore = yield* integration(() => stat(storeFile).then((s) => s.isFile())).pipe(
      Effect.orElseSucceed(() => false),
    );
    if (!hasStore) {
      return yield* new IntegrationFailure(new Error(`No Platform System Store found at ${storeFile}.`));
    }

    const lease = yield* integration(() => acquireLocalDataOwnership(dataDirectory, "maintenance"));
    const store = createLocalSqliteSystemStore({ filename: storeFile });
    const provider = createNodeMasterSecretProvider({
      dataDirectory,
      ...(configDirectory ? { configDirectory } : {}),
    });
    // Recovery must not cost the installation its way back: an installed release before alpha.48 reads only the in-store key.
    attachMasterSecretProvider(store, provider, yield* installedLegacyMasterSecretReader());
    let identityDb: OpenNodeDatabase | undefined;

    yield* Effect.gen(function* () {
      const masterSecret = yield* integration(() => loadPlatformMasterSecret(store, provider));
      identityDb = yield* integration(() => openNodeDatabase({
        directory: identityShardsDir,
        nodeId: "local",
        shards: ["identity-0"],
        backups: false,
      }));
      const auth = yield* createAuth({
        tenant: identityDb.database.forTenant(AUTH_TENANT_ID),
        masterSecret,
        role: "platform",
        importFrom: systemStoreIdentitySource(store),
      }).pipe(Effect.mapError((cause) => new IntegrationFailure(cause)));
      const running = yield* auth.start().pipe(Effect.mapError((cause) => new IntegrationFailure(cause)));
      const outcome = yield* Effect.gen(function* () {
        yield* running.waitForImport.pipe(Effect.mapError((cause) => new IntegrationFailure(cause)));
        return yield* recoverPlatformOwner(auth.runtime, {
          password,
          ...(parsed.username !== undefined ? { username: parsed.username } : {}),
          resetMfa: parsed.resetMfa,
        }).pipe(Effect.mapError((cause) => new IntegrationFailure(cause)));
      }).pipe(Effect.ensuring(running.stop()));

      if (!outcome.ok) {
        return yield* new IntegrationFailure(new Error(describeFailure(outcome)));
      }

      if (parsed.json) {
        console.log(JSON.stringify({
          status: "recovered",
          accountId: outcome.accountId,
          username: outcome.username,
          revokedSessions: outcome.revokedSessions,
          mfaReset: outcome.mfaReset,
          removedMfaSecrets: outcome.removedMfaSecrets,
        }, null, 2));
        return;
      }

      console.log([
        `Platform owner recovered (account ${outcome.accountId}, username "${outcome.username}").`,
        `Revoked sessions: ${outcome.revokedSessions}`,
        ...(outcome.mfaReset ? [`MFA reset: removed ${outcome.removedMfaSecrets} authenticator(s) and backup codes`] : []),
        "Bootstrap remains closed. Start Zelavis and sign in with the new password.",
      ].join("\n"));
    }).pipe(
      Effect.ensuring(
        integration(() => Promise.resolve(identityDb?.close())).pipe(
          Effect.orElseSucceed(() => undefined),
          Effect.ensuring(integration(() => Promise.resolve(store.close?.())).pipe(Effect.orElseSucceed(() => undefined))),
          Effect.ensuring(integration(() => lease.release()).pipe(Effect.orElseSucceed(() => undefined))),
        ),
      ),
    );
  }));
}
