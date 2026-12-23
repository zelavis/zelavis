import type { BackupEvent, TenantBackupV1 } from "../db/backup.js";
import { ZELAVIS_DB_BACKUP_V1 } from "../db/backup.js";
import {
  DOCUMENT_NAMESPACE_PREFIX,
  ENTITY_PENDING_NAMESPACE,
  OUTBOX_NAMESPACE,
} from "../db/tenancy.js";

/**
 * Project cloning & preview branch contracts, explicit data masking, and
 * production-secret / session / side-effect sanitization.
 *
 * Runtime-neutral: owns validation, masking, backup scrubbing, and workload
 * pausing rules. Disk/SQLite execution lives in `adapters/projects/_node-project-clone.ts`.
 */

export const MAX_CLONE_MASK_RULES = 64;
export const MAX_CLONE_MASK_FIELDS_PER_RULE = 64;
export const MAX_PREVIEW_TTL_MS = 90 * 24 * 60 * 60 * 1000;
const FORBIDDEN_PATH_SEGMENTS = new Set(["__proto__", "constructor", "prototype"]);
const BRANCH_PATTERN = /^[a-z0-9][a-z0-9._/-]{0,63}$/i;
const WORKLOAD_SECRET_KEYS = new Set(["secret", "signingSecret", "webhookSecret", "token", "apiKey", "authorization"]);

export type ZelavisCloneMaskStrategy = "redact" | "hash" | "null";

export interface ZelavisCloneMaskRule {
  /** Collection name, or `"*"` for every non-internal collection. */
  readonly collection: string;
  /** Dot-separated field paths inside `document.data` (e.g. `["email", "profile.phone"]`). */
  readonly fields: readonly string[];
  /** Masking strategy: `"redact"` (default), `"hash"`, or `"null"`. */
  readonly strategy?: ZelavisCloneMaskStrategy;
  /** Optional Tenant restriction; omit to mask across every copied Tenant. */
  readonly tenantId?: string;
}

export interface ZelavisProjectCloneInput {
  /** Optional explicit Project ID for the clone; derived from `name`/`branch` when omitted. */
  readonly id?: string;
  /** Display name for the cloned Project; defaults to `<source.name> (<branch|clone>)`. */
  readonly name?: string;
  /** Optional preview branch identifier (e.g. `"pr-42"`, `"staging"`). */
  readonly branch?: string;
  /** Relative preview lifetime in milliseconds (mutually exclusive with `expiresAt`). */
  readonly ttlMs?: number;
  /** Explicit ISO-8601 expiry timestamp (mutually exclusive with `ttlMs`). */
  readonly expiresAt?: string;
  /** Explicit field masking rules applied during verified backup/restore. */
  readonly mask?: readonly ZelavisCloneMaskRule[];
  /** Copy stored media/files into the clone (default `true`). */
  readonly includeMedia?: boolean;
  /** Pause copied jobs, schedules, and webhooks and strip webhook secrets (default `true`). */
  readonly pauseWorkloads?: boolean;
  /** Start the cloned Project immediately after cloning (default `true`). */
  readonly start?: boolean;
}

export interface NormalizedCloneMaskRule {
  readonly collection: string;
  readonly fields: readonly string[];
  readonly strategy: ZelavisCloneMaskStrategy;
  readonly tenantId?: string;
}

export interface NormalizedProjectCloneInput {
  readonly id?: string;
  readonly name: string;
  readonly branch?: string;
  readonly expiresAt?: string;
  readonly mask: readonly NormalizedCloneMaskRule[];
  readonly includeMedia: boolean;
  readonly pauseWorkloads: boolean;
  readonly start: boolean;
}

export interface ZelavisProjectCloneSummary {
  readonly verifiedBackup: boolean;
  readonly tenantsCopied: number;
  readonly documentsCopied: number;
  readonly documentsMasked: number;
  readonly mediaFilesCopied: number;
  readonly workloadsPaused: number;
  readonly secretsExcluded: boolean;
  readonly sessionsExcluded: boolean;
}

export interface ZelavisProjectCloneMetadata {
  readonly sourceProjectId: string;
  readonly clonedAt: string;
  readonly branch?: string;
  readonly expiresAt?: string;
  readonly summary: ZelavisProjectCloneSummary;
}

export interface ZelavisPrunePreviewsInput {
  readonly dryRun?: boolean;
  readonly now?: string;
}

export interface ZelavisPrunePreviewsResult {
  readonly dryRun: boolean;
  readonly checkedAt: string;
  readonly expired: readonly { readonly id: string; readonly sourceProjectId: string; readonly branch?: string; readonly expiresAt: string }[];
  readonly removed: readonly string[];
  readonly failed: readonly { readonly id: string; readonly error: string }[];
}

export class ZelavisCloneValidationError extends Error {
  readonly _tag = "ZelavisCloneValidationError" as const;
  constructor(message: string) {
    super(message);
    this.name = "ZelavisCloneValidationError";
  }
}

/**
 * Tenants excluded from Project clones by default so production Auth sessions,
 * refresh tokens, API keys, MFA proofs, and user credentials never cross into
 * a clone or preview branch.
 */
export function isCloneExcludedTenant(tenantId: string): boolean {
  return (
    tenantId === "service:zelavis-auth" ||
    tenantId === "service:zelavis-auth-settings" ||
    tenantId.startsWith("service:zelavis-auth:")
  );
}

/**
 * System Store namespaces excluded from Project clones by default so
 * production master secrets, service secrets, gateway keys, active sessions,
 * and execution run logs never cross into a clone.
 */
export function isCloneExcludedSystemNamespace(namespace: string): boolean {
  return (
    namespace === "zelavis.master-secret" ||
    namespace === "zelavis.service-principals" ||
    namespace === "zelavis.workloads.runs" ||
    namespace.startsWith("zelavis.service-secrets") ||
    namespace.startsWith("zelavis.auth") ||
    namespace.startsWith("zelavis.gateway") ||
    namespace.startsWith("zelavis.secrets")
  );
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function validateMaskRule(raw: unknown, index: number): NormalizedCloneMaskRule {
  if (!isPlainRecord(raw)) {
    throw new ZelavisCloneValidationError(`mask[${index}] must be an object.`);
  }
  const collection = typeof raw.collection === "string" ? raw.collection.trim() : "";
  if (!collection || collection.length > 128) {
    throw new ZelavisCloneValidationError(`mask[${index}].collection must be a non-empty string.`);
  }
  if (!Array.isArray(raw.fields) || raw.fields.length === 0 || raw.fields.length > MAX_CLONE_MASK_FIELDS_PER_RULE) {
    throw new ZelavisCloneValidationError(
      `mask[${index}].fields must contain 1..${MAX_CLONE_MASK_FIELDS_PER_RULE} field paths.`,
    );
  }
  const fields: string[] = [];
  for (const field of raw.fields) {
    if (typeof field !== "string" || field.trim().length === 0 || field.length > 256) {
      throw new ZelavisCloneValidationError(`mask[${index}].fields must contain non-empty strings.`);
    }
    const segments = field.trim().split(".");
    if (segments.some((seg) => seg.length === 0 || FORBIDDEN_PATH_SEGMENTS.has(seg))) {
      throw new ZelavisCloneValidationError(`mask[${index}] contains invalid field path "${field}".`);
    }
    fields.push(field.trim());
  }
  const strategy = raw.strategy === undefined ? "redact" : raw.strategy;
  if (strategy !== "redact" && strategy !== "hash" && strategy !== "null") {
    throw new ZelavisCloneValidationError(`mask[${index}].strategy must be "redact", "hash", or "null".`);
  }
  const tenantId = raw.tenantId === undefined ? undefined : typeof raw.tenantId === "string" ? raw.tenantId.trim() : "";
  if (raw.tenantId !== undefined && !tenantId) {
    throw new ZelavisCloneValidationError(`mask[${index}].tenantId must be a non-empty string when provided.`);
  }
  return {
    collection,
    fields,
    strategy,
    ...(tenantId !== undefined ? { tenantId } : {}),
  };
}

/** Validates and normalizes clone/preview branch input. */
export function normalizeProjectCloneInput(
  source: { readonly id: string; readonly name: string },
  raw: unknown,
  now: Date = new Date(),
): {
  readonly id?: string;
  readonly name: string;
  readonly branch?: string;
  readonly expiresAt?: string;
  readonly mask: readonly NormalizedCloneMaskRule[];
  readonly includeMedia: boolean;
  readonly pauseWorkloads: boolean;
  readonly start: boolean;
} {
  const input = raw === undefined ? {} : raw;
  if (!isPlainRecord(input)) {
    throw new ZelavisCloneValidationError("Clone input must be a JSON object.");
  }
  const branch = input.branch === undefined ? undefined : typeof input.branch === "string" ? input.branch.trim() : "";
  if (input.branch !== undefined && (!branch || !BRANCH_PATTERN.test(branch))) {
    throw new ZelavisCloneValidationError("branch must be 1..64 characters of letters, digits, '.', '_', '-', or '/'.");
  }
  const id = input.id === undefined ? undefined : typeof input.id === "string" ? input.id.trim() : "";
  if (input.id !== undefined && !id) {
    throw new ZelavisCloneValidationError("id must be a non-empty string when provided.");
  }
  const defaultName = branch ? `${source.name} (${branch})` : `${source.name} Clone`;
  const name = input.name === undefined ? defaultName : typeof input.name === "string" ? input.name.trim() : "";
  if (!name) {
    throw new ZelavisCloneValidationError("name must be a non-empty string when provided.");
  }
  if (input.ttlMs !== undefined && input.expiresAt !== undefined) {
    throw new ZelavisCloneValidationError("Specify either ttlMs or expiresAt, not both.");
  }
  let expiresAt: string | undefined;
  if (input.ttlMs !== undefined) {
    if (typeof input.ttlMs !== "number" || !Number.isSafeInteger(input.ttlMs) || input.ttlMs < 1_000 || input.ttlMs > MAX_PREVIEW_TTL_MS) {
      throw new ZelavisCloneValidationError(`ttlMs must be an integer between 1000 and ${MAX_PREVIEW_TTL_MS}.`);
    }
    expiresAt = new Date(now.getTime() + input.ttlMs).toISOString();
  } else if (input.expiresAt !== undefined) {
    if (typeof input.expiresAt !== "string") {
      throw new ZelavisCloneValidationError("expiresAt must be an ISO-8601 timestamp string.");
    }
    const parsed = Date.parse(input.expiresAt);
    if (!Number.isFinite(parsed) || parsed <= now.getTime()) {
      throw new ZelavisCloneValidationError("expiresAt must be a valid future ISO-8601 timestamp.");
    }
    if (parsed - now.getTime() > MAX_PREVIEW_TTL_MS) {
      throw new ZelavisCloneValidationError(`expiresAt cannot be more than ${MAX_PREVIEW_TTL_MS} ms in the future.`);
    }
    expiresAt = new Date(parsed).toISOString();
  }
  const maskRaw = input.mask;
  const mask: NormalizedCloneMaskRule[] = [];
  if (maskRaw !== undefined) {
    if (!Array.isArray(maskRaw) || maskRaw.length > MAX_CLONE_MASK_RULES) {
      throw new ZelavisCloneValidationError(`mask must be an array of at most ${MAX_CLONE_MASK_RULES} rules.`);
    }
    for (let i = 0; i < maskRaw.length; i += 1) {
      mask.push(validateMaskRule(maskRaw[i], i));
    }
  }
  if (input.includeMedia !== undefined && typeof input.includeMedia !== "boolean") {
    throw new ZelavisCloneValidationError("includeMedia must be a boolean.");
  }
  if (input.pauseWorkloads !== undefined && typeof input.pauseWorkloads !== "boolean") {
    throw new ZelavisCloneValidationError("pauseWorkloads must be a boolean.");
  }
  if (input.start !== undefined && typeof input.start !== "boolean") {
    throw new ZelavisCloneValidationError("start must be a boolean.");
  }
  return {
    ...(id !== undefined ? { id } : {}),
    name,
    ...(branch !== undefined ? { branch } : {}),
    ...(expiresAt !== undefined ? { expiresAt } : {}),
    mask,
    includeMedia: input.includeMedia ?? true,
    pauseWorkloads: input.pauseWorkloads ?? true,
    start: input.start ?? true,
  };
}

/** Deterministic non-cryptographic FNV-1a 64-bit hash helper for portable runtime-neutral masking. */
function hashMaskValue(value: unknown): string {
  const input = typeof value === "string" ? value : JSON.stringify(value) ?? String(value);
  let h1 = 0xcbf29ce484222325n;
  const prime = 0x100000001b3n;
  const mask64 = 0xffffffffffffffffn;
  for (let i = 0; i < input.length; i += 1) {
    h1 ^= BigInt(input.charCodeAt(i));
    h1 = (h1 * prime) & mask64;
  }
  return `masked:${h1.toString(16).padStart(16, "0").slice(0, 12)}`;
}

function maskLeaf(value: unknown, strategy: ZelavisCloneMaskStrategy): unknown {
  if (strategy === "null") return null;
  if (strategy === "hash") return hashMaskValue(value);
  return "[redacted]";
}

function maskAtPath(
  target: Record<string, unknown>,
  segments: readonly string[],
  strategy: ZelavisCloneMaskStrategy,
): { readonly value: Record<string, unknown>; readonly changed: boolean } {
  const [head, ...rest] = segments;
  if (!head || !Object.prototype.hasOwnProperty.call(target, head)) {
    return { value: target, changed: false };
  }
  if (rest.length === 0) {
    return {
      value: { ...target, [head]: maskLeaf(target[head], strategy) },
      changed: true,
    };
  }
  const child = target[head];
  if (!isPlainRecord(child)) {
    return { value: target, changed: false };
  }
  const nested = maskAtPath(child, rest, strategy);
  if (!nested.changed) return { value: target, changed: false };
  return {
    value: { ...target, [head]: nested.value },
    changed: true,
  };
}

/** Applies explicit clone masking rules to one document payload without mutating input. */
export function applyMaskRulesToDocument(
  collection: string,
  tenantId: string,
  data: Record<string, unknown>,
  rules: readonly NormalizedCloneMaskRule[],
): { readonly data: Record<string, unknown>; readonly masked: boolean } {
  let current = data;
  let masked = false;
  for (const rule of rules) {
    if (rule.tenantId !== undefined && rule.tenantId !== tenantId) continue;
    if (rule.collection !== "*" && rule.collection !== collection) continue;
    for (const field of rule.fields) {
      const result = maskAtPath(current, field.split("."), rule.strategy);
      if (result.changed) {
        current = result.value;
        masked = true;
      }
    }
  }
  return { data: current, masked };
}

function encodeUtf8Base64(text: string): string {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function decodeUtf8Base64(encoded: string): string | undefined {
  try {
    const binary = atob(encoded);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i += 1) bytes[i] = binary.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  } catch {
    return undefined;
  }
}

function parsePlainJsonObject(text: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(text);
    return isPlainRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function scrubManifestForMaskedFields(
  manifest: unknown,
  maskedPaths: ReadonlySet<string>,
): unknown {
  if (!isPlainRecord(manifest)) return manifest;
  const next: Record<string, unknown> = { ...manifest };
  if (isPlainRecord(manifest.columns)) {
    const columns: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(manifest.columns)) {
      if (!maskedPaths.has(key)) columns[key] = value;
    }
    next.columns = columns;
  }
  // Drop inverted text terms on masked documents so pre-mask plaintext cannot leak via search.
  if ("terms" in next) {
    next.terms = [];
  }
  return next;
}

/**
 * Verifies a `zelavis.db-backup.v1` Tenant backup and applies explicit data
 * masking while stripping pending outbox and entity-wake side-effect records
 * so a clone never emits production webhooks or queued side effects.
 */
export function sanitizeTenantBackupForClone(
  backup: TenantBackupV1,
  rules: readonly NormalizedCloneMaskRule[],
): { readonly backup: TenantBackupV1; readonly documentsCopied: number; readonly documentsMasked: number } {
  if (backup.format !== ZELAVIS_DB_BACKUP_V1 || !Array.isArray(backup.events)) {
    throw new ZelavisCloneValidationError("Exported Tenant backup failed format verification.");
  }
  const docIds = new Set<string>();
  const maskedDocIds = new Set<string>();
  const sanitizedEvents: BackupEvent[] = [];

  for (const event of backup.events) {
    const ns = event.identity?.namespace;
    if (ns === OUTBOX_NAMESPACE || ns === ENTITY_PENDING_NAMESPACE) {
      // Never carry pending production outbox webhooks or scheduled entity wakes into a clone.
      continue;
    }
    if (
      event.kind === "put" &&
      ns !== undefined &&
      ns.startsWith(DOCUMENT_NAMESPACE_PREFIX) &&
      typeof event.identity?.key === "string" &&
      typeof event.body === "string"
    ) {
      const collection = ns.slice(DOCUMENT_NAMESPACE_PREFIX.length);
      const docKey = `${collection}\u0000${event.identity.key}`;
      docIds.add(docKey);
      const decodedText = decodeUtf8Base64(event.body);
      const parsed = decodedText !== undefined ? parsePlainJsonObject(decodedText) : undefined;
      if (parsed && isPlainRecord(parsed.data)) {
        const masked = applyMaskRulesToDocument(collection, backup.tenantId, parsed.data, rules);
        if (masked.masked) {
          maskedDocIds.add(docKey);
          const maskedPaths = new Set<string>();
          for (const rule of rules) {
            if (rule.tenantId !== undefined && rule.tenantId !== backup.tenantId) continue;
            if (rule.collection !== "*" && rule.collection !== collection) continue;
            for (const field of rule.fields) maskedPaths.add(field);
          }
          sanitizedEvents.push({
            ...event,
            body: encodeUtf8Base64(JSON.stringify({ ...parsed, data: masked.data })),
            ...(event.manifest !== undefined
              ? { manifest: scrubManifestForMaskedFields(event.manifest, maskedPaths) }
              : {}),
          });
          continue;
        }
      }
    }
    sanitizedEvents.push(event);
  }

  return {
    backup: {
      ...backup,
      events: sanitizedEvents,
    },
    documentsCopied: docIds.size,
    documentsMasked: maskedDocIds.size,
  };
}

/**
 * Rebinds a workload definition to `targetProjectId`, pauses it by default
 * (`enabled: false`), and strips webhook/signing secrets so a clone cannot
 * trigger production external side effects.
 */
export function sanitizeWorkloadForClone<T extends Record<string, unknown>>(
  workload: T,
  targetProjectId: string,
  pauseWorkloads: boolean,
): T {
  const cleaned: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(workload)) {
    if (WORKLOAD_SECRET_KEYS.has(key)) continue;
    cleaned[key] = value;
  }
  cleaned.projectId = targetProjectId;
  if (pauseWorkloads) {
    cleaned.enabled = false;
  }
  return cleaned as T;
}
