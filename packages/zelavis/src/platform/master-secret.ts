import { Effect, Schema, Semaphore } from "effect";
import { evaluate, integration, integrationValue, present, IntegrationFailure } from "../core/runtime/effect-boundary.js";
import type { Document, JsonObject } from "../db/document-model.js";
import type { TenantApi } from "../db/database.js";
import { decryptSecret, encryptSecret, type EncryptedSecret } from "../edge/acme-crypto.js";
import type { ZelavisSystemStore, ZelavisSystemStoreRecord, ZelavisSystemStoreValue } from "../system-store.js";

const NAMESPACE = "platform";
const LEGACY_KEY = "master-secret";
const FINGERPRINT_KEY = "master-secret-fingerprint";
const SECRET_HEX_PATTERN = /^[0-9a-f]{64}$/iu;
const FINGERPRINT_HEX_PATTERN = /^[0-9a-f]{64}$/u;

export type MasterSecretCustodyKind = "env" | "file" | "keychain" | "dpapi" | "store";

/**
 * Host-supplied custody boundary for the Platform's at-rest master secret.
 *
 * Implementations live in host adapters (for example `_node-master-secret.ts`)
 * so `zelavis/platform` stays runtime-neutral and free of `node:` imports.
 */
export interface MasterSecretProvider {
  readonly kind: Exclude<MasterSecretCustodyKind, "store">;
  /** Human-readable custody location (path, keychain service, or env var name). Never the secret itself. */
  readonly location: string;
  read(): Promise<string | undefined>;
  writeIfAbsent(secret: string): Promise<string>;
  write(secret: string): Promise<void>;
}

export interface MasterSecretStatus {
  readonly kind: MasterSecretCustodyKind;
  readonly location: string;
  readonly present: boolean;
  readonly fingerprint?: string;
  readonly expectedFingerprint?: string;
  readonly matchesExpected?: boolean;
  readonly legacyInStore: boolean;
}

export interface MasterSecretRecoveryFile {
  readonly schemaVersion: 1;
  readonly fingerprint: string;
  readonly secret: string;
  readonly createdAt: string;
}

const recoveryFileSchema = Schema.Struct({
  schemaVersion: Schema.Literal(1),
  fingerprint: Schema.String.check(Schema.isPattern(FINGERPRINT_HEX_PATTERN)),
  secret: Schema.String.check(Schema.isMinLength(16), Schema.isMaxLength(256)),
  createdAt: Schema.String,
});

export class MasterSecretCustodyError extends Error {
  readonly code: "MISSING" | "MISMATCH" | "INVALID";
  readonly location: string;
  readonly expectedFingerprint?: string;
  readonly actualFingerprint?: string;

  constructor(
    code: "MISSING" | "MISMATCH" | "INVALID",
    message: string,
    details: { location: string; expectedFingerprint?: string; actualFingerprint?: string },
  ) {
    super(message);
    this.name = "MasterSecretCustodyError";
    this.code = code;
    this.location = details.location;
    this.expectedFingerprint = details.expectedFingerprint;
    this.actualFingerprint = details.actualFingerprint;
  }
}

const providers = new WeakMap<ZelavisSystemStore, MasterSecretProvider>();
const legacyRollbackReaders = new WeakSet<ZelavisSystemStore>();
const permits = new WeakMap<ZelavisSystemStore, Semaphore.Semaphore>();

function storePermit(store: ZelavisSystemStore): Semaphore.Semaphore {
  const existing = permits.get(store);
  if (existing) return existing;
  const created = Semaphore.makeUnsafe(1);
  permits.set(store, created);
  return created;
}

/** Binds an OS-native master-secret provider to a System Store so all callers share one custody source. */
export function attachMasterSecretProvider(store: ZelavisSystemStore, provider: MasterSecretProvider, preserveLegacyForRollback = false): void {
  providers.set(store, provider);
  if (preserveLegacyForRollback) legacyRollbackReaders.add(store);
  else legacyRollbackReaders.delete(store);
}

/** Returns the external master-secret provider attached to a System Store, if any. */
export function getMasterSecretProvider(store: ZelavisSystemStore): MasterSecretProvider | undefined {
  return providers.get(store);
}

/** Generates a 256-bit random master secret encoded as 64 lowercase hex characters. */
export function generateMasterSecret(): string {
  return [...crypto.getRandomValues(new Uint8Array(32))]
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
}

/** Computes a non-secret SHA-256 hex fingerprint identifying a master secret. */
export function masterSecretFingerprint(secret: string): Promise<string> {
  return present(Effect.gen(function* (): Effect.fn.Return<string, IntegrationFailure> {
    const bytes = new TextEncoder().encode(`zelavis.master-secret.fingerprint.v1\u0000${secret}`);
    const digest = yield* integration(() => crypto.subtle.digest("SHA-256", bytes));
    return [...new Uint8Array(digest)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
  }));
}

function shortFingerprint(fingerprint: string): string {
  return fingerprint.slice(0, 12);
}

function normalizeSecretValue(value: string, location: string): string {
  const trimmed = value.trim();
  if (trimmed.length < 16 || trimmed.length > 256) {
    throw new MasterSecretCustodyError(
      "INVALID",
      `Master secret at ${location} is malformed (expected 16–256 non-whitespace characters).`,
      { location },
    );
  }
  return trimmed;
}

/**
 * The Platform's at-rest encryption secret.
 *
 * When a host `MasterSecretProvider` is attached (the default on Node), the
 * secret lives outside the data directory in OS custody and the System Store
 * holds only its SHA-256 fingerprint (`platform/master-secret-fingerprint`).
 *
 * - If the fingerprint is recorded and the external key is missing or wrong,
 *   startup fails explicitly instead of silently generating a new key.
 * - If an older installation still has `platform/master-secret` in the System
 *   Store and no fingerprint yet, the secret is moved once into OS custody,
 *   its fingerprint is stamped, and the plaintext store entry is deleted
 *   once no installed rollback engine still requires it.
 * - Without an external provider (e.g. in-memory tests), falls back to the
 *   System Store entry.
 */
export function loadPlatformMasterSecret(
  store: ZelavisSystemStore,
  provider?: MasterSecretProvider,
): Promise<string> {
  const activeProvider = provider ?? getMasterSecretProvider(store);
  return present(storePermit(store).withPermit(Effect.gen(function* (): Effect.fn.Return<string, IntegrationFailure> {
    if (!activeProvider) {
      const fingerprintRecord = yield* integrationValue(store.get(NAMESPACE, FINGERPRINT_KEY));
      if (fingerprintRecord !== undefined) {
        return yield* new IntegrationFailure(new MasterSecretCustodyError(
          "MISSING",
          "This System Store uses external master-secret custody. Attach its matching MasterSecretProvider before loading the key; Zelavis will not generate a replacement in the System Store.",
          { location: "external custody (provider not attached)",
            expectedFingerprint: typeof fingerprintRecord.value === "string" ? fingerprintRecord.value : undefined },
        ));
      }
      const existing = yield* integrationValue(store.get(NAMESPACE, LEGACY_KEY));
      if (existing && typeof existing.value === "string") return existing.value;
      const candidate = generateMasterSecret();
      yield* integrationValue(store.setIfAbsent(NAMESPACE, LEGACY_KEY, candidate));
      const settled = yield* integrationValue(store.get(NAMESPACE, LEGACY_KEY));
      if (!settled || typeof settled.value !== "string") {
        return yield* new IntegrationFailure(new Error("The Platform master secret could not be established."));
      }
      return settled.value;
    }

    const [fingerprintRecord, legacyRecord, rawExternal] = yield* Effect.all([
      integrationValue(store.get(NAMESPACE, FINGERPRINT_KEY)),
      integrationValue(store.get(NAMESPACE, LEGACY_KEY)),
      integration(() => activeProvider.read()),
    ], { concurrency: 3 });

    const expectedFingerprint = typeof fingerprintRecord?.value === "string" ? fingerprintRecord.value : undefined;
    const legacySecret = typeof legacyRecord?.value === "string" ? legacyRecord.value : undefined;
    const externalSecret = rawExternal === undefined
      ? undefined
      : yield* evaluate(() => normalizeSecretValue(rawExternal, activeProvider.location));

    // Normal custody mode: fingerprint is stamped in System Store. Never regenerate silently.
    if (expectedFingerprint !== undefined) {
      if (externalSecret === undefined) {
        return yield* new IntegrationFailure(new MasterSecretCustodyError(
          "MISSING",
          `Platform master secret (fingerprint ${shortFingerprint(expectedFingerprint)}…) is missing from ${activeProvider.kind} custody (${activeProvider.location}). Restore it with \`zelavis master-secret restore --from <recovery-file>\` or recover it from your separate key backup. Zelavis will not silently generate a new key.`,
          { location: activeProvider.location, expectedFingerprint },
        ));
      }
      const actualFingerprint = yield* integration(() => masterSecretFingerprint(externalSecret));
      if (actualFingerprint !== expectedFingerprint) {
        return yield* new IntegrationFailure(new MasterSecretCustodyError(
          "MISMATCH",
          `Platform master secret in ${activeProvider.kind} custody (${activeProvider.location}) has fingerprint ${shortFingerprint(actualFingerprint)}…, which does not match this data directory's expected fingerprint ${shortFingerprint(expectedFingerprint)}…. Restore the matching key before starting.`,
          { location: activeProvider.location, expectedFingerprint, actualFingerprint },
        ));
      }
      if (legacySecret !== undefined && legacyRollbackReaders.has(store) && legacySecret !== externalSecret) {
        return yield* new IntegrationFailure(new MasterSecretCustodyError(
          "MISMATCH", "The legacy rollback key disagrees with the verified external master secret.",
          { location: activeProvider.location, expectedFingerprint },
        ));
      }
      if (legacySecret !== undefined && !legacyRollbackReaders.has(store)) {
        yield* integrationValue(store.delete(NAMESPACE, LEGACY_KEY));
      }
      return externalSecret;
    }

    // One-time seamless custody handover for existing installations upgrading from in-store secrets.
    if (legacySecret !== undefined) {
      const legacyFingerprint = yield* integration(() => masterSecretFingerprint(legacySecret));
      if (externalSecret !== undefined) {
        const externalFingerprint = yield* integration(() => masterSecretFingerprint(externalSecret));
        if (externalFingerprint !== legacyFingerprint) {
          return yield* new IntegrationFailure(new MasterSecretCustodyError(
            "MISMATCH",
            `External master secret at ${activeProvider.location} (${shortFingerprint(externalFingerprint)}…) disagrees with the legacy secret in this System Store (${shortFingerprint(legacyFingerprint)}…). Remove the mismatched external key or restore the matching one before starting.`,
            { location: activeProvider.location, expectedFingerprint: legacyFingerprint, actualFingerprint: externalFingerprint },
          ));
        }
      } else {
        const selected = yield* integration(() => activeProvider.writeIfAbsent(legacySecret));
        if (selected !== legacySecret) return yield* new IntegrationFailure(new MasterSecretCustodyError(
          "MISMATCH", "The external custody provider established a different master secret during migration.",
          { location: activeProvider.location, expectedFingerprint: legacyFingerprint },
        ));
      }
      yield* integrationValue(store.setIfAbsent(NAMESPACE, FINGERPRINT_KEY, legacyFingerprint));
      if (!legacyRollbackReaders.has(store)) yield* integrationValue(store.delete(NAMESPACE, LEGACY_KEY));
      return legacySecret;
    }

    // Fresh installation: adopt a pre-provisioned external key or generate one into OS custody.
    const settled = externalSecret !== undefined
      ? externalSecret
      : yield* integration(() => activeProvider.writeIfAbsent(generateMasterSecret()));
    const normalized = yield* evaluate(() => normalizeSecretValue(settled, activeProvider.location));
    const fingerprint = yield* integration(() => masterSecretFingerprint(normalized));
    yield* integrationValue(store.setIfAbsent(NAMESPACE, FINGERPRINT_KEY, fingerprint));
    const persisted = yield* integrationValue(store.get(NAMESPACE, FINGERPRINT_KEY));
    if (typeof persisted?.value !== "string" || persisted.value !== fingerprint) {
      return yield* new IntegrationFailure(new MasterSecretCustodyError(
        "MISMATCH",
        `Concurrent initialization recorded a different master secret fingerprint for ${activeProvider.location}.`,
        { location: activeProvider.location, expectedFingerprint: typeof persisted?.value === "string" ? persisted.value : undefined, actualFingerprint: fingerprint },
      ));
    }
    return normalized;
  })));
}

/** Read-only inspection of master-secret custody status (never mutates store or custody). */
export function inspectPlatformMasterSecret(
  store: ZelavisSystemStore | undefined,
  provider?: MasterSecretProvider,
): Promise<MasterSecretStatus> {
  const activeProvider = provider ?? (store ? getMasterSecretProvider(store) : undefined);
  return present(Effect.gen(function* (): Effect.fn.Return<MasterSecretStatus, IntegrationFailure> {
    const fingerprintRecord = store ? yield* integrationValue(store.get(NAMESPACE, FINGERPRINT_KEY)) : undefined;
    const legacyRecord = store ? yield* integrationValue(store.get(NAMESPACE, LEGACY_KEY)) : undefined;
    const expectedFingerprint = typeof fingerprintRecord?.value === "string" ? fingerprintRecord.value : undefined;
    const legacyInStore = typeof legacyRecord?.value === "string";

    if (!activeProvider) {
      const fingerprint = legacyInStore
        ? yield* integration(() => masterSecretFingerprint(String(legacyRecord!.value)))
        : undefined;
      return {
        kind: "store",
        location: "System Store (platform/master-secret)",
        present: legacyInStore,
        ...(fingerprint ? { fingerprint } : {}),
        ...(expectedFingerprint ? { expectedFingerprint } : {}),
        legacyInStore,
      };
    }

    const rawExternal = yield* integration(() => activeProvider.read());
    const trimmed = rawExternal?.trim();
    const presentInCustody = trimmed !== undefined && trimmed.length >= 16 && trimmed.length <= 256;
    const fingerprint = presentInCustody ? yield* integration(() => masterSecretFingerprint(trimmed)) : undefined;
    const matchesExpected = expectedFingerprint !== undefined
      ? fingerprint === expectedFingerprint
      : undefined;

    return {
      kind: activeProvider.kind,
      location: activeProvider.location,
      present: presentInCustody,
      ...(fingerprint ? { fingerprint } : {}),
      ...(expectedFingerprint ? { expectedFingerprint } : {}),
      ...(matchesExpected !== undefined ? { matchesExpected } : {}),
      legacyInStore,
    };
  }));
}

/** Builds a schema-valid recovery file payload containing the secret and its fingerprint. */
export function createMasterSecretRecoveryPayload(secret: string): Promise<MasterSecretRecoveryFile> {
  return present(Effect.gen(function* (): Effect.fn.Return<MasterSecretRecoveryFile, IntegrationFailure> {
    const normalized = yield* evaluate(() => normalizeSecretValue(secret, "recovery"));
    const fingerprint = yield* integration(() => masterSecretFingerprint(normalized));
    return {
      schemaVersion: 1,
      fingerprint,
      secret: normalized,
      createdAt: new Date().toISOString(),
    };
  }));
}

/** Parses and validates a recovery file payload, verifying that its secret matches its fingerprint. */
export function parseMasterSecretRecoveryPayload(text: string): Promise<MasterSecretRecoveryFile> {
  return present(Effect.gen(function* (): Effect.fn.Return<MasterSecretRecoveryFile, IntegrationFailure> {
    const decoded = yield* evaluate(() => {
      const parsed: unknown = JSON.parse(text);
      const value = Schema.decodeUnknownSync(recoveryFileSchema)(parsed);
      if (!Number.isFinite(Date.parse(value.createdAt))) {
        throw new MasterSecretCustodyError("INVALID", "Recovery file has an invalid createdAt timestamp.", { location: "recovery" });
      }
      return value;
    });
    const actualFingerprint = yield* integration(() => masterSecretFingerprint(decoded.secret));
    if (actualFingerprint !== decoded.fingerprint) {
      return yield* new IntegrationFailure(new MasterSecretCustodyError(
        "MISMATCH",
        `Recovery file is corrupt: secret fingerprint (${shortFingerprint(actualFingerprint)}…) does not match recorded fingerprint (${shortFingerprint(decoded.fingerprint)}…).`,
        { location: "recovery", expectedFingerprint: decoded.fingerprint, actualFingerprint },
      ));
    }
    return decoded;
  }));
}

/** Helper to check if a value looks like a freshly generated 64-hex master secret. */
export function isGeneratedHexMasterSecret(value: string): boolean {
  return SECRET_HEX_PATTERN.test(value.trim());
}

export interface RotatePlatformMasterSecretOptions {
  readonly store: ZelavisSystemStore;
  readonly provider?: MasterSecretProvider;
  /** Optional Auth tenant (`database.forTenant(AUTH_TENANT_ID)`) whose sealed keys/OAuth/TOTP rows are rotated atomically. */
  readonly authTenant?: TenantApi;
  /** Optional explicit replacement secret; defaults to a fresh 256-bit random hex secret. */
  readonly newSecret?: string;
}

export interface MasterSecretRotationResult {
  readonly previousFingerprint: string;
  readonly fingerprint: string;
  readonly rotatedStoreRecords: number;
  readonly rotatedAuthRecords: number;
}

function isEncryptedSecretShape(value: unknown): value is EncryptedSecret {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return (
    record.algorithm === "AES-256-GCM" &&
    typeof record.ciphertext === "string" &&
    typeof record.iv === "string" &&
    typeof record.tag === "string"
  );
}

function reEncryptField(
  sealed: unknown,
  oldKey: string,
  newKey: string,
  contextLabel: string,
): EncryptedSecret {
  if (!isEncryptedSecretShape(sealed)) {
    throw new MasterSecretCustodyError("INVALID", `Malformed sealed secret in ${contextLabel}.`, { location: contextLabel });
  }
  let plaintext: string;
  try {
    plaintext = decryptSecret(sealed, oldKey);
  } catch {
    throw new MasterSecretCustodyError(
      "MISMATCH",
      `Could not decrypt ${contextLabel} with the current master secret; aborting rotation without changes.`,
      { location: contextLabel },
    );
  }
  return { ...encryptSecret(plaintext, newKey) };
}

function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

const deriveProvisioningCryptoKey = (masterSecret: string, usage: KeyUsage[]) =>
  Effect.gen(function* () {
    const raw = yield* integration(() =>
      crypto.subtle.digest("SHA-256", new TextEncoder().encode(`${masterSecret}\u0000cloud-provisioning-state`)),
    );
    return yield* integration(() =>
      crypto.subtle.importKey("raw", raw, { name: "AES-GCM" }, false, usage),
    );
  });

const rotateProvisioningTree = (
  node: unknown,
  oldKey: CryptoKey,
  newKey: CryptoKey,
  aad: string,
): Effect.Effect<{ readonly value: unknown; readonly count: number }, IntegrationFailure> =>
  Effect.gen(function* () {
    if (Array.isArray(node)) {
      let total = 0;
      const items: unknown[] = [];
      for (const item of node) {
        const rotated = yield* rotateProvisioningTree(item, oldKey, newKey, aad);
        items.push(rotated.value);
        total += rotated.count;
      }
      return { value: items, count: total };
    }
    if (!node || typeof node !== "object") return { value: node, count: 0 };
    const record = node as Record<string, unknown>;
    const keys = Object.keys(record);
    if (keys.length === 1 && keys[0] === "__sealed__" && typeof record.__sealed__ === "string") {
      const parts = record.__sealed__.split(".");
      if (parts.length !== 4 || parts[0] !== "v1") {
        return yield* new IntegrationFailure(new MasterSecretCustodyError("INVALID", `Malformed provisioning secret in ${aad}.`, { location: aad }));
      }
      const iv = base64ToBytes(parts[1]!);
      const tag = base64ToBytes(parts[2]!);
      const body = base64ToBytes(parts[3]!);
      const combined = new Uint8Array(body.length + tag.length);
      combined.set(body, 0);
      combined.set(tag, body.length);
      const aadBytes = new TextEncoder().encode(aad);
      const decrypted = yield* integration(() =>
        crypto.subtle.decrypt({ name: "AES-GCM", iv: iv as BufferSource, additionalData: aadBytes, tagLength: 128 }, oldKey, combined),
      );
      const freshIv = crypto.getRandomValues(new Uint8Array(12));
      const reEncrypted = new Uint8Array(
        yield* integration(() =>
          crypto.subtle.encrypt({ name: "AES-GCM", iv: freshIv, additionalData: aadBytes, tagLength: 128 }, newKey, decrypted),
        ),
      );
      const freshBody = reEncrypted.slice(0, reEncrypted.length - 16);
      const freshTag = reEncrypted.slice(reEncrypted.length - 16);
      return {
        value: { __sealed__: ["v1", bytesToBase64(freshIv), bytesToBase64(freshTag), bytesToBase64(freshBody)].join(".") },
        count: 1,
      };
    }
    let total = 0;
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(record)) {
      const rotated = yield* rotateProvisioningTree(v, oldKey, newKey, aad);
      out[k] = rotated.value;
      total += rotated.count;
    }
    return { value: out, count: total };
  });

const AUTH_ROTATION_COLLECTIONS: ReadonlyArray<{
  readonly collection: string;
  readonly field: string;
  readonly optional: boolean;
  readonly purpose: string;
}> = [
  { collection: "keys_signingKeys", field: "sealedPrivateJwk", optional: false, purpose: "zelavis.auth.signing" },
  { collection: "oauthConnections_connections", field: "sealedClientSecret", optional: true, purpose: "zelavis.auth.oauth" },
  { collection: "totp_totpSecrets", field: "sealedSecret", optional: false, purpose: "zelavis.auth.totp" },
  { collection: "totp_pendingSignIns", field: "sealedProfile", optional: false, purpose: "zelavis.auth.totp" },
];

/**
 * Re-encrypts every System Store and Auth secret sealed under the current
 * Platform master secret with a new master secret, updates OS custody and the
 * System Store fingerprint, and rolls back automatically if any step fails.
 */
export function rotatePlatformMasterSecret(
  options: RotatePlatformMasterSecretOptions,
): Promise<MasterSecretRotationResult> {
  const { store, authTenant } = options;
  const activeProvider = options.provider ?? getMasterSecretProvider(store);

  return present(storePermit(store).withPermit(Effect.gen(function* (): Effect.fn.Return<MasterSecretRotationResult, IntegrationFailure> {
    if (activeProvider?.kind === "env") {
      return yield* new IntegrationFailure(new MasterSecretCustodyError(
        "INVALID",
        "Cannot rotate a master secret supplied by ZELAVIS_MASTER_SECRET. Unset ZELAVIS_MASTER_SECRET to use OS custody before rotating.",
        { location: activeProvider.location },
      ));
    }

    // 1. Load & verify current master secret without acquiring the permit twice.
    const [fpRec, legRec, extRaw] = yield* Effect.all([
      integrationValue(store.get(NAMESPACE, FINGERPRINT_KEY)),
      integrationValue(store.get(NAMESPACE, LEGACY_KEY)),
      activeProvider ? integration(() => activeProvider.read()) : Effect.succeed(undefined),
    ], { concurrency: 3 });

    let oldSecret: string;
    if (activeProvider) {
      const expectedFp = typeof fpRec?.value === "string" ? fpRec.value : undefined;
      const extSecret = extRaw === undefined ? undefined : yield* evaluate(() => normalizeSecretValue(extRaw, activeProvider.location));
      if (expectedFp !== undefined) {
        if (extSecret === undefined) {
          return yield* new IntegrationFailure(new MasterSecretCustodyError(
            "MISSING",
            `Cannot rotate: current master secret (${shortFingerprint(expectedFp)}…) is missing from ${activeProvider.location}.`,
            { location: activeProvider.location, expectedFingerprint: expectedFp },
          ));
        }
        const actualFp = yield* integration(() => masterSecretFingerprint(extSecret));
        if (actualFp !== expectedFp) {
          return yield* new IntegrationFailure(new MasterSecretCustodyError(
            "MISMATCH",
            `Cannot rotate: master secret in ${activeProvider.location} does not match expected fingerprint ${shortFingerprint(expectedFp)}….`,
            { location: activeProvider.location, expectedFingerprint: expectedFp, actualFingerprint: actualFp },
          ));
        }
        oldSecret = extSecret;
      } else if (typeof legRec?.value === "string") {
        oldSecret = legRec.value;
      } else if (extSecret !== undefined) {
        oldSecret = extSecret;
      } else {
        oldSecret = yield* integration(() => activeProvider.writeIfAbsent(generateMasterSecret()));
      }
    } else {
      const existing = typeof legRec?.value === "string" ? legRec.value : undefined;
      if (existing !== undefined) {
        oldSecret = existing;
      } else {
        const candidate = generateMasterSecret();
        yield* integrationValue(store.setIfAbsent(NAMESPACE, LEGACY_KEY, candidate));
        oldSecret = candidate;
      }
    }

    const nextSecret = options.newSecret !== undefined
      ? yield* evaluate(() => normalizeSecretValue(options.newSecret!, activeProvider?.location ?? "rotation"))
      : generateMasterSecret();

    const [previousFingerprint, newFingerprint] = yield* Effect.all([
      integration(() => masterSecretFingerprint(oldSecret)),
      integration(() => masterSecretFingerprint(nextSecret)),
    ], { concurrency: 2 });

    if (previousFingerprint === newFingerprint) {
      return yield* new IntegrationFailure(new MasterSecretCustodyError(
        "INVALID",
        "New master secret must differ from the current master secret.",
        { location: activeProvider?.location ?? "System Store", expectedFingerprint: previousFingerprint, actualFingerprint: newFingerprint },
      ));
    }

    // 2. Stage all System Store re-encryptions in memory before mutating anything.
    const originalStoreRecords: ZelavisSystemStoreRecord[] = [];
    const stagedStoreWrites: { namespace: string; key: string; value: ZelavisSystemStoreValue }[] = [];

    const stageRecordField = (
      record: ZelavisSystemStoreRecord,
      field: string,
      oldKey: string,
      newKey: string,
    ) => evaluate(() => {
      if (!record.value || typeof record.value !== "object" || Array.isArray(record.value)) return;
      const obj = record.value as Record<string, unknown>;
      if (obj[field] === undefined) return;
      const reSealed = reEncryptField(obj[field], oldKey, newKey, `${record.namespace}/${record.key}.${field}`);
      originalStoreRecords.push(record);
      stagedStoreWrites.push({
        namespace: record.namespace,
        key: record.key,
        value: { ...obj, [field]: reSealed } as ZelavisSystemStoreValue,
      });
    });

    // 2a. Edge ACME account & certificates (key = masterSecret directly)
    for (const record of yield* integrationValue(store.list("edge-acme"))) {
      if (record.key === "default") yield* stageRecordField(record, "encryptedKey", oldSecret, nextSecret);
    }
    for (const record of yield* integrationValue(store.list("edge-certificates"))) {
      yield* stageRecordField(record, "encryptedKey", oldSecret, nextSecret);
    }

    // 2b. Edge DNS connections
    for (const record of yield* integrationValue(store.list("edge.dns-connections"))) {
      yield* stageRecordField(
        record,
        "credentials",
        `${oldSecret}\u0000edge.dns:${record.key}`,
        `${nextSecret}\u0000edge.dns:${record.key}`,
      );
    }

    // 2c. Registrar connection & contacts
    for (const record of yield* integrationValue(store.list("registrar.connection"))) {
      yield* stageRecordField(
        record,
        "credentials",
        `${oldSecret}\u0000registrar.connection`,
        `${nextSecret}\u0000registrar.connection`,
      );
    }
    for (const record of yield* integrationValue(store.list("registrar.contacts"))) {
      yield* stageRecordField(
        record,
        "encryptedContact",
        `${oldSecret}\u0000registrar.contact`,
        `${nextSecret}\u0000registrar.contact`,
      );
    }

    // 2d. Assistant provider API keys
    for (const record of yield* integrationValue(store.list("assistant-provider"))) {
      yield* stageRecordField(
        record,
        "apiKey",
        `${oldSecret}\u0000${record.key}`,
        `${nextSecret}\u0000${record.key}`,
      );
    }

    // 2e. Service secrets (all `zelavis.service-secrets:<serviceName>` namespaces)
    const allNamespaces = yield* integrationValue(store.namespaces());
    for (const { namespace } of allNamespaces) {
      if (!namespace.startsWith("zelavis.service-secrets:")) continue;
      const serviceName = namespace.slice("zelavis.service-secrets:".length);
      for (const record of yield* integrationValue(store.list(namespace))) {
        yield* stageRecordField(
          record,
          "sealed",
          `${oldSecret}\u0000service-secret:${serviceName}:${record.key}`,
          `${nextSecret}\u0000service-secret:${serviceName}:${record.key}`,
        );
      }
    }

    // 2f. Service principals
    for (const record of yield* integrationValue(store.list("zelavis.service-principals"))) {
      yield* stageRecordField(
        record,
        "sealed",
        `${oldSecret}\u0000service-principal:${record.key}`,
        `${nextSecret}\u0000service-principal:${record.key}`,
      );
    }

    // 2g. Cloud capacity provider token
    for (const record of yield* integrationValue(store.list("fabric.cloud-connection.v1"))) {
      yield* stageRecordField(
        record,
        "sealed",
        `${oldSecret}\u0000cloud-provider-token`,
        `${nextSecret}\u0000cloud-provider-token`,
      );
    }

    // 2h. Cloud provisioning state (`__sealed__` leaves)
    const provRecords = yield* integrationValue(store.list("cloud.provisioning-state.v1"));
    if (provRecords.length > 0) {
      const [oldProvKey, newProvKey] = yield* Effect.all([
        deriveProvisioningCryptoKey(oldSecret, ["decrypt"]),
        deriveProvisioningCryptoKey(nextSecret, ["encrypt"]),
      ], { concurrency: 2 });
      for (const record of provRecords) {
        if (!record.value || typeof record.value !== "object" || Array.isArray(record.value)) continue;
        const doc = record.value as Record<string, unknown>;
        const resRotated = yield* rotateProvisioningTree(doc.resources, oldProvKey, newProvKey, record.key);
        const outRotated = yield* rotateProvisioningTree(doc.outputs, oldProvKey, newProvKey, record.key);
        if (resRotated.count + outRotated.count > 0) {
          originalStoreRecords.push(record);
          stagedStoreWrites.push({
            namespace: record.namespace,
            key: record.key,
            value: {
              ...doc,
              resources: resRotated.value as ZelavisSystemStoreValue,
              outputs: outRotated.value as ZelavisSystemStoreValue,
            } as ZelavisSystemStoreValue,
          });
        }
      }
    }

    // 2i. Email SMTP password & outbox delivery content
    for (const record of yield* integrationValue(store.list("zelavis.email"))) {
      if (record.key !== "settings" || !record.value || typeof record.value !== "object" || Array.isArray(record.value)) continue;
      const settings = record.value as Record<string, unknown>;
      const smtp = settings.smtp;
      if (!smtp || typeof smtp !== "object" || Array.isArray(smtp)) continue;
      const smtpObj = smtp as Record<string, unknown>;
      if (smtpObj.password === undefined) continue;
      const reSealed = yield* evaluate(() =>
        reEncryptField(
          smtpObj.password,
          `${oldSecret}\u0000zelavis.email.smtp`,
          `${nextSecret}\u0000zelavis.email.smtp`,
          "zelavis.email/settings.smtp.password",
        ),
      );
      originalStoreRecords.push(record);
      stagedStoreWrites.push({
        namespace: record.namespace,
        key: record.key,
        value: { ...settings, smtp: { ...smtpObj, password: { ...reSealed } } } as unknown as ZelavisSystemStoreValue,
      });
    }
    for (const record of yield* integrationValue(store.list("zelavis.email.outbox"))) {
      yield* stageRecordField(
        record,
        "content",
        `${oldSecret}\u0000zelavis.email.content`,
        `${nextSecret}\u0000zelavis.email.content`,
      );
    }

    // 3. Stage all Auth partition re-encryptions in memory before mutating.
    interface StagedAuthDoc {
      readonly collection: string;
      readonly id: string;
      readonly original: JsonObject;
      readonly updated: JsonObject;
    }
    const stagedAuthDocs: StagedAuthDoc[] = [];

    if (authTenant) {
      const readDocs = yield* authTenant.documents.transaction((tx) =>
        Effect.gen(function* () {
          const collected: { collection: string; field: string; optional: boolean; purpose: string; docs: readonly Document[] }[] = [];
          for (const spec of AUTH_ROTATION_COLLECTIONS) {
            const docs = yield* tx.find({ collection: spec.collection, limit: 1000 }).pipe(
              Effect.catchTag("CollectionNotFound", () => Effect.succeed([] as readonly Document[])),
            );
            collected.push({ ...spec, docs });
          }
          return collected;
        }),
      ).pipe(Effect.mapError((cause) => new IntegrationFailure(cause)));

      for (const { collection, field, optional, purpose, docs } of readDocs) {
        const oldKey = `${oldSecret}\u0000${purpose}`;
        const newKey = `${nextSecret}\u0000${purpose}`;
        for (const doc of docs) {
          const raw = doc.data[field];
          if (raw === undefined && optional) continue;
          const reSealed = yield* evaluate(() =>
            reEncryptField(raw, oldKey, newKey, `auth:${collection}/${doc.id}.${field}`),
          );
          stagedAuthDocs.push({
            collection,
            id: doc.id,
            original: doc.data,
            updated: { ...doc.data, [field]: { ...reSealed } } as unknown as JsonObject,
          });
        }
      }
    }

    // 4. Commit phase with automatic rollback if any write fails.
    const rollback = Effect.gen(function* () {
      for (const original of originalStoreRecords) {
        yield* integrationValue(store.set(original.namespace, original.key, original.value)).pipe(Effect.orElseSucceed(() => undefined));
      }
      if (authTenant && stagedAuthDocs.length > 0) {
        yield* authTenant.documents.transaction((tx) =>
          Effect.gen(function* () {
            for (const item of stagedAuthDocs) {
              yield* tx.update({ collection: item.collection, id: item.id, data: item.original, mode: "replace" });
            }
          }),
        ).pipe(Effect.orElseSucceed(() => undefined));
      }
      if (activeProvider) {
        yield* integration(() => activeProvider.write(oldSecret)).pipe(Effect.orElseSucceed(() => undefined));
        yield* integrationValue(store.set(NAMESPACE, FINGERPRINT_KEY, previousFingerprint)).pipe(Effect.orElseSucceed(() => undefined));
        if (legRec !== undefined && legacyRollbackReaders.has(store)) {
          yield* integrationValue(store.set(NAMESPACE, LEGACY_KEY, oldSecret)).pipe(Effect.orElseSucceed(() => undefined));
        }
      } else {
        yield* integrationValue(store.set(NAMESPACE, LEGACY_KEY, oldSecret)).pipe(Effect.orElseSucceed(() => undefined));
      }
    });

    yield* Effect.gen(function* () {
      if (authTenant && stagedAuthDocs.length > 0) {
        yield* authTenant.documents.transaction((tx) =>
          Effect.gen(function* () {
            for (const item of stagedAuthDocs) {
              yield* tx.update({ collection: item.collection, id: item.id, data: item.updated, mode: "replace" });
            }
          }),
        ).pipe(Effect.mapError((cause) => new IntegrationFailure(cause)));
      }
      for (const item of stagedStoreWrites) {
        yield* integrationValue(store.set(item.namespace, item.key, item.value));
      }
      if (activeProvider) {
        yield* integration(() => activeProvider.write(nextSecret));
        const verified = yield* integration(() => activeProvider.read());
        if (!verified || (yield* integration(() => masterSecretFingerprint(verified))) !== newFingerprint) {
          return yield* new IntegrationFailure(new Error(`Master secret could not be verified after writing to ${activeProvider.location}.`));
        }
        yield* integrationValue(store.set(NAMESPACE, FINGERPRINT_KEY, newFingerprint));
        if (legRec !== undefined) {
          if (legacyRollbackReaders.has(store)) yield* integrationValue(store.set(NAMESPACE, LEGACY_KEY, nextSecret));
          else yield* integrationValue(store.delete(NAMESPACE, LEGACY_KEY));
        }
      } else {
        yield* integrationValue(store.set(NAMESPACE, LEGACY_KEY, nextSecret));
      }
    }).pipe(Effect.onError(() => rollback));

    return {
      previousFingerprint,
      fingerprint: newFingerprint,
      rotatedStoreRecords: stagedStoreWrites.length,
      rotatedAuthRecords: stagedAuthDocs.length,
    };
  })));
}
