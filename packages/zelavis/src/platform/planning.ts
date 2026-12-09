import { Effect } from "effect";
import { integration, present } from "../core/runtime/effect-boundary.js";
import type { ZelavisSystemStore, ZelavisSystemStoreValue } from "../system-store.js";

/**
 * Project-scoped Planning subsystem: issues/tickets, cycles, and roadmap milestones.
 *
 * Self-hosted inside the Platform System Store so teams own their issues,
 * cycles, and roadmap alongside their Projects without an external SaaS tracker.
 */

export const PLANNING_ISSUES_NAMESPACE = "planning.issues.v1";
export const PLANNING_CYCLES_NAMESPACE = "planning.cycles.v1";
export const PLANNING_MILESTONES_NAMESPACE = "planning.milestones.v1";
export const PLANNING_COUNTERS_NAMESPACE = "planning.counters.v1";

export type ZelavisPlanningIssueStatus =
  | "backlog"
  | "todo"
  | "in_progress"
  | "in_review"
  | "done"
  | "cancelled";

export type ZelavisPlanningIssuePriority = "urgent" | "high" | "medium" | "low" | "none";

export type ZelavisPlanningCycleStatus = "upcoming" | "active" | "completed";
export type ZelavisPlanningMilestoneStatus = "planned" | "in_progress" | "completed" | "at_risk";

export interface ZelavisPlanningIssue {
  readonly id: string;
  readonly key: string;
  readonly number: number;
  readonly projectId: string;
  readonly title: string;
  readonly description: string;
  readonly status: ZelavisPlanningIssueStatus;
  readonly priority: ZelavisPlanningIssuePriority;
  readonly labels: readonly string[];
  readonly assigneeId?: string;
  readonly reporterId: string;
  readonly cycleId?: string;
  readonly milestoneId?: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ZelavisPlanningIssueInput {
  readonly title: string;
  readonly description?: string;
  readonly status?: ZelavisPlanningIssueStatus;
  readonly priority?: ZelavisPlanningIssuePriority;
  readonly labels?: readonly string[];
  readonly assigneeId?: string | null;
  readonly cycleId?: string | null;
  readonly milestoneId?: string | null;
}

export interface ZelavisPlanningIssuePatch {
  readonly title?: string;
  readonly description?: string;
  readonly status?: ZelavisPlanningIssueStatus;
  readonly priority?: ZelavisPlanningIssuePriority;
  readonly labels?: readonly string[];
  readonly assigneeId?: string | null;
  readonly cycleId?: string | null;
  readonly milestoneId?: string | null;
}

export interface ZelavisPlanningIssueFilter {
  readonly status?: ZelavisPlanningIssueStatus;
  readonly priority?: ZelavisPlanningIssuePriority;
  readonly cycleId?: string;
  readonly milestoneId?: string;
  readonly assigneeId?: string;
  readonly label?: string;
}

export interface ZelavisPlanningCycle {
  readonly id: string;
  readonly projectId: string;
  readonly name: string;
  readonly goal?: string;
  readonly startsAt: string;
  readonly endsAt: string;
  readonly status: ZelavisPlanningCycleStatus;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ZelavisPlanningCycleWithProgress extends ZelavisPlanningCycle {
  readonly totalIssues: number;
  readonly completedIssues: number;
  readonly completionPercent: number;
}

export interface ZelavisPlanningCycleInput {
  readonly name: string;
  readonly goal?: string;
  readonly startsAt: string;
  readonly endsAt: string;
  readonly status?: ZelavisPlanningCycleStatus;
}

export interface ZelavisPlanningMilestone {
  readonly id: string;
  readonly projectId: string;
  readonly title: string;
  readonly description?: string;
  readonly targetDate?: string;
  readonly status: ZelavisPlanningMilestoneStatus;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface ZelavisPlanningMilestoneWithProgress extends ZelavisPlanningMilestone {
  readonly totalIssues: number;
  readonly completedIssues: number;
  readonly completionPercent: number;
}

export interface ZelavisPlanningMilestoneInput {
  readonly title: string;
  readonly description?: string;
  readonly targetDate?: string;
  readonly status?: ZelavisPlanningMilestoneStatus;
}

export class ZelavisPlanningValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ZelavisPlanningValidationError";
  }
}

export class ZelavisPlanningNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ZelavisPlanningNotFoundError";
  }
}

const VALID_ISSUE_STATUS = new Set<ZelavisPlanningIssueStatus>([
  "backlog",
  "todo",
  "in_progress",
  "in_review",
  "done",
  "cancelled",
]);
const VALID_PRIORITY = new Set<ZelavisPlanningIssuePriority>(["urgent", "high", "medium", "low", "none"]);
const VALID_CYCLE_STATUS = new Set<ZelavisPlanningCycleStatus>(["upcoming", "active", "completed"]);
const VALID_MILESTONE_STATUS = new Set<ZelavisPlanningMilestoneStatus>([
  "planned",
  "in_progress",
  "completed",
  "at_risk",
]);

const MAX_TITLE_CHARS = 240;
const MAX_DESCRIPTION_CHARS = 32_000;
const MAX_LABELS = 20;

const isObj = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);

function cleanLabels(raw: unknown): readonly string[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > MAX_LABELS) {
    throw new ZelavisPlanningValidationError(`labels must be an array of at most ${MAX_LABELS} strings.`);
  }
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string" || !item.trim() || item.trim().length > 48) {
      throw new ZelavisPlanningValidationError("Each label must be a non-empty string (<= 48 chars).");
    }
    const clean = item.trim().toLowerCase();
    if (!seen.has(clean)) {
      seen.add(clean);
      result.push(clean);
    }
  }
  return result;
}

function optionalRef(value: unknown, label: string): string | undefined {
  if (value === undefined || value === null || value === "") return undefined;
  if (typeof value !== "string" || !value.trim() || value.trim().length > 128) {
    throw new ZelavisPlanningValidationError(`${label} must be a non-empty string or null.`);
  }
  return value.trim();
}

function requireIso(value: unknown, label: string): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new ZelavisPlanningValidationError(`${label} must be an ISO timestamp string.`);
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) {
    throw new ZelavisPlanningValidationError(`${label} is not a valid date.`);
  }
  return parsed.toISOString();
}

export interface ZelavisPlanningController {
  listIssues(projectId: string, filter?: ZelavisPlanningIssueFilter): Promise<readonly ZelavisPlanningIssue[]>;
  getIssue(projectId: string, issueId: string): Promise<ZelavisPlanningIssue | undefined>;
  createIssue(projectId: string, reporterId: string, input: unknown): Promise<ZelavisPlanningIssue>;
  updateIssue(projectId: string, issueId: string, patch: unknown): Promise<ZelavisPlanningIssue>;
  deleteIssue(projectId: string, issueId: string): Promise<boolean>;
  listCycles(projectId: string): Promise<readonly ZelavisPlanningCycleWithProgress[]>;
  createCycle(projectId: string, input: unknown): Promise<ZelavisPlanningCycle>;
  listRoadmap(projectId: string): Promise<readonly ZelavisPlanningMilestoneWithProgress[]>;
  createMilestone(projectId: string, input: unknown): Promise<ZelavisPlanningMilestone>;
  cleanupProject(projectId: string): Promise<{ readonly deletedIssues: number; readonly deletedCycles: number; readonly deletedMilestones: number }>;
}

export function createPlanningController(options: {
  readonly store: ZelavisSystemStore;
  readonly now?: () => number;
}): ZelavisPlanningController {
  const { store } = options;
  const now = options.now ?? Date.now;

  const issueKey = (projectId: string, issueId: string) => `${projectId}:${issueId}`;
  const cycleKey = (projectId: string, cycleId: string) => `${projectId}:${cycleId}`;
  const milestoneKey = (projectId: string, milestoneId: string) => `${projectId}:${milestoneId}`;

  const loadProjectIssues = (projectId: string) =>
    integration(() => store.list(PLANNING_ISSUES_NAMESPACE)).pipe(
      Effect.map((records) =>
        records
          .map((r) => r.value as unknown as ZelavisPlanningIssue)
          .filter((item): item is ZelavisPlanningIssue => Boolean(item) && item.projectId === projectId)
          .sort((a, b) => b.number - a.number),
      ),
    );

  const nextIssueNumber = (projectId: string) =>
    Effect.gen(function* () {
      const existing = yield* integration(() => store.get(PLANNING_COUNTERS_NAMESPACE, projectId));
      const current =
        isObj(existing?.value) && typeof existing.value.lastIssueNumber === "number"
          ? Math.floor(existing.value.lastIssueNumber)
          : 0;
      const next = current + 1;
      yield* integration(() =>
        store.set(PLANNING_COUNTERS_NAMESPACE, projectId, { lastIssueNumber: next }),
      );
      return next;
    });

  return {
    listIssues(projectId, filter) {
      return present(
        loadProjectIssues(projectId).pipe(
          Effect.map((issues) =>
            issues.filter((issue) => {
              if (filter?.status && issue.status !== filter.status) return false;
              if (filter?.priority && issue.priority !== filter.priority) return false;
              if (filter?.cycleId && issue.cycleId !== filter.cycleId) return false;
              if (filter?.milestoneId && issue.milestoneId !== filter.milestoneId) return false;
              if (filter?.assigneeId && issue.assigneeId !== filter.assigneeId) return false;
              if (filter?.label && !issue.labels.includes(filter.label.trim().toLowerCase())) return false;
              return true;
            }),
          ),
        ),
      );
    },

    getIssue(projectId, issueId) {
      return present(
        integration(() => store.get(PLANNING_ISSUES_NAMESPACE, issueKey(projectId, issueId))).pipe(
          Effect.map((record) =>
            record ? (record.value as unknown as ZelavisPlanningIssue) : undefined,
          ),
        ),
      );
    },

    createIssue(projectId, reporterId, raw) {
      return present(Effect.gen(function* () {
        if (!isObj(raw)) throw new ZelavisPlanningValidationError("Issue payload must be an object.");
        const title = typeof raw.title === "string" ? raw.title.trim() : "";
        if (!title || title.length > MAX_TITLE_CHARS) {
          throw new ZelavisPlanningValidationError(`title is required (1..${MAX_TITLE_CHARS} chars).`);
        }
        const description = raw.description === undefined ? "" : typeof raw.description === "string" ? raw.description : "";
        if (raw.description !== undefined && typeof raw.description !== "string") {
          throw new ZelavisPlanningValidationError("description must be a string.");
        }
        if (description.length > MAX_DESCRIPTION_CHARS) {
          throw new ZelavisPlanningValidationError(`description exceeds ${MAX_DESCRIPTION_CHARS} characters.`);
        }
        const status = raw.status ?? "backlog";
        if (typeof status !== "string" || !VALID_ISSUE_STATUS.has(status as ZelavisPlanningIssueStatus)) {
          throw new ZelavisPlanningValidationError("Invalid issue status.");
        }
        const priority = raw.priority ?? "none";
        if (typeof priority !== "string" || !VALID_PRIORITY.has(priority as ZelavisPlanningIssuePriority)) {
          throw new ZelavisPlanningValidationError("Invalid issue priority.");
        }
        const labels = cleanLabels(raw.labels);
        const assigneeId = optionalRef(raw.assigneeId, "assigneeId");
        const cycleId = optionalRef(raw.cycleId, "cycleId");
        const milestoneId = optionalRef(raw.milestoneId, "milestoneId");

        const number = yield* nextIssueNumber(projectId);
        const id = `iss_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
        const iso = new Date(now()).toISOString();
        const issue: ZelavisPlanningIssue = {
          id,
          key: `ISS-${number}`,
          number,
          projectId,
          title,
          description,
          status: status as ZelavisPlanningIssueStatus,
          priority: priority as ZelavisPlanningIssuePriority,
          labels,
          ...(assigneeId ? { assigneeId } : {}),
          reporterId,
          ...(cycleId ? { cycleId } : {}),
          ...(milestoneId ? { milestoneId } : {}),
          createdAt: iso,
          updatedAt: iso,
        };
        yield* integration(() =>
          store.set(
            PLANNING_ISSUES_NAMESPACE,
            issueKey(projectId, id),
            issue as unknown as ZelavisSystemStoreValue,
          ),
        );
        return issue;
      }));
    },

    updateIssue(projectId, issueId, raw) {
      return present(Effect.gen(function* () {
        if (!isObj(raw)) throw new ZelavisPlanningValidationError("Issue update payload must be an object.");
        const stored = yield* integration(() => store.get(PLANNING_ISSUES_NAMESPACE, issueKey(projectId, issueId)));
        if (!stored) throw new ZelavisPlanningNotFoundError(`Issue "${issueId}" not found.`);
        const current = stored.value as unknown as ZelavisPlanningIssue;

        const title = raw.title === undefined ? current.title : typeof raw.title === "string" ? raw.title.trim() : "";
        if (!title || title.length > MAX_TITLE_CHARS) {
          throw new ZelavisPlanningValidationError(`title must be 1..${MAX_TITLE_CHARS} chars.`);
        }
        const description =
          raw.description === undefined
            ? current.description
            : typeof raw.description === "string"
              ? raw.description
              : (() => {
                  throw new ZelavisPlanningValidationError("description must be a string.");
                })();
        if (description.length > MAX_DESCRIPTION_CHARS) {
          throw new ZelavisPlanningValidationError(`description exceeds ${MAX_DESCRIPTION_CHARS} characters.`);
        }
        const status = raw.status ?? current.status;
        if (typeof status !== "string" || !VALID_ISSUE_STATUS.has(status as ZelavisPlanningIssueStatus)) {
          throw new ZelavisPlanningValidationError("Invalid issue status.");
        }
        const priority = raw.priority ?? current.priority;
        if (typeof priority !== "string" || !VALID_PRIORITY.has(priority as ZelavisPlanningIssuePriority)) {
          throw new ZelavisPlanningValidationError("Invalid issue priority.");
        }
        const labels = raw.labels === undefined ? current.labels : cleanLabels(raw.labels);
        const assigneeId = raw.assigneeId === undefined ? current.assigneeId : optionalRef(raw.assigneeId, "assigneeId");
        const cycleId = raw.cycleId === undefined ? current.cycleId : optionalRef(raw.cycleId, "cycleId");
        const milestoneId = raw.milestoneId === undefined ? current.milestoneId : optionalRef(raw.milestoneId, "milestoneId");

        const updated: ZelavisPlanningIssue = {
          id: current.id,
          key: current.key,
          number: current.number,
          projectId: current.projectId,
          title,
          description,
          status: status as ZelavisPlanningIssueStatus,
          priority: priority as ZelavisPlanningIssuePriority,
          labels,
          ...(assigneeId ? { assigneeId } : {}),
          reporterId: current.reporterId,
          ...(cycleId ? { cycleId } : {}),
          ...(milestoneId ? { milestoneId } : {}),
          createdAt: current.createdAt,
          updatedAt: new Date(now()).toISOString(),
        };
        yield* integration(() =>
          store.set(
            PLANNING_ISSUES_NAMESPACE,
            issueKey(projectId, issueId),
            updated as unknown as ZelavisSystemStoreValue,
          ),
        );
        return updated;
      }));
    },

    deleteIssue(projectId, issueId) {
      return present(integration(() => store.delete(PLANNING_ISSUES_NAMESPACE, issueKey(projectId, issueId))));
    },

    listCycles(projectId) {
      return present(Effect.gen(function* () {
        const [cycleRecords, issues] = yield* Effect.all([
          integration(() => store.list(PLANNING_CYCLES_NAMESPACE)),
          loadProjectIssues(projectId),
        ]);
        return cycleRecords
          .map((r) => r.value as unknown as ZelavisPlanningCycle)
          .filter((c): c is ZelavisPlanningCycle => Boolean(c) && c.projectId === projectId)
          .sort((a, b) => a.startsAt.localeCompare(b.startsAt))
          .map((cycle): ZelavisPlanningCycleWithProgress => {
            const scoped = issues.filter((issue) => issue.cycleId === cycle.id);
            const completed = scoped.filter((issue) => issue.status === "done").length;
            return {
              ...cycle,
              totalIssues: scoped.length,
              completedIssues: completed,
              completionPercent: scoped.length === 0 ? 0 : Math.round((completed / scoped.length) * 100),
            };
          });
      }));
    },

    createCycle(projectId, raw) {
      return present(Effect.gen(function* () {
        if (!isObj(raw)) throw new ZelavisPlanningValidationError("Cycle payload must be an object.");
        const name = typeof raw.name === "string" ? raw.name.trim() : "";
        if (!name || name.length > 120) throw new ZelavisPlanningValidationError("Cycle name is required (<= 120 chars).");
        const startsAt = requireIso(raw.startsAt, "startsAt");
        const endsAt = requireIso(raw.endsAt, "endsAt");
        if (Date.parse(endsAt) <= Date.parse(startsAt)) {
          throw new ZelavisPlanningValidationError("endsAt must be after startsAt.");
        }
        const status = raw.status ?? "upcoming";
        if (typeof status !== "string" || !VALID_CYCLE_STATUS.has(status as ZelavisPlanningCycleStatus)) {
          throw new ZelavisPlanningValidationError("Invalid cycle status.");
        }
        const goal = typeof raw.goal === "string" && raw.goal.trim() ? raw.goal.trim().slice(0, 1_000) : undefined;
        const id = `cyc_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
        const iso = new Date(now()).toISOString();
        const cycle: ZelavisPlanningCycle = {
          id,
          projectId,
          name,
          ...(goal ? { goal } : {}),
          startsAt,
          endsAt,
          status: status as ZelavisPlanningCycleStatus,
          createdAt: iso,
          updatedAt: iso,
        };
        yield* integration(() =>
          store.set(PLANNING_CYCLES_NAMESPACE, cycleKey(projectId, id), cycle as unknown as ZelavisSystemStoreValue),
        );
        return cycle;
      }));
    },

    listRoadmap(projectId) {
      return present(Effect.gen(function* () {
        const [milestoneRecords, issues] = yield* Effect.all([
          integration(() => store.list(PLANNING_MILESTONES_NAMESPACE)),
          loadProjectIssues(projectId),
        ]);
        return milestoneRecords
          .map((r) => r.value as unknown as ZelavisPlanningMilestone)
          .filter((m): m is ZelavisPlanningMilestone => Boolean(m) && m.projectId === projectId)
          .sort((a, b) => (a.targetDate ?? a.createdAt).localeCompare(b.targetDate ?? b.createdAt))
          .map((milestone): ZelavisPlanningMilestoneWithProgress => {
            const scoped = issues.filter((issue) => issue.milestoneId === milestone.id);
            const completed = scoped.filter((issue) => issue.status === "done").length;
            return {
              ...milestone,
              totalIssues: scoped.length,
              completedIssues: completed,
              completionPercent: scoped.length === 0 ? 0 : Math.round((completed / scoped.length) * 100),
            };
          });
      }));
    },

    createMilestone(projectId, raw) {
      return present(Effect.gen(function* () {
        if (!isObj(raw)) throw new ZelavisPlanningValidationError("Milestone payload must be an object.");
        const title = typeof raw.title === "string" ? raw.title.trim() : "";
        if (!title || title.length > MAX_TITLE_CHARS) {
          throw new ZelavisPlanningValidationError(`Milestone title is required (<= ${MAX_TITLE_CHARS} chars).`);
        }
        const description =
          typeof raw.description === "string" && raw.description.trim()
            ? raw.description.trim().slice(0, 4_000)
            : undefined;
        const targetDate =
          raw.targetDate === undefined || raw.targetDate === null || raw.targetDate === ""
            ? undefined
            : requireIso(raw.targetDate, "targetDate");
        const status = raw.status ?? "planned";
        if (typeof status !== "string" || !VALID_MILESTONE_STATUS.has(status as ZelavisPlanningMilestoneStatus)) {
          throw new ZelavisPlanningValidationError("Invalid milestone status.");
        }
        const id = `ms_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
        const iso = new Date(now()).toISOString();
        const milestone: ZelavisPlanningMilestone = {
          id,
          projectId,
          title,
          ...(description ? { description } : {}),
          ...(targetDate ? { targetDate } : {}),
          status: status as ZelavisPlanningMilestoneStatus,
          createdAt: iso,
          updatedAt: iso,
        };
        yield* integration(() =>
          store.set(
            PLANNING_MILESTONES_NAMESPACE,
            milestoneKey(projectId, id),
            milestone as unknown as ZelavisSystemStoreValue,
          ),
        );
        return milestone;
      }));
    },

    cleanupProject(projectId) {
      return present(Effect.gen(function* () {
        const prefix = `${projectId}:`;
        const [issues, cycles, milestones] = yield* Effect.all([
          integration(() => store.list(PLANNING_ISSUES_NAMESPACE)),
          integration(() => store.list(PLANNING_CYCLES_NAMESPACE)),
          integration(() => store.list(PLANNING_MILESTONES_NAMESPACE)),
        ]);
        let deletedIssues = 0;
        let deletedCycles = 0;
        let deletedMilestones = 0;
        for (const entry of issues) {
          if (entry.key.startsWith(prefix) && (yield* integration(() => store.delete(PLANNING_ISSUES_NAMESPACE, entry.key)))) {
            deletedIssues += 1;
          }
        }
        for (const entry of cycles) {
          if (entry.key.startsWith(prefix) && (yield* integration(() => store.delete(PLANNING_CYCLES_NAMESPACE, entry.key)))) {
            deletedCycles += 1;
          }
        }
        for (const entry of milestones) {
          if (entry.key.startsWith(prefix) && (yield* integration(() => store.delete(PLANNING_MILESTONES_NAMESPACE, entry.key)))) {
            deletedMilestones += 1;
          }
        }
        yield* integration(() => store.delete(PLANNING_COUNTERS_NAMESPACE, projectId));
        return { deletedIssues, deletedCycles, deletedMilestones };
      }));
    },
  };
}
