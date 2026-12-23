import { Data, Effect } from "effect";
import type { CapacityProvider, ZelavisCapacityNode, ZelavisCapacityProvisionInput } from "../core/provider/index.js";
import { integration, unwrapFailure } from "../core/runtime/effect-boundary.js";
import { decryptSecret, encryptSecret, type EncryptedSecret } from "../edge/acme-crypto.js";
import type { ZelavisSystemStore, ZelavisSystemStoreValue } from "../system-store.js";

/**
 * Cloud capacity for the Platform: one provider connection and the requests made through it.
 *
 * Authority. Fabric alone decides allocation, placement, draining and fencing. This
 * controller only asks a provisioning engine for machines and releases them; a machine is
 * not a Node until enrollment verifies it (`ready` comes from the provider contract, which
 * reports ready only after enrollment). The capacity adapter is injected, never
 * imported, so no vendor client enters the runtime-neutral layers.
 *
 * The provider token is the one durable secret here. It is sealed (AES-256-GCM, key derived
 * from the Platform master secret and bound to this record's purpose), never returned, never
 * logged and never placed in first-boot data. Every use is audited with the acting principal;
 * a use that cannot be audited does not happen.
 *
 * Bounds. At most one connection; every string is length- and charset-checked; the audit
 * trail is bounded by retention pruning; nothing is retried here.
 */

export const CLOUD_CONNECTION_NAMESPACE = "fabric.cloud-connection.v1";
export const CLOUD_AUDIT_NAMESPACE = "fabric.cloud-audit.v1";
export const CLOUD_POLICY_NAMESPACE = "fabric.cloud-policy.v1";
export const CLOUD_SCALING_NAMESPACE = "fabric.cloud-scaling.v1";
const SCALING_KEY = "default";
const ADOPT_CONVENIENCES_KEY = "adopt-conveniences";
const PROMOTION_EPOCH_KEY = "promotion-epoch";
const LAST_REQUEST_KEY = "last-request";
const LAST_RELEASE_KEY = "last-release";
/** A shortfall must hold this long before a machine is requested: sustained need, not a spike. */
export const SCALE_OUT_SUSTAIN_MS = 2 * 60_000;
/** A machine must stay drained and fenced in Fabric this long before automatic scale-in releases it. */
export const SCALE_IN_SUSTAIN_MS = 10 * 60_000;
export const MAX_SCALING_MACHINES = 20;
export const MAX_SCALING_COOLDOWN_MINUTES = 24 * 60;
const CONNECTION_KEY = "default";
const SEAL_PURPOSE = "cloud-provider-token";
const MAX_TOKEN_LENGTH = 512;
const TOKEN = /^[\x21-\x7e]{16,512}$/;
const LABEL = /^[A-Za-z0-9][A-Za-z0-9 ._-]{0,63}$/;
const REQUEST_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const NODE_ID = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const AUDIT_RETENTION_MS = 90 * 24 * 60 * 60_000;
const AUDIT_PRUNE_PAGE = 50;

/** Providers the Platform can connect. Adding one is a deliberate change, not a runtime string. */
export const CLOUD_PROVIDERS = ["hetzner", "webhook"] as const;
export type CloudProviderId = (typeof CLOUD_PROVIDERS)[number];

export type CloudCapacityCode =
  | "policy-missing" | "policy-conflict" | "invalid-request" | "not-connected" | "already-connected" | "has-nodes" | "audit-unavailable" | "provider-failed" | "stale-epoch";

export class CloudCapacityError extends Data.TaggedError("CloudCapacityError")<{
  readonly code: CloudCapacityCode;
  readonly message: string;
  readonly cause?: unknown;
}> {}

const fail = (code: CloudCapacityCode, message: string, cause?: unknown) =>
  Effect.fail(new CloudCapacityError({ code, message, ...(cause === undefined ? {} : { cause }) }));

export interface CloudCapacityPolicy {
  readonly location: string;
  readonly image: string;
  readonly maxNodes: number;
  readonly allowedLocations?: readonly string[];
  readonly machineClasses: readonly {
    readonly name: string;
    readonly cpuCores: number;
    readonly memoryBytes: number;
    readonly diskBytes: number;
  }[];
}

const MAX_CLASSES = 16;
const MAX_NODES = 100;

/** Validates the operator's machine policy at both the write and persisted-read boundaries. */
export const parseCloudPolicy = (value: unknown): Effect.Effect<CloudCapacityPolicy, CloudCapacityError> => Effect.gen(function* () {
  const parsed = typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {};
  const text = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0 && v.length <= 128 && !/[\x00-\x1f\x7f]/.test(v);
  const positive = (v: unknown) => typeof v === "number" && Number.isSafeInteger(v) && v > 0;
  const classes = Array.isArray(parsed.machineClasses) ? parsed.machineClasses : [];
  if (!text(parsed.location) || !text(parsed.image) || !positive(parsed.maxNodes) || (parsed.maxNodes as number) > MAX_NODES ||
      classes.length < 1 || classes.length > MAX_CLASSES ||
      classes.some(c => typeof c !== "object" || c === null || !text(c.name) || !(typeof c.cpuCores === "number" && Number.isFinite(c.cpuCores) && c.cpuCores > 0 && c.cpuCores <= Number.MAX_SAFE_INTEGER) || !positive(c.memoryBytes) || !positive(c.diskBytes)) ||
      new Set(classes.map(c => c.name)).size !== classes.length ||
      (parsed.allowedLocations !== undefined && !(Array.isArray(parsed.allowedLocations) && parsed.allowedLocations.length >= 1 && parsed.allowedLocations.length <= 16 && parsed.allowedLocations.every(text)))) {
    return yield* fail("invalid-request", `The cloud policy needs location and image (1 to 128 characters), maxNodes (1 to ${MAX_NODES}) and 1 to ${MAX_CLASSES} uniquely named machineClasses with positive cpuCores and positive whole memoryBytes and diskBytes; allowedLocations has 1 to 16 names.`);
  }
  return {
    location: parsed.location, image: parsed.image, maxNodes: parsed.maxNodes as number,
    ...(parsed.allowedLocations === undefined ? {} : { allowedLocations: [...parsed.allowedLocations as string[]] }),
    machineClasses: classes.map(c => ({ name: c.name, cpuCores: c.cpuCores, memoryBytes: c.memoryBytes, diskBytes: c.diskBytes })),
  };
});

/** What an operator may see of the connection: never the token or its ciphertext. */
export interface CloudConnectionSummary {
  readonly provider: CloudProviderId;
  readonly label: string;
  readonly connectedAt: number;
  readonly connectedBy: string;
  /** Last four characters, enough to tell two tokens apart. */
  readonly tokenHint: string;
  readonly endpoint?: string;
}

interface ConnectionRecord extends CloudConnectionSummary {
  readonly sealed: EncryptedSecret;
}

/**
 * Whether Zelavis may spend money by itself. Separate from the connection on purpose:
 * connecting a provider lets a person request machines, consent lets the Platform do it.
 * Absent means no consent.
 */
export interface CloudScalingSettings {
  readonly consent: boolean;
  /** Most machines this Platform will have created at once, automatic or not. */
  readonly maxMachines: number;
  /** Least time between two automatic requests. */
  readonly cooldownMinutes: number;
  readonly updatedAt: number;
  readonly updatedBy: string;
}

export const DEFAULT_SCALING: CloudScalingSettings = { consent: false, maxMachines: 1, cooldownMinutes: 15, updatedAt: 0, updatedBy: "" };

/** Why the last look at demand did or did not request a machine. */
export type CloudScaleOutOutcome =
  | "idle" | "no-provider" | "no-consent" | "no-matching-class" | "waiting" | "booting" | "at-limit" | "cooling-down" | "requested" | "failed";

/** Why the last look at drained-and-fenced nodes did or did not release a cloud machine. */
export type CloudScaleInOutcome =
  | "idle" | "no-provider" | "no-consent" | "waiting" | "no-owned-machine" | "cooling-down" | "released" | "failed";

/** Classifies whether an active capacity shortfall can be resolved automatically or needs operator intervention. */
export type CloudShortfallReason =
  | "no-provider" | "no-consent" | "no-matching-class" | "at-policy-ceiling" | "provider-unavailable";

export interface CloudShortfallStatus {
  readonly unplaced: number;
  readonly fixable: boolean;
  readonly reason?: CloudShortfallReason;
  readonly detail: string;
  readonly since: number;
  readonly observedAt: number;
}

/**
 * Optional provider conveniences for adopted/existing servers. Stored and consented
 * separately from automatic scale-out so operators can use firewall/DNS automation
 * without authorizing Zelavis to spend money on new machines.
 */
export interface CloudAdoptConveniences {
  readonly firewall: boolean;
  readonly dns: boolean;
  readonly updatedAt: number;
  readonly updatedBy: string;
}

export const DEFAULT_ADOPT_CONVENIENCES: CloudAdoptConveniences = {
  firewall: false,
  dns: false,
  updatedAt: 0,
  updatedBy: "",
};

export interface CloudScalingStatus {
  readonly settings: CloudScalingSettings;
  readonly last?: { readonly outcome: CloudScaleOutOutcome; readonly at: number };
  readonly lastScaleIn?: { readonly outcome: CloudScaleInOutcome; readonly nodeId?: string; readonly at: number };
  readonly shortfall?: CloudShortfallStatus;
}

const isAdoptConveniences = (value: unknown): value is CloudAdoptConveniences => {
  if (value === null || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return typeof v.firewall === "boolean" && typeof v.dns === "boolean" &&
    Number.isFinite(v.updatedAt) && typeof v.updatedBy === "string";
};

const isScaling = (value: unknown): value is CloudScalingSettings => {
  if (value === null || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return typeof v.consent === "boolean" && Number.isInteger(v.maxMachines) && Number.isInteger(v.cooldownMinutes) &&
    Number.isFinite(v.updatedAt) && typeof v.updatedBy === "string";
};

export interface CloudProviderConfig {
  readonly provider: CloudProviderId;
  readonly token: string;
  readonly endpoint?: string;
}

export interface CloudCapacityOptions {
  readonly store: ZelavisSystemStore;
  /** The Platform master secret; the sealing key is derived from it and the record's purpose. */
  readonly masterSecret: string;
  readonly platformId: string;
  /** Builds the provisioning engine for a connection. `firstBoot` mints the machine's enrollment. */
  readonly buildProvider: (config: CloudProviderConfig, firstBoot: (nodeId: string) => Promise<string>, policy: CloudCapacityPolicy) => CapacityProvider | Promise<CapacityProvider>;
  /** Mints the single-use enrollment token for a machine and returns its first-boot script. */
  readonly firstBootFor: (nodeId: string) => Promise<string>;
  readonly now?: () => number;
}

const sealKey = (masterSecret: string) => `${masterSecret}\u0000${SEAL_PURPOSE}`;
const asValue = (value: unknown) => value as ZelavisSystemStoreValue;

const isWebhookEndpoint = (value: unknown): value is string => {
  if (typeof value !== "string" || value.length > 2048) return false;
  try {
    const url = new URL(value);
    return url.protocol === "https:" && !url.username && !url.password && !url.search && !url.hash;
  } catch { return false; } // URL syntax is untrusted persisted input.
};

const isConnection = (value: unknown): value is ConnectionRecord => {
  if (value === null || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return (CLOUD_PROVIDERS as readonly string[]).includes(v.provider as string) && typeof v.label === "string" &&
    Number.isFinite(v.connectedAt) && typeof v.connectedBy === "string" && typeof v.tokenHint === "string" &&
    typeof v.sealed === "object" && v.sealed !== null &&
    (v.provider === "webhook" ? isWebhookEndpoint(v.endpoint) : v.endpoint === undefined);
};

const summarize = ({ sealed: _sealed, ...summary }: ConnectionRecord): CloudConnectionSummary => summary;

export function createCloudCapacityController(options: CloudCapacityOptions) {
  const { store } = options;
  const now = options.now ?? (() => Date.now());

  const readRecord = integration(() => store.get(CLOUD_CONNECTION_NAMESPACE, CONNECTION_KEY)).pipe(
    Effect.flatMap((record) => record === undefined || isConnection(record.value)
      ? Effect.succeed(record === undefined ? undefined : (record.value as unknown as ConnectionRecord))
      : fail("provider-failed", "The stored cloud connection is malformed.")),
    Effect.mapError((error) => error instanceof CloudCapacityError ? error
      : new CloudCapacityError({ code: "provider-failed", message: "The cloud connection could not be read.", cause: error })),
  );

  const audit = (principalId: string, action: string, detail: Readonly<Record<string, string>> = {}) =>
    Effect.gen(function* () {
      const at = now();
      const id = `${String(at).padStart(15, "0")}-${crypto.randomUUID()}`;
      yield* integration(() => store.set(CLOUD_AUDIT_NAMESPACE, id, asValue({ at, principalId, action, ...detail }))).pipe(
        Effect.mapError(() => new CloudCapacityError({ code: "audit-unavailable", message: "The action was not run because it could not be recorded." })),
      );
      // Old records are pruned oldest first and best effort: a failed prune never blocks the action.
      yield* integration(() => store.page(CLOUD_AUDIT_NAMESPACE, { limit: AUDIT_PRUNE_PAGE })).pipe(
        Effect.flatMap((page) => Effect.forEach(
          page.records.filter((record) => (record.value as { at?: number }).at !== undefined && at - (record.value as { at: number }).at > AUDIT_RETENTION_MS),
          (record) => integration(() => store.delete(CLOUD_AUDIT_NAMESPACE, record.key)),
          { concurrency: 4, discard: true },
        )),
        Effect.catch(() => Effect.void),
      );
    });

  const readPolicy = Effect.gen(function* () {
    const record = yield* integration(() => store.get(CLOUD_POLICY_NAMESPACE, "default")).pipe(
      Effect.mapError(() => new CloudCapacityError({ code: "provider-failed", message: "The capacity policy could not be read." })),
    );
    if (record === undefined) return { policy: null, record: undefined };
    const value: unknown = record.value;
    const fields = typeof value === "object" && value !== null && !Array.isArray(value) ? value as Record<string, unknown> : {};
    if (fields.schemaVersion !== 1 ||
        typeof fields.updatedAt !== "number" || !Number.isSafeInteger(fields.updatedAt) || fields.updatedAt < 1 || typeof fields.updatedBy !== "string") {
      return yield* fail("provider-failed", "The stored capacity policy is malformed.");
    }
    const policy = yield* parseCloudPolicy(fields.policy).pipe(Effect.mapError(() => new CloudCapacityError({ code: "provider-failed", message: "The stored capacity policy is malformed." })));
    return { policy, updatedAt: fields.updatedAt, record };
  });

  const providerOf = (config: CloudProviderConfig) => Effect.gen(function* () {
    const { policy } = yield* readPolicy;
    if (policy === null) return yield* fail("policy-missing", "Set the capacity policy first.");
    return yield* integration(() => options.buildProvider(config, options.firstBootFor, policy)).pipe(
      Effect.mapError(error => {
        const cause = unwrapFailure(error);
        return new CloudCapacityError({ code: "provider-failed", message: cause instanceof Error && cause.message === "The cloud bundle could not be loaded." ? cause.message : "The cloud provider could not be prepared." });
      }),
    );
  });

  /** The connection and an engine built from its token, which exists only for the call. */
  const connected = Effect.gen(function* () {
    const record = yield* readRecord;
    if (record === undefined) return yield* fail("not-connected", "No cloud provider is connected.");
    const token = yield* Effect.try({
      try: () => decryptSecret(record.sealed, sealKey(options.masterSecret)),
      catch: (cause) => new CloudCapacityError({ code: "provider-failed", message: "The stored provider token could not be opened.", cause }),
    });
    return { record, provider: yield* providerOf({ provider: record.provider, token, ...(record.endpoint ? { endpoint: record.endpoint } : {}) }) };
  });

  let shortfallSince: number | undefined;
  let activeShortfall: CloudShortfallStatus | undefined;
  let lastLook: { outcome: CloudScaleOutOutcome; at: number } | undefined;
  const drainedSince = new Map<string, number>();
  let lastScaleIn: { outcome: CloudScaleInOutcome; nodeId?: string; at: number } | undefined;

  const readScaling = integration(() => store.get(CLOUD_SCALING_NAMESPACE, SCALING_KEY)).pipe(
    Effect.flatMap((record) => record === undefined ? Effect.succeed(DEFAULT_SCALING)
      : isScaling(record.value) ? Effect.succeed(record.value as CloudScalingSettings)
      : fail("provider-failed", "The stored scaling settings are malformed.")),
    Effect.mapError((error) => error instanceof CloudCapacityError ? error
      : new CloudCapacityError({ code: "provider-failed", message: "The scaling settings could not be read.", cause: error })),
  );

  const readAdoptConveniences = integration(() => store.get(CLOUD_SCALING_NAMESPACE, ADOPT_CONVENIENCES_KEY)).pipe(
    Effect.flatMap((record) => record === undefined ? Effect.succeed(DEFAULT_ADOPT_CONVENIENCES)
      : isAdoptConveniences(record.value) ? Effect.succeed(record.value as CloudAdoptConveniences)
      : fail("provider-failed", "The stored adopt convenience settings are malformed.")),
    Effect.mapError((error) => error instanceof CloudCapacityError ? error
      : new CloudCapacityError({ code: "provider-failed", message: "The adopt convenience settings could not be read.", cause: error })),
  );

  const wrap = <A>(action: () => Promise<A> | A) =>
    integration(() => action()).pipe(
      Effect.mapError((cause) => new CloudCapacityError({ code: "provider-failed", message: cause.message, cause })),
    );

  return {
    policy: () => readPolicy.pipe(Effect.map(({ policy, updatedAt }) => ({ policy, ...(updatedAt === undefined ? {} : { updatedAt }) }))),

    setPolicy: (input: unknown, principalId: string, expectedUpdatedAt?: number) => Effect.gen(function* () {
      const policy = yield* parseCloudPolicy(input).pipe(Effect.mapError(error => new CloudCapacityError({ code: "invalid-request", message: error.message })));
      const current = yield* readPolicy;
      if (expectedUpdatedAt !== undefined && (!Number.isSafeInteger(expectedUpdatedAt) || expectedUpdatedAt < 1)) return yield* fail("invalid-request", "expectedUpdatedAt must be a positive safe integer.");
      if (expectedUpdatedAt !== undefined && expectedUpdatedAt !== current.updatedAt) return yield* fail("policy-conflict", "The policy changed; reload it.");
      const updatedAt = Math.max(now(), (current.updatedAt ?? 0) + 1);
      if (!Number.isSafeInteger(updatedAt)) return yield* fail("invalid-request", "The policy revision is exhausted.");
      yield* audit(principalId, "policy.set");
      const value = asValue({ schemaVersion: 1, policy, updatedAt, updatedBy: principalId });
      const saved = yield* integration(() => current.record === undefined
        ? store.setIfAbsent(CLOUD_POLICY_NAMESPACE, "default", value)
        : store.compareAndSet(CLOUD_POLICY_NAMESPACE, "default", current.record.updatedAt, value, current.record.value)).pipe(
        Effect.map(result => result !== undefined && (!("created" in result) || result.created)),
        Effect.mapError(() => new CloudCapacityError({ code: "provider-failed", message: "The capacity policy could not be stored." })),
      );
      if (!saved) return yield* fail("policy-conflict", "The policy changed; reload it.");
      return { policy, updatedAt };
    }),

    connection: () => readRecord.pipe(Effect.map((record) => record === undefined ? undefined : summarize(record))),

    connect: (input: { readonly provider: string; readonly token: string; readonly label?: string; readonly endpoint?: string; readonly principalId: string }) =>
      Effect.gen(function* () {
        if (!(CLOUD_PROVIDERS as readonly string[]).includes(input.provider)) {
          return yield* fail("invalid-request", `The cloud provider must be one of: ${CLOUD_PROVIDERS.join(", ")}.`);
        }
        if (typeof input.token !== "string" || !TOKEN.test(input.token) || input.token.length > MAX_TOKEN_LENGTH) {
          return yield* fail("invalid-request", "The provider token has an unexpected shape.");
        }
        let endpoint: string | undefined;
        if (input.provider === "webhook") {
          if (input.token.length < 32) return yield* fail("invalid-request", "A signing secret needs 32 to 512 printable characters.");
          try {
            const url = new URL(input.endpoint ?? "");
            if (url.protocol !== "https:" || url.username || url.password || url.hash || url.search || url.href.length > 2048) return yield* fail("invalid-request", "The webhook endpoint must be an HTTPS URL without credentials, query or fragment (at most 2048 characters).");
            endpoint = url.href;
          } catch { return yield* fail("invalid-request", "An HTTPS webhook endpoint is required."); }
        } else if (input.endpoint !== undefined) return yield* fail("invalid-request", "Only the webhook provider accepts an endpoint.");
        const label = input.label ?? input.provider;
        if (!LABEL.test(label)) return yield* fail("invalid-request", "The label has characters that are not allowed.");
        if ((yield* readRecord) !== undefined) return yield* fail("already-connected", "A cloud provider is already connected; disconnect it first.");
        const provider = input.provider as CloudProviderId;
        // The token is proved by use before it is kept: a token that cannot list is not stored.
        yield* audit(input.principalId, "connect", { provider });
        const engine = yield* providerOf({ provider, token: input.token, ...(endpoint ? { endpoint } : {}) });
        yield* wrap(() => engine.list());
        const record: ConnectionRecord = {
          provider, label, ...(endpoint ? { endpoint } : {}), connectedAt: now(), connectedBy: input.principalId,
          tokenHint: input.token.slice(-4),
          sealed: encryptSecret(input.token, sealKey(options.masterSecret)),
        };
        const created = yield* integration(() => store.setIfAbsent(CLOUD_CONNECTION_NAMESPACE, CONNECTION_KEY, asValue(record))).pipe(
          Effect.mapError((cause) => new CloudCapacityError({ code: "provider-failed", message: "The connection could not be stored.", cause })),
        );
        if (!created.created) return yield* fail("already-connected", "A cloud provider is already connected; disconnect it first.");
        return summarize(record);
      }),

    /** Removes the token. Refused while machines this Platform created still exist, because releasing them needs it. */
    disconnect: (principalId: string) => Effect.gen(function* () {
      const { record, provider } = yield* connected;
      yield* audit(principalId, "disconnect", { provider: record.provider });
      const nodes = yield* wrap(() => provider.list());
      if (nodes.length > 0) return yield* fail("has-nodes", `${nodes.length} machine(s) created by this Platform still exist; release them first.`);
      yield* integration(() => store.delete(CLOUD_CONNECTION_NAMESPACE, CONNECTION_KEY)).pipe(
        Effect.mapError((cause) => new CloudCapacityError({ code: "provider-failed", message: "The connection could not be removed.", cause })),
      );
      // Consent belongs to the connection it was given for: a later connection starts without it.
      yield* Effect.forEach([SCALING_KEY, ADOPT_CONVENIENCES_KEY, PROMOTION_EPOCH_KEY, LAST_REQUEST_KEY, LAST_RELEASE_KEY], (key) => integration(() => store.delete(CLOUD_SCALING_NAMESPACE, key)), { discard: true }).pipe(
        Effect.mapError((cause) => new CloudCapacityError({ code: "provider-failed", message: "The scaling settings could not be removed.", cause })),
      );
      shortfallSince = undefined;
      activeShortfall = undefined;
      drainedSince.clear();
    }),

    /**
     * Rotates the stored provider token when a standby control plane is promoted.
     * Fenced by a strictly increasing `promotionEpoch`, proves the new token by
     * listing before overwriting, seals it under the Platform master secret, and
     * audits the rotation without recording either token.
     */
    rotateTokenOnPromotion: (input: { readonly newToken: string; readonly promotionEpoch: number; readonly principalId: string }) =>
      Effect.gen(function* () {
        if (!Number.isSafeInteger(input.promotionEpoch) || input.promotionEpoch < 1) {
          return yield* fail("invalid-request", "promotionEpoch must be a positive safe integer.");
        }
        if (typeof input.newToken !== "string" || !TOKEN.test(input.newToken) || input.newToken.length > MAX_TOKEN_LENGTH) {
          return yield* fail("invalid-request", "The replacement provider token has an unexpected shape.");
        }
        const record = yield* readRecord;
        if (record === undefined) return yield* fail("not-connected", "No cloud provider is connected.");
        if (record.provider === "webhook" && input.newToken.length < 32) {
          return yield* fail("invalid-request", "A webhook signing secret needs 32 to 512 printable characters.");
        }
        const epochRecord = yield* integration(() => store.get(CLOUD_SCALING_NAMESPACE, PROMOTION_EPOCH_KEY)).pipe(
          Effect.mapError((cause) => new CloudCapacityError({ code: "provider-failed", message: "The promotion epoch could not be read.", cause })),
        );
        const currentEpoch = typeof epochRecord?.value === "number" && Number.isSafeInteger(epochRecord.value) ? epochRecord.value : 0;
        if (input.promotionEpoch <= currentEpoch) {
          return yield* fail("stale-epoch", `Promotion epoch ${input.promotionEpoch} is stale (current epoch is ${currentEpoch}).`);
        }
        const rotatedAt = now();
        const nextHint = input.newToken.slice(-4);
        yield* audit(input.principalId, "rotate-on-promotion", {
          provider: record.provider,
          promotionEpoch: String(input.promotionEpoch),
          previousHint: record.tokenHint,
          nextHint,
        });
        const engine = yield* providerOf({
          provider: record.provider,
          token: input.newToken,
          ...(record.endpoint ? { endpoint: record.endpoint } : {}),
        });
        yield* wrap(() => engine.list());
        const updated: ConnectionRecord = {
          ...record,
          tokenHint: nextHint,
          sealed: encryptSecret(input.newToken, sealKey(options.masterSecret)),
        };
        yield* integration(() => store.set(CLOUD_CONNECTION_NAMESPACE, CONNECTION_KEY, asValue(updated))).pipe(
          Effect.mapError((cause) => new CloudCapacityError({ code: "provider-failed", message: "The rotated token could not be stored.", cause })),
        );
        yield* integration(() => store.set(CLOUD_SCALING_NAMESPACE, PROMOTION_EPOCH_KEY, asValue(input.promotionEpoch))).pipe(
          Effect.mapError((cause) => new CloudCapacityError({ code: "provider-failed", message: "The promotion epoch could not be stored.", cause })),
        );
        return { summary: summarize(updated), promotionEpoch: input.promotionEpoch, rotatedAt };
      }),

    adoptConveniences: (): Effect.Effect<CloudAdoptConveniences, CloudCapacityError> => readAdoptConveniences,

    /** Enables or disables firewall/DNS adopt conveniences separately from paid scale-out consent. */
    setAdoptConveniences: (input: { readonly firewall: boolean; readonly dns: boolean; readonly principalId: string }) =>
      Effect.gen(function* () {
        if (typeof input.firewall !== "boolean" || typeof input.dns !== "boolean") {
          return yield* fail("invalid-request", "firewall and dns must be booleans.");
        }
        if ((yield* readRecord) === undefined) return yield* fail("not-connected", "No cloud provider is connected.");
        yield* audit(input.principalId, "adopt-conveniences.set", {
          firewall: String(input.firewall),
          dns: String(input.dns),
        });
        const conveniences: CloudAdoptConveniences = {
          firewall: input.firewall,
          dns: input.dns,
          updatedAt: now(),
          updatedBy: input.principalId,
        };
        yield* integration(() => store.set(CLOUD_SCALING_NAMESPACE, ADOPT_CONVENIENCES_KEY, asValue(conveniences))).pipe(
          Effect.mapError((cause) => new CloudCapacityError({ code: "provider-failed", message: "The adopt convenience settings could not be stored.", cause })),
        );
        return conveniences;
      }),

    scaling: (): Effect.Effect<CloudScalingStatus, CloudCapacityError> =>
      readScaling.pipe(Effect.map((settings) => ({
        settings,
        ...(lastLook ? { last: lastLook } : {}),
        ...(lastScaleIn ? { lastScaleIn } : {}),
        ...(activeShortfall ? { shortfall: activeShortfall } : {}),
      }))),

    /** Records whether Zelavis may request machines by itself, and within which limits. */
    setScaling: (input: { readonly consent: boolean; readonly maxMachines: number; readonly cooldownMinutes: number; readonly principalId: string }) =>
      Effect.gen(function* () {
        if (typeof input.consent !== "boolean") return yield* fail("invalid-request", "consent must be true or false.");
        if (!Number.isInteger(input.maxMachines) || input.maxMachines < 1 || input.maxMachines > MAX_SCALING_MACHINES) {
          return yield* fail("invalid-request", `maxMachines must be a whole number from 1 to ${MAX_SCALING_MACHINES}.`);
        }
        if (!Number.isInteger(input.cooldownMinutes) || input.cooldownMinutes < 1 || input.cooldownMinutes > MAX_SCALING_COOLDOWN_MINUTES) {
          return yield* fail("invalid-request", `cooldownMinutes must be a whole number from 1 to ${MAX_SCALING_COOLDOWN_MINUTES}.`);
        }
        if ((yield* readRecord) === undefined) return yield* fail("not-connected", "No cloud provider is connected.");
        yield* audit(input.principalId, input.consent ? "scaling-enable" : "scaling-disable", {
          maxMachines: String(input.maxMachines), cooldownMinutes: String(input.cooldownMinutes),
        });
        const settings: CloudScalingSettings = {
          consent: input.consent, maxMachines: input.maxMachines, cooldownMinutes: input.cooldownMinutes,
          updatedAt: now(), updatedBy: input.principalId,
        };
        yield* integration(() => store.set(CLOUD_SCALING_NAMESPACE, SCALING_KEY, asValue(settings))).pipe(
          Effect.mapError((cause) => new CloudCapacityError({ code: "provider-failed", message: "The scaling settings could not be stored.", cause })),
        );
        if (!input.consent) {
          shortfallSince = undefined;
          drainedSince.clear();
        }
        return settings;
      }),

    /**
     * Fabric's demand signal: how many replicas could not be placed for lack of capacity.
     * Called on every reconcile, so it is cheap when there is nothing to do. It requests at
     * most one machine, only with consent, only after the shortfall has held for
     * `SCALE_OUT_SUSTAIN_MS`, never while a machine is still booting, never past the limit
     * and never inside the cooldown. It does not fail: the outcome says what happened, and a
     * failure to ask is audited like any other use of the token.
     */
    observeShortfall: (unplaced: number, demand?: ZelavisCapacityProvisionInput["resources"]): Effect.Effect<CloudScaleOutOutcome> => Effect.gen(function* () {
      const at = now();
      const setShortfall = (fixable: boolean, detail: string, reason?: CloudShortfallReason) => {
        const since = activeShortfall?.since ?? shortfallSince ?? at;
        activeShortfall = {
          unplaced,
          fixable,
          ...(reason === undefined ? {} : { reason }),
          detail,
          since,
          observedAt: at,
        };
      };
      const decide = Effect.gen(function* () {
        if (unplaced <= 0) {
          shortfallSince = undefined;
          activeShortfall = undefined;
          return "idle" as const;
        }
        // Demand cancels pending scale-in watches immediately.
        drainedSince.clear();
        if ((yield* readRecord) === undefined) {
          setShortfall(false, "Connect a cloud provider or enroll a server manually to satisfy unplaced demand.", "no-provider");
          return "no-provider" as const;
        }
        const settings = yield* readScaling;
        if (!settings.consent) {
          setShortfall(false, "Automatic scale-out consent is disabled; enable scale-out or request capacity manually.", "no-consent");
          return "no-consent" as const;
        }
        const { policy } = yield* readPolicy;
        if (policy !== null && demand !== undefined) {
          const fits = policy.machineClasses.some((candidate) =>
            candidate.cpuCores >= (demand.cpuCores ?? 0) &&
            candidate.memoryBytes >= (demand.memoryBytes ?? 0) &&
            candidate.diskBytes >= (demand.diskBytes ?? 0));
          if (!fits) {
            setShortfall(false, "No approved machine class in the capacity policy can fit the requested workload resources.", "no-matching-class");
            return "no-matching-class" as const;
          }
        }
        shortfallSince ??= at;
        if (at - shortfallSince < SCALE_OUT_SUSTAIN_MS) {
          setShortfall(true, "Waiting for sustained demand window before requesting a new machine.");
          return "waiting" as const;
        }
        const { provider } = yield* connected;
        yield* audit("autoscaler", "nodes.list");
        const machines = yield* wrap(() => provider.list());
        if (machines.some((machine) => machine.state === "provisioning")) {
          setShortfall(true, "A newly requested machine is still booting and enrolling.");
          return "booting" as const;
        }
        const ceiling = policy === null ? settings.maxMachines : Math.min(settings.maxMachines, policy.maxNodes);
        if (machines.length >= ceiling) {
          setShortfall(false, `Cloud capacity ceiling (${ceiling} machine${ceiling === 1 ? "" : "s"}) is reached; raise the policy/scaling cap or enroll hardware.`, "at-policy-ceiling");
          return "at-limit" as const;
        }
        const cooldownMs = settings.cooldownMinutes * 60_000;
        const last = yield* integration(() => store.get(CLOUD_SCALING_NAMESPACE, LAST_REQUEST_KEY)).pipe(
          Effect.mapError((cause) => new CloudCapacityError({ code: "provider-failed", message: "The last request could not be read.", cause })),
        );
        const lastAt = typeof last?.value === "number" ? last.value : 0;
        if (at - lastAt < cooldownMs) {
          setShortfall(true, "Waiting for scale-out cooldown before requesting another machine.");
          return "cooling-down" as const;
        }
        // Written before asking: if the ask fails the cooldown still holds, so a refusing cloud is not hammered.
        yield* integration(() => store.set(CLOUD_SCALING_NAMESPACE, LAST_REQUEST_KEY, asValue(at))).pipe(
          Effect.mapError((cause) => new CloudCapacityError({ code: "provider-failed", message: "The request time could not be stored.", cause })),
        );
        yield* audit("autoscaler", "provision", { requestId: `auto-${Math.floor(at / cooldownMs)}`, shortfall: String(unplaced) });
        yield* wrap(() => provider.provision({
          requestId: `auto-${Math.floor(at / cooldownMs)}`,
          platformId: options.platformId,
          ...(demand === undefined ? {} : { resources: demand }),
        }));
        setShortfall(true, "Requested a replacement machine to satisfy unplaced capacity.");
        return "requested" as const;
      });
      const outcome = yield* decide.pipe(Effect.catch(() => {
        setShortfall(false, "The cloud provider rejected or could not fulfill the scale-out request.", "provider-unavailable");
        return Effect.succeed("failed" as const);
      }));
      if (outcome !== "idle") lastLook = { outcome, at };
      return outcome;
    }),

    /**
     * Fabric's drained-and-fenced signal for automatic scale-in.
     *
     * Only node ids that Fabric reports as completely drained AND fenced are passed here.
     * A node that leaves the list resets its clock immediately. Once a node has remained
     * continuously drained and fenced for `SCALE_IN_SUSTAIN_MS`, with scaling consent enabled
     * and outside the cooldown window, the controller verifies that the machine belongs to
     * this Platform's cloud provider (never releasing user-enrolled or adopted servers) and
     * releases at most one machine per pass, audited as `autoscaler`.
     */
    observeDrainedNodes: (drainedAndFencedNodeIds: readonly string[]): Effect.Effect<CloudScaleInOutcome> => Effect.gen(function* () {
      const at = now();
      let releasedNodeId: string | undefined;
      const decide = Effect.gen(function* () {
        const activeSet = new Set(drainedAndFencedNodeIds.filter((id) => typeof id === "string" && NODE_ID.test(id)));
        for (const known of [...drainedSince.keys()]) {
          if (!activeSet.has(known)) drainedSince.delete(known);
        }
        if (activeSet.size === 0 || shortfallSince !== undefined) return "idle" as const;
        if ((yield* readRecord) === undefined) return "no-provider" as const;
        const settings = yield* readScaling;
        if (!settings.consent) return "no-consent" as const;
        for (const id of activeSet) {
          if (!drainedSince.has(id)) drainedSince.set(id, at);
        }
        const matured = [...drainedSince.entries()]
          .filter(([id, since]) => activeSet.has(id) && at - since >= SCALE_IN_SUSTAIN_MS)
          .sort((left, right) => left[1] - right[1] || left[0].localeCompare(right[0]))
          .map(([id]) => id);
        if (matured.length === 0) return "waiting" as const;
        const { provider } = yield* connected;
        yield* audit("autoscaler", "nodes.list");
        const machines = yield* wrap(() => provider.list());
        const ownedIds = new Set(machines.map((machine) => machine.id));
        const target = matured.find((id) => ownedIds.has(id));
        if (target === undefined) return "no-owned-machine" as const;
        const cooldownMs = settings.cooldownMinutes * 60_000;
        const last = yield* integration(() => store.get(CLOUD_SCALING_NAMESPACE, LAST_RELEASE_KEY)).pipe(
          Effect.mapError((cause) => new CloudCapacityError({ code: "provider-failed", message: "The last release could not be read.", cause })),
        );
        const lastAt = typeof last?.value === "number" ? last.value : 0;
        if (at - lastAt < cooldownMs) return "cooling-down" as const;
        yield* integration(() => store.set(CLOUD_SCALING_NAMESPACE, LAST_RELEASE_KEY, asValue(at))).pipe(
          Effect.mapError((cause) => new CloudCapacityError({ code: "provider-failed", message: "The release time could not be stored.", cause })),
        );
        yield* audit("autoscaler", "release", { nodeId: target });
        yield* wrap(() => provider.release(target));
        drainedSince.delete(target);
        releasedNodeId = target;
        return "released" as const;
      });
      const outcome = yield* decide.pipe(Effect.catch(() => Effect.succeed("failed" as const)));
      if (outcome !== "idle") {
        lastScaleIn = { outcome, ...(releasedNodeId === undefined ? {} : { nodeId: releasedNodeId }), at };
      }
      return outcome;
    }),

    nodes: (principalId = "system"): Effect.Effect<readonly ZelavisCapacityNode[], CloudCapacityError> => Effect.gen(function* () {
      const { provider } = yield* connected;
      yield* audit(principalId, "nodes.list");
      return yield* wrap(() => provider.list());
    }),

    request: (input: { readonly requestId: string; readonly region?: string; readonly resources?: ZelavisCapacityProvisionInput["resources"]; readonly principalId: string }) =>
      Effect.gen(function* () {
        if (typeof input.requestId !== "string" || !REQUEST_ID.test(input.requestId)) {
          return yield* fail("invalid-request", "The request id has characters that are not allowed.");
        }
        const { provider } = yield* connected;
        yield* audit(input.principalId, "provision", { requestId: input.requestId });
        return yield* wrap(() => provider.provision({
          requestId: input.requestId,
          platformId: options.platformId,
          ...(input.region === undefined ? {} : { region: input.region }),
          ...(input.resources === undefined ? {} : { resources: input.resources }),
        }));
      }),

    release: (input: { readonly nodeId: string; readonly principalId: string }) => Effect.gen(function* () {
      if (typeof input.nodeId !== "string" || !NODE_ID.test(input.nodeId)) return yield* fail("invalid-request", "The node id has characters that are not allowed.");
      const { provider } = yield* connected;
      yield* audit(input.principalId, "release", { nodeId: input.nodeId });
      yield* wrap(() => provider.release(input.nodeId));
    }),

    /**
     * Replaces a machine whose single-use enrollment token expired before first boot.
     * Cloud `user_data` is immutable after creation, so this refuses already-enrolled
     * nodes, releases the orphaned machine, and provisions a fresh machine under a
     * new deterministic `replacementRequestId`.
     */
    replaceExpiredEnrollment: (input: {
      readonly expiredNodeId: string;
      readonly replacementRequestId: string;
      readonly region?: string;
      readonly resources?: ZelavisCapacityProvisionInput["resources"];
      readonly principalId: string;
    }) => Effect.gen(function* () {
      if (typeof input.expiredNodeId !== "string" || !NODE_ID.test(input.expiredNodeId)) {
        return yield* fail("invalid-request", "The expired node id has characters that are not allowed.");
      }
      if (typeof input.replacementRequestId !== "string" || !REQUEST_ID.test(input.replacementRequestId)) {
        return yield* fail("invalid-request", "The replacement request id has characters that are not allowed.");
      }
      const { provider } = yield* connected;
      const existing = yield* wrap(() => provider.get(input.expiredNodeId));
      if (existing?.state === "ready") {
        return yield* fail("invalid-request", `Node "${input.expiredNodeId}" is already enrolled and ready; drain and fence it instead of replacing.`);
      }
      yield* audit(input.principalId, "replace-expired-enrollment", {
        expiredNodeId: input.expiredNodeId,
        replacementRequestId: input.replacementRequestId,
      });
      if (existing !== undefined) {
        yield* wrap(() => provider.release(input.expiredNodeId));
      }
      return yield* wrap(() => provider.provision({
        requestId: input.replacementRequestId,
        platformId: options.platformId,
        ...(input.region === undefined ? {} : { region: input.region }),
        ...(input.resources === undefined ? {} : { resources: input.resources }),
      }));
    }),
  };
}

export type CloudCapacityController = ReturnType<typeof createCloudCapacityController>;
