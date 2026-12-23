import type { ZelavisPackageManifest } from "./manifest.js";

/** Isolation stage enforced for a package evaluation or isolated invocation. */
export type PluginIsolateStage = "worker-thread" | "process" | "oci" | "microvm";

/** Maximum JSON-serialized byte size accepted from an isolated worker response. */
export const MAX_ISOLATE_RESULT_BYTES = 1024 * 1024;

const FORBIDDEN_OBJECT_KEYS = new Set(["__proto__", "constructor", "prototype"]);

export class PluginIsolateTimeoutError extends Error {
  readonly packageName: string;
  readonly timeoutMs: number;

  constructor(packageName: string, timeoutMs: number) {
    super(`Isolated execution for "${packageName}" exceeded the ${timeoutMs} ms deadline and was terminated.`);
    this.name = "PluginIsolateTimeoutError";
    this.packageName = packageName;
    this.timeoutMs = timeoutMs;
  }
}

export class PluginIsolateOverloadError extends Error {
  readonly active: number;
  readonly queued: number;

  constructor(active: number, queued: number) {
    super(`Plugin isolate pool is overloaded (${active} active, ${queued} queued).`);
    this.name = "PluginIsolateOverloadError";
    this.active = active;
    this.queued = queued;
  }
}

export class PluginIsolateRevokedError extends Error {
  readonly packageName: string;

  constructor(packageName: string, reason = "authority was revoked") {
    super(`Isolated execution for "${packageName}" was rejected because ${reason}.`);
    this.name = "PluginIsolateRevokedError";
    this.packageName = packageName;
  }
}

export class PluginIsolateValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PluginIsolateValidationError";
  }
}

export class PluginIsolateCrashError extends Error {
  readonly packageName: string;

  constructor(packageName: string, detail: string) {
    super(`Isolated worker for "${packageName}" crashed: ${detail}`);
    this.name = "PluginIsolateCrashError";
    this.packageName = packageName;
  }
}

/**
 * Intersects the grants a package requests with the grants the host permits.
 *
 * Neither side can escalate past the other; wildcard `"*"` is never expanded
 * implicitly. Returns a deduplicated, sorted list of exact permission strings.
 */
export function intersectPluginGrants(
  requested: readonly string[],
  allowed: readonly string[],
): readonly string[] {
  const allowedSet = new Set(
    allowed
      .map((entry) => entry.trim())
      .filter((entry) => entry.length > 0 && entry !== "*"),
  );
  const intersected = new Set<string>();
  for (const raw of requested) {
    const grant = raw.trim();
    if (grant.length > 0 && grant !== "*" && allowedSet.has(grant)) {
      intersected.add(grant);
    }
  }
  return [...intersected].sort();
}

/**
 * Ensures every required grant is present in the effective intersected grant set.
 */
export function assertPluginGrantsSatisfied(
  required: readonly string[],
  effective: readonly string[],
  packageName: string,
): void {
  const effectiveSet = new Set(effective);
  const missing = required
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0 && !effectiveSet.has(entry));
  if (missing.length > 0) {
    throw new PluginIsolateValidationError(
      `Package "${packageName}" requires unapproved grants: ${missing.join(", ")}.`,
    );
  }
}

function assertSafeStructuredValue(value: unknown, depth: number, maxDepth: number): void {
  if (depth > maxDepth) {
    throw new PluginIsolateValidationError("Isolated worker returned an excessively nested value.");
  }
  if (value === null || value === undefined) return;
  const kind = typeof value;
  if (kind === "boolean" || kind === "string") return;
  if (kind === "number") {
    if (!Number.isFinite(value)) {
      throw new PluginIsolateValidationError("Isolated worker returned a non-finite number.");
    }
    return;
  }
  if (kind !== "object") {
    throw new PluginIsolateValidationError(`Isolated worker returned unsupported value type "${kind}".`);
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      assertSafeStructuredValue(item, depth + 1, maxDepth);
    }
    return;
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) {
    throw new PluginIsolateValidationError("Isolated worker returned a non-plain object.");
  }
  for (const key of Object.keys(value as Record<string, unknown>)) {
    if (FORBIDDEN_OBJECT_KEYS.has(key)) {
      throw new PluginIsolateValidationError(`Isolated worker returned forbidden key "${key}".`);
    }
    assertSafeStructuredValue((value as Record<string, unknown>)[key], depth + 1, maxDepth);
  }
}

/**
 * Validates an arbitrary JSON-compatible value returned from an isolated worker
 * for safe plain-object structure, bounded depth, and bounded serialized size.
 */
export function validateIsolatedPayload(
  value: unknown,
  maxBytes = MAX_ISOLATE_RESULT_BYTES,
): unknown {
  assertSafeStructuredValue(value, 0, 32);
  let serialized: string;
  try {
    serialized = JSON.stringify(value) ?? "null";
  } catch {
    throw new PluginIsolateValidationError("Isolated worker returned a non-serializable value.");
  }
  const byteLength = new TextEncoder().encode(serialized).byteLength;
  if (byteLength > maxBytes) {
    throw new PluginIsolateValidationError(
      `Isolated worker result (${byteLength} bytes) exceeds the ${maxBytes} byte limit.`,
    );
  }
  return value;
}

export interface PluginIsolateAdmissionResult {
  readonly packageName: string;
  readonly namespace?: string;
  readonly hasDefaultExport: boolean;
  readonly hasRegister: boolean;
  readonly hasSetup: boolean;
  readonly registered: {
    readonly routes: number;
    readonly commands: number;
    readonly menus: number;
    readonly events: number;
    readonly providers: readonly string[];
  };
  readonly effectiveGrants: readonly string[];
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function assertNonNegativeInt(value: unknown, field: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) {
    throw new PluginIsolateValidationError(`Isolated admission result field "${field}" must be a non-negative integer.`);
  }
  return value;
}

/**
 * Validates the structured admission report returned from a worker isolate
 * against the manifest the host asked it to evaluate.
 */
export function validatePluginIsolateAdmissionResult(
  raw: unknown,
  expected: {
    readonly packageName: string;
    readonly namespace?: string;
    readonly effectiveGrants: readonly string[];
    readonly maxBytes?: number;
  },
): PluginIsolateAdmissionResult {
  validateIsolatedPayload(raw, expected.maxBytes ?? MAX_ISOLATE_RESULT_BYTES);
  if (!isPlainRecord(raw)) {
    throw new PluginIsolateValidationError("Isolated admission result must be an object.");
  }
  if (raw.packageName !== expected.packageName) {
    throw new PluginIsolateValidationError(
      `Isolated admission result package mismatch: expected "${expected.packageName}".`,
    );
  }
  if (raw.namespace !== undefined && raw.namespace !== expected.namespace) {
    throw new PluginIsolateValidationError(
      `Package "${expected.packageName}" cannot override its manifest namespace.`,
    );
  }
  if (raw.forbiddenMenuExport === true) {
    throw new PluginIsolateValidationError(
      `Package "${expected.packageName}" must register menus with zelavis.plugins.ui.menus.create() from zelavis/sdk, not exported menu or menus fields.`,
    );
  }
  if (
    typeof raw.hasDefaultExport !== "boolean" ||
    typeof raw.hasRegister !== "boolean" ||
    typeof raw.hasSetup !== "boolean"
  ) {
    throw new PluginIsolateValidationError("Isolated admission result export flags are invalid.");
  }
  if (!isPlainRecord(raw.registered)) {
    throw new PluginIsolateValidationError("Isolated admission result is missing registration counts.");
  }
  const providersRaw = raw.registered.providers;
  if (!Array.isArray(providersRaw) || providersRaw.some((entry) => typeof entry !== "string")) {
    throw new PluginIsolateValidationError("Isolated admission result providers must be string names.");
  }
  return {
    packageName: expected.packageName,
    ...(expected.namespace !== undefined ? { namespace: expected.namespace } : {}),
    hasDefaultExport: raw.hasDefaultExport,
    hasRegister: raw.hasRegister,
    hasSetup: raw.hasSetup,
    registered: {
      routes: assertNonNegativeInt(raw.registered.routes, "registered.routes"),
      commands: assertNonNegativeInt(raw.registered.commands, "registered.commands"),
      menus: assertNonNegativeInt(raw.registered.menus, "registered.menus"),
      events: assertNonNegativeInt(raw.registered.events, "registered.events"),
      providers: [...providersRaw],
    },
    effectiveGrants: [...expected.effectiveGrants],
  };
}

export interface PluginIsolateAdmissionRequest {
  readonly manifest: ZelavisPackageManifest;
  readonly entrypoint: string;
  readonly configuration?: unknown;
  readonly timeoutMs: number;
  readonly requestedGrants?: readonly string[];
  readonly allowedGrants?: readonly string[];
  readonly isRevoked?: () => boolean;
}

export interface PluginIsolateEvaluator {
  readonly stage: PluginIsolateStage;
  preflight(request: PluginIsolateAdmissionRequest): Promise<PluginIsolateAdmissionResult>;
}

const GLOBAL_ISOLATE_KEY = Symbol.for("zelavis.plugin_isolate_evaluator");

export function setPluginIsolateEvaluator(evaluator: PluginIsolateEvaluator | undefined): void {
  (globalThis as Record<symbol, unknown>)[GLOBAL_ISOLATE_KEY] = evaluator;
}

export function getPluginIsolateEvaluator(): PluginIsolateEvaluator | undefined {
  return (globalThis as Record<symbol, unknown>)[GLOBAL_ISOLATE_KEY] as
    | PluginIsolateEvaluator
    | undefined;
}
