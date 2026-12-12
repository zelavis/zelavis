import { Effect } from "effect";
import {
  integration,
  integrationValue,
  present,
  unwrapFailure,
  type IntegrationFailure,
} from "../core/runtime/effect-boundary.js";
import type { ZelavisSystemStore, ZelavisSystemStoreValue } from "../system-store.js";
import type { ZelavisDeploymentBackendManager } from "./registry.js";

export const BACKEND_MIGRATION_PHASES = Object.freeze([
  "requested",
  "validating",
  "backing_up",
  "preparing_target",
  "restoring_target",
  "verifying",
  "ready_for_cutover",
  "cutting_over",
  "committed",
  "rolling_back",
  "rolled_back",
  "failed",
] as const);

export type BackendMigrationPhase = (typeof BACKEND_MIGRATION_PHASES)[number];

export interface BackendMigrationBackupArtifact {
  readonly backupId: string;
  readonly checksum: string;
  readonly encrypted: boolean;
}

export interface BackendMigrationVerificationResult {
  readonly healthy: boolean;
  readonly checksumMatched: boolean;
  readonly restartVerified: boolean;
  readonly detail?: string;
}

export interface BackendMigrationRecord {
  readonly migrationId: string;
  readonly projectId: string;
  readonly sourceBackend: string;
  readonly sourceIsolationMode?: string;
  readonly targetBackend: string;
  readonly targetIsolationMode?: string;
  readonly phase: BackendMigrationPhase;
  readonly phaseHistory: readonly BackendMigrationPhase[];
  readonly backup?: BackendMigrationBackupArtifact;
  readonly targetPrepared: boolean;
  readonly targetRestored: boolean;
  readonly verification?: BackendMigrationVerificationResult;
  readonly cutoverCommitted: boolean;
  readonly error?: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface BackendMigrationContext {
  readonly migrationId: string;
  readonly projectId: string;
  readonly sourceBackend: string;
  readonly sourceIsolationMode?: string;
  readonly targetBackend: string;
  readonly targetIsolationMode?: string;
}

export interface BackendMigrationHooks {
  readonly validateTarget?: (context: BackendMigrationContext) => Promise<void> | void;
  readonly backupSource: (context: BackendMigrationContext) => Promise<BackendMigrationBackupArtifact>;
  readonly prepareTarget: (context: BackendMigrationContext) => Promise<void>;
  readonly restoreTarget: (
    context: BackendMigrationContext,
    backup: BackendMigrationBackupArtifact,
  ) => Promise<void>;
  readonly verifyTarget: (
    context: BackendMigrationContext,
    backup: BackendMigrationBackupArtifact,
  ) => Promise<BackendMigrationVerificationResult>;
  readonly cutover: (context: BackendMigrationContext) => Promise<void>;
  readonly rollbackTarget: (context: BackendMigrationContext) => Promise<void>;
}

export class ZelavisBackendMigrationError extends Error {
  readonly code:
    | "invalid-request"
    | "target-unavailable"
    | "verification-failed"
    | "migration-failed"
    | "rollback-failed"
    | "not-found";
  readonly migrationId?: string;
  readonly phase?: BackendMigrationPhase;

  constructor(
    code: ZelavisBackendMigrationError["code"],
    message: string,
    options?: { readonly migrationId?: string; readonly phase?: BackendMigrationPhase },
  ) {
    super(message);
    this.name = "ZelavisBackendMigrationError";
    this.code = code;
    if (options?.migrationId !== undefined) this.migrationId = options.migrationId;
    if (options?.phase !== undefined) this.phase = options.phase;
  }
}

const STORE_NAMESPACE = "backend-migrations";
const MAX_LIST_LIMIT = 500;

function toStoreValue(value: BackendMigrationRecord): ZelavisSystemStoreValue {
  return JSON.parse(JSON.stringify(value)) as ZelavisSystemStoreValue;
}

function parseRecord(value: ZelavisSystemStoreValue | undefined): BackendMigrationRecord | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const record = value as Record<string, unknown>;
  if (
    typeof record.migrationId !== "string" ||
    typeof record.projectId !== "string" ||
    typeof record.sourceBackend !== "string" ||
    typeof record.targetBackend !== "string" ||
    typeof record.phase !== "string" ||
    !Array.isArray(record.phaseHistory)
  ) {
    return undefined;
  }
  return JSON.parse(JSON.stringify(record)) as BackendMigrationRecord;
}

function errorMessageOf(failure: unknown): string {
  const unwrapped = unwrapFailure(failure as IntegrationFailure);
  return unwrapped instanceof Error ? unwrapped.message : String(unwrapped);
}

/**
 * Durable Project deployment-backend migration controller.
 *
 * Persists every phase transition in the System Store before executing the next
 * step: `requested -> validating -> backing_up -> preparing_target ->
 * restoring_target -> verifying -> ready_for_cutover -> cutting_over ->
 * committed`, or `rolling_back -> rolled_back` on any pre-cutover failure so
 * source availability is preserved and interrupted migrations reconcile cleanly.
 */
export function createBackendMigrationController(options: {
  readonly store: ZelavisSystemStore;
  readonly backends: ZelavisDeploymentBackendManager;
  readonly now?: () => Date;
}) {
  const clock = options.now ?? (() => new Date());

  const saveRecord = (record: BackendMigrationRecord) =>
    integrationValue(options.store.set(STORE_NAMESPACE, record.migrationId, toStoreValue(record))).pipe(
      Effect.as(record),
    );

  const transition = (
    current: BackendMigrationRecord,
    phase: BackendMigrationPhase,
    patch: Partial<Omit<BackendMigrationRecord, "migrationId" | "projectId" | "sourceBackend" | "targetBackend" | "phase" | "phaseHistory" | "createdAt" | "updatedAt">> = {},
  ) =>
    saveRecord({
      ...current,
      ...patch,
      phase,
      phaseHistory: [...current.phaseHistory, phase],
      updatedAt: clock().toISOString(),
    });

  const rollbackRecord = (
    current: BackendMigrationRecord,
    context: BackendMigrationContext,
    hooks: BackendMigrationHooks,
    failureReason: string,
  ) =>
    Effect.gen(function* () {
      let record = yield* transition(current, "rolling_back", { error: failureReason });
      const rollbackAttempt = yield* Effect.exit(integration(() => hooks.rollbackTarget(context)));
      if (rollbackAttempt._tag === "Failure") {
        const rollbackMessage = errorMessageOf(rollbackAttempt.cause);
        record = yield* transition(record, "failed", {
          error: `${failureReason} (rollback failed: ${rollbackMessage})`,
        });
        return yield* Effect.fail(
          new ZelavisBackendMigrationError(
            "rollback-failed",
            `Migration "${record.migrationId}" failed and rollback did not complete: ${rollbackMessage}`,
            { migrationId: record.migrationId, phase: record.phase },
          ),
        );
      }
      record = yield* transition(record, "rolled_back", {
        targetPrepared: false,
        targetRestored: false,
        error: failureReason,
      });
      return record;
    });

  const readRecord = (migrationId: string) =>
    integrationValue(options.store.get(STORE_NAMESPACE, migrationId)).pipe(
      Effect.map((stored) => parseRecord(stored?.value)),
    );

  const runFromRecord = (
    initial: BackendMigrationRecord,
    hooks: BackendMigrationHooks,
    stopAfterPhase?: BackendMigrationPhase,
  ) =>
    Effect.gen(function* () {
      let record = initial;
      const context: BackendMigrationContext = {
        migrationId: record.migrationId,
        projectId: record.projectId,
        sourceBackend: record.sourceBackend,
        ...(record.sourceIsolationMode ? { sourceIsolationMode: record.sourceIsolationMode } : {}),
        targetBackend: record.targetBackend,
        ...(record.targetIsolationMode ? { targetIsolationMode: record.targetIsolationMode } : {}),
      };
      const targetLabel = record.targetIsolationMode
        ? `${record.targetBackend} (${record.targetIsolationMode})`
        : record.targetBackend;
      if (stopAfterPhase === record.phase) return record;

      if (record.phase === "requested") {
        record = yield* transition(record, "validating");
        const snapshots = yield* integration(() => options.backends.detect(record.targetBackend)).pipe(
          Effect.mapError((failure) => new ZelavisBackendMigrationError(
            "target-unavailable",
            `Target backend "${targetLabel}" could not be detected: ${errorMessageOf(failure)}`,
            { migrationId: record.migrationId, phase: "validating" },
          )),
        );
        const target = snapshots[0];
        if (!target || target.detection.state !== "ready") {
          const reason = target?.detection.error ?? `Target backend "${targetLabel}" is unavailable on this host.`;
          yield* rollbackRecord(record, context, hooks, reason);
          return yield* Effect.fail(
            new ZelavisBackendMigrationError(
              "target-unavailable",
              `Refusing migration to "${targetLabel}": ${reason}`,
              { migrationId: record.migrationId, phase: "rolled_back" },
            ),
          );
        }
        if (record.targetIsolationMode) {
          const modeOption = target.isolationModes?.find(
            (option) => option.id === record.targetIsolationMode,
          );
          if (!modeOption || modeOption.state !== "ready" || !modeOption.available) {
            const reason = modeOption?.error ??
              `Isolation mode "${record.targetIsolationMode}" on backend "${record.targetBackend}" is unavailable on this host.`;
            yield* rollbackRecord(record, context, hooks, reason);
            return yield* Effect.fail(
              new ZelavisBackendMigrationError(
                "target-unavailable",
                `Refusing migration to "${targetLabel}": ${reason}`,
                { migrationId: record.migrationId, phase: "rolled_back" },
              ),
            );
          }
        }
        if (hooks.validateTarget) {
          const check = yield* Effect.exit(integration(() => hooks.validateTarget!(context)));
          if (check._tag === "Failure") {
            const reason = errorMessageOf(check.cause);
            yield* rollbackRecord(record, context, hooks, reason);
            return yield* Effect.fail(
              new ZelavisBackendMigrationError("target-unavailable", reason, {
                migrationId: record.migrationId,
                phase: "rolled_back",
              }),
            );
          }
        }
        if (stopAfterPhase === "validating") return record;
      }

      if (record.phase === "validating") {
        record = yield* transition(record, "backing_up");
        const backupResult = yield* Effect.exit(integration(() => hooks.backupSource(context)));
        if (backupResult._tag === "Failure") {
          const reason = `Backup failed: ${errorMessageOf(backupResult.cause)}`;
          return yield* rollbackRecord(record, context, hooks, reason);
        }
        record = yield* saveRecord({
          ...record,
          backup: backupResult.value,
          updatedAt: clock().toISOString(),
        });
        if (stopAfterPhase === "backing_up") return record;
      }

      if (record.phase === "backing_up") {
        record = yield* transition(record, "preparing_target");
        const prepareResult = yield* Effect.exit(integration(() => hooks.prepareTarget(context)));
        if (prepareResult._tag === "Failure") {
          const reason = `Target preparation failed: ${errorMessageOf(prepareResult.cause)}`;
          return yield* rollbackRecord(record, context, hooks, reason);
        }
        record = yield* saveRecord({
          ...record,
          targetPrepared: true,
          updatedAt: clock().toISOString(),
        });
        if (stopAfterPhase === "preparing_target") return record;
      }

      if (record.phase === "preparing_target") {
        if (!record.backup) {
          return yield* rollbackRecord(record, context, hooks, "Missing backup artifact before target restore.");
        }
        record = yield* transition(record, "restoring_target");
        const restoreResult = yield* Effect.exit(integration(() => hooks.restoreTarget(context, record.backup!)));
        if (restoreResult._tag === "Failure") {
          const reason = `Target restore failed: ${errorMessageOf(restoreResult.cause)}`;
          return yield* rollbackRecord(record, context, hooks, reason);
        }
        record = yield* saveRecord({
          ...record,
          targetRestored: true,
          updatedAt: clock().toISOString(),
        });
        if (stopAfterPhase === "restoring_target") return record;
      }

      if (record.phase === "restoring_target") {
        if (!record.backup) {
          return yield* rollbackRecord(record, context, hooks, "Missing backup artifact before target verification.");
        }
        record = yield* transition(record, "verifying");
        const verifyResult = yield* Effect.exit(integration(() => hooks.verifyTarget(context, record.backup!)));
        if (verifyResult._tag === "Failure") {
          const reason = `Target verification errored: ${errorMessageOf(verifyResult.cause)}`;
          return yield* rollbackRecord(record, context, hooks, reason);
        }
        const verification = verifyResult.value;
        record = yield* saveRecord({
          ...record,
          verification,
          updatedAt: clock().toISOString(),
        });
        if (!verification.healthy || !verification.checksumMatched || !verification.restartVerified) {
          const reason = verification.detail ?? "Target verification did not prove health, checksum match, and restart safety.";
          return yield* rollbackRecord(record, context, hooks, reason);
        }
        if (stopAfterPhase === "verifying") return record;
      }

      if (record.phase === "verifying") {
        record = yield* transition(record, "ready_for_cutover");
        if (stopAfterPhase === "ready_for_cutover") return record;
      }

      if (record.phase === "ready_for_cutover") {
        record = yield* transition(record, "cutting_over");
        if (stopAfterPhase === "cutting_over") return record;
      }

      if (record.phase === "cutting_over") {
        const cutoverResult = yield* Effect.exit(integration(() => hooks.cutover(context)));
        if (cutoverResult._tag === "Failure") {
          const reason = `Cutover failed: ${errorMessageOf(cutoverResult.cause)}`;
          return yield* rollbackRecord(record, context, hooks, reason);
        }
        record = yield* transition(record, "committed", { cutoverCommitted: true });
      }

      return record;
    });

  return {
    get(migrationId: string): Promise<BackendMigrationRecord | undefined> {
      return present(readRecord(migrationId));
    },

    list(projectId?: string): Promise<readonly BackendMigrationRecord[]> {
      return present(Effect.gen(function* () {
        const page = yield* integrationValue(options.store.page(STORE_NAMESPACE, { limit: MAX_LIST_LIMIT }));
        const records = page.records
          .map((entry) => parseRecord(entry.value))
          .filter((entry): entry is BackendMigrationRecord => entry !== undefined)
          .filter((entry) => projectId === undefined || entry.projectId === projectId);
        return Object.freeze(records);
      }));
    },

    migrate(
      input: {
        readonly migrationId?: string;
        readonly projectId: string;
        readonly sourceBackend: string;
        readonly sourceIsolationMode?: string;
        readonly targetBackend: string;
        readonly targetIsolationMode?: string;
        /** Test/drill hook: stops immediately after persisting this phase to simulate a crash. */
        readonly stopAfterPhase?: BackendMigrationPhase;
      },
      hooks: BackendMigrationHooks,
    ): Promise<BackendMigrationRecord> {
      return present(Effect.gen(function* () {
        const sourceBackend = input.sourceBackend.trim().toLowerCase();
        const targetBackend = input.targetBackend.trim().toLowerCase();
        const sourceIsolationMode = input.sourceIsolationMode?.trim().toLowerCase() || undefined;
        const targetIsolationMode = input.targetIsolationMode?.trim().toLowerCase() || undefined;
        if (!input.projectId.trim()) {
          return yield* Effect.fail(new ZelavisBackendMigrationError("invalid-request", "projectId is required."));
        }
        if (
          !sourceBackend ||
          !targetBackend ||
          (sourceBackend === targetBackend && sourceIsolationMode === targetIsolationMode)
        ) {
          return yield* Effect.fail(new ZelavisBackendMigrationError(
            "invalid-request",
            "sourceBackend/sourceIsolationMode and targetBackend/targetIsolationMode must define distinct targets.",
          ));
        }
        const migrationId = input.migrationId ?? `mig-${crypto.randomUUID()}`;
        const timestamp = clock().toISOString();
        const initial: BackendMigrationRecord = {
          migrationId,
          projectId: input.projectId.trim(),
          sourceBackend,
          ...(sourceIsolationMode ? { sourceIsolationMode } : {}),
          targetBackend,
          ...(targetIsolationMode ? { targetIsolationMode } : {}),
          phase: "requested",
          phaseHistory: ["requested"],
          targetPrepared: false,
          targetRestored: false,
          cutoverCommitted: false,
          createdAt: timestamp,
          updatedAt: timestamp,
        };
        yield* saveRecord(initial);
        return yield* runFromRecord(initial, hooks, input.stopAfterPhase);
      }));
    },

    /**
     * Reconciles a migration interrupted by a process crash or restart.
     * Pre-cutover interrupted phases roll back cleanly without disturbing the
     * source backend; `ready_for_cutover` and `cutting_over` can either finish
     * cutover (`mode: "resume"`) or roll back (`mode: "rollback"`).
     */
    reconcile(
      migrationId: string,
      hooks: BackendMigrationHooks,
      mode: "resume" | "rollback" = "rollback",
    ): Promise<BackendMigrationRecord> {
      return present(Effect.gen(function* () {
        const current = yield* readRecord(migrationId);
        if (!current) {
          return yield* Effect.fail(new ZelavisBackendMigrationError(
            "not-found",
            `Backend migration "${migrationId}" was not found.`,
            { migrationId },
          ));
        }
        if (current.phase === "committed" || current.phase === "rolled_back" || current.phase === "failed") {
          return current;
        }
        const context: BackendMigrationContext = {
          migrationId: current.migrationId,
          projectId: current.projectId,
          sourceBackend: current.sourceBackend,
          ...(current.sourceIsolationMode ? { sourceIsolationMode: current.sourceIsolationMode } : {}),
          targetBackend: current.targetBackend,
          ...(current.targetIsolationMode ? { targetIsolationMode: current.targetIsolationMode } : {}),
        };
        if (mode === "resume" && (current.phase === "ready_for_cutover" || current.phase === "cutting_over")) {
          return yield* runFromRecord(current, hooks);
        }
        return yield* rollbackRecord(
          current,
          context,
          hooks,
          `Reconciled interrupted migration from phase "${current.phase}".`,
        );
      }));
    },
  };
}

export type BackendMigrationController = ReturnType<typeof createBackendMigrationController>;
