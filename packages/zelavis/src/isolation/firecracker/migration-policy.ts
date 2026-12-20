import type { ZelavisProjectRecord, ZelavisProjectRuntimeSnapshot } from "../../project.js";

export interface FirecrackerMigrationPolicy {
  readonly enabled: boolean;
  readonly window?: { readonly startHourUtc: number; readonly endHourUtc: number };
}

export interface FirecrackerMigrationState {
  readonly revision: string;
  readonly policy: FirecrackerMigrationPolicy;
  readonly status: "disabled" | "watching" | "preparing" | "transferring" | "recovering" | "failed" | "migrated";
  readonly attempt?: string;
  readonly updatedAt: string;
  readonly error?: string;
}

export interface FirecrackerMigrationHost {
  candidate(project: ZelavisProjectRecord): Promise<ZelavisProjectRecord>;
  /** Checks the source and capacity, and boots an empty, privately addressed guest for this attempt. */
  prepare(project: ZelavisProjectRecord, attempt: string): Promise<void>;
  /** Copies the stopped source, verifies its bytes, starts the private guest, and proves restart. */
  transfer(project: ZelavisProjectRecord, attempt: string): Promise<ZelavisProjectRuntimeSnapshot>;
  /** Removes only a guest reserved by this attempt, and proves it no longer runs. */
  discard(project: ZelavisProjectRecord, attempt: string): Promise<void>;
  cleanupSource?(project: ZelavisProjectRecord): Promise<void>;
}

const hourMillis = 3_600_000;
export const trafficHour = (time: number): number => Math.floor(time / hourMillis);
export const MAX_TRAFFIC_SAMPLES = 168;
export interface MigrationTrafficSample { readonly hour: number; readonly requests: number }

export function normalizeFirecrackerMigrationPolicy(input: unknown): FirecrackerMigrationPolicy {
  const value = input as Partial<FirecrackerMigrationPolicy> | null;
  if (!value || typeof value !== "object" || Array.isArray(value) || typeof value.enabled !== "boolean") {
    throw new TypeError("Migration policy requires an enabled boolean.");
  }
  if (!value.enabled) return { enabled: false };
  const window = value.window;
  if (!window || !Number.isInteger(window.startHourUtc) || !Number.isInteger(window.endHourUtc) ||
      window.startHourUtc < 0 || window.startHourUtc > 23 || window.endHourUtc < 0 || window.endHourUtc > 23 ||
      window.startHourUtc === window.endHourUtc) {
    throw new TypeError("Migration requires a nonempty maintenance window with distinct UTC hours from 0 to 23.");
  }
  return { enabled: true, window: { startHourUtc: window.startHourUtc, endHourUtc: window.endHourUtc } };
}

/** Use only complete, recent observations. An unobserved hour never counts as quiet. */
export function lowestTrafficHour(policy: FirecrackerMigrationPolicy, samples: readonly MigrationTrafficSample[], now: number): number | undefined {
  const window = policy.window;
  if (!policy.enabled || !window) return undefined;
  const current = trafficHour(now);
  const totals = new Map<number, { sum: number; count: number }>();
  for (const sample of samples) {
    if (sample.hour >= current || sample.hour < current - MAX_TRAFFIC_SAMPLES) continue;
    const hour = sample.hour % 24;
    const total = totals.get(hour) ?? { sum: 0, count: 0 };
    total.sum += sample.requests;
    total.count += 1;
    totals.set(hour, total);
  }
  let minimum = Infinity;
  let best: number | undefined;
  for (let hour = window.startHourUtc; hour !== window.endHourUtc; hour = (hour + 1) % 24) {
    const measured = totals.get(hour);
    if (!measured) return undefined;
    const average = measured.sum / measured.count;
    if (average < minimum) { best = hour; minimum = average; }
  }
  return best;
}
