import { Effect } from "effect";
import { integration, present } from "./core/runtime/effect-boundary.js";
import type { ZelavisSystemStore, ZelavisSystemStoreValue } from "./system-store.js";

/**
 * Keeps one caller from spending the installation's model provider account.
 *
 * Every Assistant turn can cost real money and holds a provider connection, and
 * `assistant.use` is a chat permission, not a budget. This file provides both:
 * 1. An in-memory per-caller sliding-window and concurrency cap (`createAssistantTurnLimiter`),
 * 2. A System-Store-backed persistent spend-limit controller (`createAssistantSpendController`)
 *    enforcing per-principal daily turn/char caps and installation monthly turn caps.
 */
export interface AssistantTurnPermit {
  release(): void;
}

export interface AssistantTurnLimiter {
  /** A permit to run one turn, or how long to wait before asking again. */
  acquire(principalId: string): { permit: AssistantTurnPermit } | { retryAfterSeconds: number };
}

export function createAssistantTurnLimiter(options: {
  readonly turnsPerWindow?: number;
  readonly windowMs?: number;
  readonly maxConcurrent?: number;
  readonly now?: () => number;
} = {}): AssistantTurnLimiter {
  const turnsPerWindow = options.turnsPerWindow ?? 30;
  const windowMs = options.windowMs ?? 10 * 60_000;
  const maxConcurrent = options.maxConcurrent ?? 2;
  const now = options.now ?? Date.now;
  const started = new Map<string, number[]>();
  const inFlight = new Map<string, number>();

  return {
    acquire(principalId) {
      const at = now();
      const recent = (started.get(principalId) ?? []).filter((time) => at - time < windowMs);
      if ((inFlight.get(principalId) ?? 0) >= maxConcurrent) {
        return { retryAfterSeconds: 5 };
      }
      if (recent.length >= turnsPerWindow) {
        return { retryAfterSeconds: Math.max(1, Math.ceil((recent[0]! + windowMs - at) / 1000)) };
      }
      recent.push(at);
      started.set(principalId, recent);
      inFlight.set(principalId, (inFlight.get(principalId) ?? 0) + 1);
      let released = false;
      return {
        permit: {
          release() {
            if (released) return;
            released = true;
            const remaining = (inFlight.get(principalId) ?? 1) - 1;
            if (remaining <= 0) inFlight.delete(principalId);
            else inFlight.set(principalId, remaining);
          },
        },
      };
    },
  };
}

export const ASSISTANT_SPEND_POLICY_NAMESPACE = "assistant-spend-policy.v1";
export const ASSISTANT_SPEND_USAGE_NAMESPACE = "assistant-spend-usage.v1";
const SPEND_POLICY_KEY = "platform";

export interface ZelavisAssistantSpendLimits {
  readonly enabled: boolean;
  /** Maximum Assistant turns per principal per UTC day, or null for unlimited. */
  readonly dailyTurnsPerPrincipal: number | null;
  /** Maximum total Assistant turns across the installation per UTC month, or null for unlimited. */
  readonly monthlyTurnsTotal: number | null;
  /** Maximum Assistant input+output characters per principal per UTC day, or null for unlimited. */
  readonly dailyCharsPerPrincipal: number | null;
  readonly updatedAt?: string;
}

export interface ZelavisAssistantSpendLimitsInput {
  readonly enabled?: boolean;
  readonly dailyTurnsPerPrincipal?: number | null;
  readonly monthlyTurnsTotal?: number | null;
  readonly dailyCharsPerPrincipal?: number | null;
}

export interface ZelavisAssistantSpendUsageSummary {
  readonly dayKey: string;
  readonly monthKey: string;
  readonly monthlyTurnsUsed: number;
  readonly monthlyCharsUsed: number;
  readonly principalDailyTurnsUsed?: number;
  readonly principalDailyCharsUsed?: number;
}

export type ZelavisAssistantBudgetDecision =
  | { readonly allowed: true }
  | { readonly allowed: false; readonly retryAfterSeconds: number; readonly reason: string };

export const DEFAULT_ASSISTANT_SPEND_LIMITS: ZelavisAssistantSpendLimits = {
  enabled: false,
  dailyTurnsPerPrincipal: null,
  monthlyTurnsTotal: null,
  dailyCharsPerPrincipal: null,
};

const MAX_DAILY_TURNS = 10_000;
const MAX_MONTHLY_TURNS = 1_000_000;
const MIN_DAILY_CHARS = 1_000;
const MAX_DAILY_CHARS = 100_000_000;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

function utcDayKey(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

function utcMonthKey(ms: number): string {
  return new Date(ms).toISOString().slice(0, 7);
}

function secondsUntilNextUtcDay(ms: number): number {
  const nowDate = new Date(ms);
  const nextMidnight = Date.UTC(
    nowDate.getUTCFullYear(),
    nowDate.getUTCMonth(),
    nowDate.getUTCDate() + 1,
    0,
    0,
    0,
  );
  return Math.max(1, Math.ceil((nextMidnight - ms) / 1000));
}

function secondsUntilNextUtcMonth(ms: number): number {
  const nowDate = new Date(ms);
  const nextMonth = Date.UTC(nowDate.getUTCFullYear(), nowDate.getUTCMonth() + 1, 1, 0, 0, 0);
  return Math.max(1, Math.ceil((nextMonth - ms) / 1000));
}

function validateNullableInt(
  value: unknown,
  label: string,
  min: number,
  max: number,
  fallback: number | null,
): { readonly ok: true; readonly value: number | null } | { readonly ok: false; readonly error: string } {
  if (value === undefined) return { ok: true, value: fallback };
  if (value === null) return { ok: true, value: null };
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    return { ok: false, error: `${label} must be null or an integer from ${min} to ${max}.` };
  }
  return { ok: true, value };
}

export function parseAssistantSpendLimitsInput(
  raw: unknown,
  current: ZelavisAssistantSpendLimits,
  nowMs: number,
):
  | { readonly ok: true; readonly limits: ZelavisAssistantSpendLimits }
  | { readonly ok: false; readonly error: string } {
  if (!isRecord(raw)) {
    return { ok: false, error: "An assistant spend limits object is required." };
  }
  const enabled = raw.enabled ?? current.enabled;
  if (typeof enabled !== "boolean") {
    return { ok: false, error: "enabled must be a boolean." };
  }
  const dailyTurns = validateNullableInt(
    raw.dailyTurnsPerPrincipal,
    "dailyTurnsPerPrincipal",
    1,
    MAX_DAILY_TURNS,
    current.dailyTurnsPerPrincipal,
  );
  if (!dailyTurns.ok) return dailyTurns;
  const monthlyTurns = validateNullableInt(
    raw.monthlyTurnsTotal,
    "monthlyTurnsTotal",
    1,
    MAX_MONTHLY_TURNS,
    current.monthlyTurnsTotal,
  );
  if (!monthlyTurns.ok) return monthlyTurns;
  const dailyChars = validateNullableInt(
    raw.dailyCharsPerPrincipal,
    "dailyCharsPerPrincipal",
    MIN_DAILY_CHARS,
    MAX_DAILY_CHARS,
    current.dailyCharsPerPrincipal,
  );
  if (!dailyChars.ok) return dailyChars;
  return {
    ok: true,
    limits: {
      enabled,
      dailyTurnsPerPrincipal: dailyTurns.value,
      monthlyTurnsTotal: monthlyTurns.value,
      dailyCharsPerPrincipal: dailyChars.value,
      updatedAt: new Date(nowMs).toISOString(),
    },
  };
}

interface StoredUsageCounter {
  readonly turns: number;
  readonly chars: number;
  readonly updatedAt: string;
}

function readCounter(value: unknown): { turns: number; chars: number } {
  if (!isRecord(value)) return { turns: 0, chars: 0 };
  const turns = typeof value.turns === "number" && Number.isFinite(value.turns) && value.turns >= 0 ? Math.floor(value.turns) : 0;
  const chars = typeof value.chars === "number" && Number.isFinite(value.chars) && value.chars >= 0 ? Math.floor(value.chars) : 0;
  return { turns, chars };
}

function principalDayKey(day: string, principalId: string): string {
  return `day:${day}:principal:${encodeURIComponent(principalId)}`;
}

function monthCounterKey(month: string): string {
  return `month:${month}:total`;
}

export interface ZelavisAssistantSpendController {
  getLimits(): Promise<ZelavisAssistantSpendLimits>;
  setLimits(input: unknown): Promise<
    { readonly ok: true; readonly limits: ZelavisAssistantSpendLimits } | { readonly ok: false; readonly error: string }
  >;
  getUsage(principalId?: string): Promise<ZelavisAssistantSpendUsageSummary>;
  checkBudget(principalId: string, promptChars?: number): Promise<ZelavisAssistantBudgetDecision>;
  recordUsage(principalId: string, chars: number): Promise<void>;
}

export function createAssistantSpendController(options: {
  readonly store: ZelavisSystemStore;
  readonly now?: () => number;
}): ZelavisAssistantSpendController {
  const { store } = options;
  const now = options.now ?? Date.now;

  const readLimits = Effect.gen(function* () {
    const record = yield* integration(() => store.get(ASSISTANT_SPEND_POLICY_NAMESPACE, SPEND_POLICY_KEY));
    const value: unknown = record?.value;
    if (!isRecord(value)) return DEFAULT_ASSISTANT_SPEND_LIMITS;
    const parsed = parseAssistantSpendLimitsInput(value, DEFAULT_ASSISTANT_SPEND_LIMITS, now());
    if (!parsed.ok) return DEFAULT_ASSISTANT_SPEND_LIMITS;
    return {
      ...parsed.limits,
      ...(typeof value.updatedAt === "string" ? { updatedAt: value.updatedAt } : {}),
    };
  });

  return {
    getLimits() {
      return present(readLimits);
    },

    setLimits(input) {
      return present(Effect.gen(function* () {
        const current = yield* readLimits;
        const parsed = parseAssistantSpendLimitsInput(input, current, now());
        if (!parsed.ok) return parsed;
        yield* integration(() =>
          store.set(
            ASSISTANT_SPEND_POLICY_NAMESPACE,
            SPEND_POLICY_KEY,
            parsed.limits as unknown as ZelavisSystemStoreValue,
          ),
        );
        return { ok: true as const, limits: parsed.limits };
      }));
    },

    getUsage(principalId) {
      return present(Effect.gen(function* () {
        const at = now();
        const dayKey = utcDayKey(at);
        const monthKey = utcMonthKey(at);
        const monthRecord = yield* integration(() => store.get(ASSISTANT_SPEND_USAGE_NAMESPACE, monthCounterKey(monthKey)));
        const month = readCounter(monthRecord?.value);
        if (!principalId) {
          return {
            dayKey,
            monthKey,
            monthlyTurnsUsed: month.turns,
            monthlyCharsUsed: month.chars,
          };
        }
        const dayRecord = yield* integration(() =>
          store.get(ASSISTANT_SPEND_USAGE_NAMESPACE, principalDayKey(dayKey, principalId)),
        );
        const day = readCounter(dayRecord?.value);
        return {
          dayKey,
          monthKey,
          monthlyTurnsUsed: month.turns,
          monthlyCharsUsed: month.chars,
          principalDailyTurnsUsed: day.turns,
          principalDailyCharsUsed: day.chars,
        };
      }));
    },

    checkBudget(principalId, promptChars = 0) {
      return present(Effect.gen(function* () {
        const limits = yield* readLimits;
        if (!limits.enabled) return { allowed: true as const };
        const at = now();
        const dayKey = utcDayKey(at);
        const monthKey = utcMonthKey(at);

        if (limits.dailyTurnsPerPrincipal !== null || limits.dailyCharsPerPrincipal !== null) {
          const dayRecord = yield* integration(() =>
            store.get(ASSISTANT_SPEND_USAGE_NAMESPACE, principalDayKey(dayKey, principalId)),
          );
          const day = readCounter(dayRecord?.value);
          if (limits.dailyTurnsPerPrincipal !== null && day.turns >= limits.dailyTurnsPerPrincipal) {
            return {
              allowed: false as const,
              retryAfterSeconds: secondsUntilNextUtcDay(at),
              reason: `Daily Assistant turn limit (${limits.dailyTurnsPerPrincipal}) reached for this account.`,
            };
          }
          if (limits.dailyCharsPerPrincipal !== null && day.chars + Math.max(0, promptChars) > limits.dailyCharsPerPrincipal) {
            return {
              allowed: false as const,
              retryAfterSeconds: secondsUntilNextUtcDay(at),
              reason: `Daily Assistant character budget (${limits.dailyCharsPerPrincipal}) reached for this account.`,
            };
          }
        }

        if (limits.monthlyTurnsTotal !== null) {
          const monthRecord = yield* integration(() =>
            store.get(ASSISTANT_SPEND_USAGE_NAMESPACE, monthCounterKey(monthKey)),
          );
          const month = readCounter(monthRecord?.value);
          if (month.turns >= limits.monthlyTurnsTotal) {
            return {
              allowed: false as const,
              retryAfterSeconds: secondsUntilNextUtcMonth(at),
              reason: `Installation monthly Assistant turn limit (${limits.monthlyTurnsTotal}) reached.`,
            };
          }
        }

        return { allowed: true as const };
      }));
    },

    recordUsage(principalId, chars) {
      return present(Effect.gen(function* () {
        const at = now();
        const safeChars = Number.isFinite(chars) && chars > 0 ? Math.floor(chars) : 0;
        const iso = new Date(at).toISOString();
        const dayKey = principalDayKey(utcDayKey(at), principalId);
        const mKey = monthCounterKey(utcMonthKey(at));

        const dayRecord = yield* integration(() => store.get(ASSISTANT_SPEND_USAGE_NAMESPACE, dayKey));
        const day = readCounter(dayRecord?.value);
        const nextDay: StoredUsageCounter = {
          turns: day.turns + 1,
          chars: day.chars + safeChars,
          updatedAt: iso,
        };
        yield* integration(() =>
          store.set(ASSISTANT_SPEND_USAGE_NAMESPACE, dayKey, nextDay as unknown as ZelavisSystemStoreValue),
        );

        const monthRecord = yield* integration(() => store.get(ASSISTANT_SPEND_USAGE_NAMESPACE, mKey));
        const month = readCounter(monthRecord?.value);
        const nextMonth: StoredUsageCounter = {
          turns: month.turns + 1,
          chars: month.chars + safeChars,
          updatedAt: iso,
        };
        yield* integration(() =>
          store.set(ASSISTANT_SPEND_USAGE_NAMESPACE, mKey, nextMonth as unknown as ZelavisSystemStoreValue),
        );
      }));
    },
  };
}
