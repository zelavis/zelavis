import { Effect } from "effect";
import type { DocumentCursor } from "zelavis/db";
import { dbCall, hostingError, type Fields, type HostingStore } from "./runtime.js";

/**
 * Brings the plans and provisions stored by `@zelavis/hosting@1.0.0-alpha.1` to the current shape, before anything reads
 * them. That release sold native Projects as the recipe `@zelavis/app`; now a plan says `zelavis` and a provision `kind`.
 * This module is the only place that knows the earlier shape.
 */
const EARLIER_NATIVE_RECIPE = "@zelavis/app";
const STATE = "hosting_state";
const FORMAT = "format", CURRENT_FORMAT = 2;
const PAGE = 100;

const isObject = (value: unknown): value is Fields => typeof value === "object" && value !== null && !Array.isArray(value);
const unsupported = (id: string) => hostingError(503, "hosting_state_unsupported",
  `Hosting record ${id} has no published shape; Hosting was not upgraded and nothing was changed.`);

function currentPlan(plan: unknown): Fields | undefined {
  if (!isObject(plan) || !isObject(plan.limits)) return undefined;
  if (typeof plan.limits.zelavis === "boolean") return plan;
  const { recipes, ...limits } = plan.limits;
  if (recipes === undefined) return { ...plan, limits: { ...limits, zelavis: true } };
  if (!Array.isArray(recipes) || recipes.length === 0) return undefined;
  const others = recipes.filter(recipe => recipe !== EARLIER_NATIVE_RECIPE);
  return { ...plan, limits: { ...limits, zelavis: others.length < recipes.length, ...(others.length > 0 ? { recipes: others } : {}) } };
}

/** The record as this release stores it, itself when it already is, or `undefined` for a shape no release wrote. */
function currentRecord(collection: string, record: unknown): Fields | undefined {
  if (!isObject(record)) return undefined;
  if (collection === "hosting_plans") {
    const next: Record<string, Fields> = {};
    for (const [stage, plan] of Object.entries(record)) {
      const converted = currentPlan(plan);
      if (!converted) return undefined;
      next[stage] = converted;
    }
    return next;
  }
  if (record.kind !== undefined) return record;
  if (typeof record.recipeName !== "string") return undefined;
  const { recipeName, ...provision } = record;
  return recipeName === EARLIER_NATIVE_RECIPE ? { ...provision, kind: "zelavis" } : { ...provision, kind: "recipe", recipeName };
}

/** Both collections are checked whole before the first record changes; each original is kept beside the state's format. */
export const upgradeHostingState = Effect.fn("Hosting.upgradeState")(function* (store: HostingStore, collections: readonly string[]) {
  yield* store.ensure(STATE);
  const format = yield* dbCall(() => store.documents.findById({ collection: STATE, id: FORMAT }));
  if (format?.data.version === CURRENT_FORMAT) return;
  const unrestricted: string[] = [];
  for (const convert of [false, true]) {
    for (const collection of collections) {
      let after: DocumentCursor | undefined;
      do {
        const page = yield* dbCall(() => store.documents.findPage({ collection, limit: PAGE, after }));
        for (const { id, data } of page.documents) {
          const current = currentRecord(collection, data);
          if (!current) return yield* unsupported(`${collection}/${id}`);
          if (JSON.stringify(current) === JSON.stringify(data)) continue;
          if (!convert) {
            if (Object.values(data).some(plan => isObject(plan) && isObject(plan.limits) && plan.limits.recipes === undefined)) unrestricted.push(id);
            continue;
          }
          yield* store.transaction(tx => Effect.gen(function* () {
            const kept = `${collection}:${id}`;
            const exists = yield* dbCall(() => tx.get({ collection: STATE, id: kept }));
            yield* store.put(tx, STATE, kept, { original: data }, exists !== undefined && exists !== null);
            yield* store.put(tx, collection, id, current, true);
          }));
        }
        after = page.next;
      } while (after);
    }
  }
  yield* store.transaction(tx => store.put(tx, STATE, FORMAT, { version: CURRENT_FORMAT }, format !== undefined && format !== null));
  // The earlier plan form read a blank list as "any recipe", which its customers' page still offered as native Projects only.
  if (unrestricted.length > 0) {
    yield* Effect.logWarning("Hosting plans that named no recipes now sell native Zelavis Projects only. Add the recipes they should also allow.", { plans: unrestricted });
  }
});
