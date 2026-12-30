import * as Effect from "effect/Effect";
import { integration, integrationValue, present, unwrapFailure } from "../core/runtime/effect-boundary.js";
import type {
  ZelavisSystemStore,
  ZelavisSystemStoreNamespace,
  ZelavisSystemStorePage,
  ZelavisSystemStoreRecord,
  ZelavisSystemStoreValue,
} from "../system-store.js";
import type { JsonObject } from "./json.js";
import { SYSTEM_TENANT_ID } from "./naming.js";
import type { DatabaseRuntimeApi } from "./runtime-api.js";

/**
 * `ZelavisSystemStore` backed directly by `zelavis/db`.
 *
 * Each logical System Store namespace maps 1-to-1 to a real `zelavis/db`
 * collection inside Tenant `zelavis-system` (`SYSTEM_TENANT_ID`), giving the
 * Platform the exact same storage engine, event log, shards, images, and
 * inspection capabilities as a native Zelavis App Project.
 */

const VALID_PREFIX_START = /^[A-Za-z]/u;
const SAFE_CHAR = /^[A-Za-z0-9-]$/u;

/**
 * Collision-free, reversible bijection from any System Store namespace string
 * to a valid `zelavis/db` collection name (`COLLECTION_NAME_PATTERN` and never
 * starting with reserved `zv_`/`zv.`).
 */
export function systemNamespaceToCollection(namespace: string): string {
  let encoded = "";
  for (const ch of namespace) {
    if (ch === "_") {
      encoded += "_u";
    } else if (ch === ".") {
      encoded += "__";
    } else if (SAFE_CHAR.test(ch)) {
      encoded += ch;
    } else {
      for (const byte of Buffer.from(ch, "utf8")) {
        encoded += `_x${byte.toString(16).padStart(2, "0")}`;
      }
    }
  }
  if (!VALID_PREFIX_START.test(encoded) || encoded.startsWith("zv_") || encoded.startsWith("ns_")) {
    return `ns_${encoded}`;
  }
  return encoded;
}

/** Inverse of `systemNamespaceToCollection`. */
export function collectionToSystemNamespace(collection: string): string {
  const body = collection.startsWith("ns_") ? collection.slice(3) : collection;
  let out = "";
  const hexBytes: number[] = [];
  const flushBytes = () => {
    if (hexBytes.length > 0) {
      out += Buffer.from(hexBytes).toString("utf8");
      hexBytes.length = 0;
    }
  };
  for (let i = 0; i < body.length; ) {
    if (body[i] === "_" && i + 1 < body.length) {
      const next = body[i + 1]!;
      if (next === "_") {
        flushBytes();
        out += ".";
        i += 2;
        continue;
      }
      if (next === "u") {
        flushBytes();
        out += "_";
        i += 2;
        continue;
      }
      if (next === "x" && i + 3 < body.length) {
        const parsed = Number.parseInt(body.slice(i + 2, i + 4), 16);
        if (!Number.isNaN(parsed)) {
          hexBytes.push(parsed);
          i += 4;
          continue;
        }
      }
    }
    flushBytes();
    out += body[i]!;
    i += 1;
  }
  flushBytes();
  return out;
}

function normalizePart(value: string, label: string): string {
  const normalized = value.trim();
  if (!normalized) {
    throw new TypeError(`System Store ${label} must be a non-empty string.`);
  }
  return normalized;
}

function cloneValue(value: ZelavisSystemStoreValue): ZelavisSystemStoreValue {
  return structuredClone(value);
}

function timestampAfter(previous: string): string {
  const previousTime = Date.parse(previous);
  return new Date(
    Math.max(Date.now(), Number.isFinite(previousTime) ? previousTime + 1 : 0),
  ).toISOString();
}

function valuesEqual(left: ZelavisSystemStoreValue, right: ZelavisSystemStoreValue): boolean {
  return JSON.stringify(left) === JSON.stringify(right);
}

function errorTagOf(error: unknown): string | undefined {
  const unwrapped = unwrapFailure(error);
  if (unwrapped && typeof unwrapped === "object" && "_tag" in unwrapped) {
    return String((unwrapped as { readonly _tag: unknown })._tag);
  }
  return undefined;
}

function documentToRecord(
  doc: { readonly id: string; readonly data: JsonObject; readonly updatedAt?: string },
  fallbackNamespace: string,
): ZelavisSystemStoreRecord {
  const data = doc.data as Record<string, unknown>;
  const namespace = typeof data.namespace === "string" ? data.namespace : fallbackNamespace;
  const key = typeof data.key === "string" ? data.key : doc.id;
  const updatedAt = typeof data.updatedAt === "string" ? data.updatedAt : (doc.updatedAt ?? new Date().toISOString());
  const rawValue = ("value" in data ? data.value : null) as ZelavisSystemStoreValue;
  return {
    namespace,
    key,
    value: cloneValue(rawValue),
    updatedAt,
  };
}

function recordToData(record: ZelavisSystemStoreRecord): JsonObject {
  return {
    namespace: record.namespace,
    key: record.key,
    value: cloneValue(record.value) as unknown as JsonObject[string],
    updatedAt: record.updatedAt,
  };
}

const IMPORT_RECORD = Symbol("zelavis.systemStore.importRecord");

interface ImportableSystemStore extends ZelavisSystemStore {
  readonly [IMPORT_RECORD]?: (record: ZelavisSystemStoreRecord) => Promise<ZelavisSystemStoreRecord>;
}

export interface DatabaseSystemStoreOptions {
  /** Tenant holding the System Store collections (defaults to `SYSTEM_TENANT_ID`, `"zelavis-system"`). */
  readonly tenantId?: string;
  /** Optional snapshot hook if the caller also wants native file snapshots. */
  readonly exportSnapshot?: ZelavisSystemStore["exportSnapshot"];
  /** Optional close hook invoked when `store.close()` runs. */
  readonly onClose?: () => Promise<void> | void;
}

export function createDatabaseSystemStore(
  database: DatabaseRuntimeApi,
  options: DatabaseSystemStoreOptions = {},
): ZelavisSystemStore {
  const tenantId = options.tenantId ?? SYSTEM_TENANT_ID;
  const tenant = database.forTenant(tenantId);
  const createdCollections = new Set<string>();

  const ensureCollection = (collection: string) =>
    Effect.gen(function* () {
      if (createdCollections.has(collection)) return;
      yield* integration(() => tenant.documents.createCollection({ name: collection, surface: "database" })).pipe(
        Effect.catch((failure) => {
          const tag = errorTagOf(failure);
          if (tag === "CollectionExists" || tag === "CollectionAlreadyExists" || tag === "DocumentConflict") {
            return Effect.void;
          }
          return Effect.fail(failure);
        }),
      );
      createdCollections.add(collection);
    });

  const readDoc = (collection: string, id: string) =>
    integration(() => tenant.documents.findById({ collection, id })).pipe(
      Effect.catch((failure) =>
        errorTagOf(failure) === "CollectionNotFound" ? Effect.succeed(undefined) : Effect.fail(failure),
      ),
    );

  const listAllRecords = (namespace: string) =>
    Effect.gen(function* () {
      const name = normalizePart(namespace, "namespace");
      const collection = systemNamespaceToCollection(name);
      const records: ZelavisSystemStoreRecord[] = [];
      let after: string | undefined;
      for (;;) {
        const page = yield* integration(() =>
          tenant.documents.findPage({
            collection,
            limit: 250,
            ...(after === undefined ? {} : { after: after as never }),
          }),
        ).pipe(
          Effect.catch((failure) =>
            errorTagOf(failure) === "CollectionNotFound"
              ? Effect.succeed({ documents: [], next: undefined })
              : Effect.fail(failure),
          ),
        );
        for (const doc of page.documents) {
          records.push(documentToRecord(doc, name));
        }
        if (!page.next || page.documents.length === 0) break;
        after = String(page.next);
      }
      records.sort((left, right) => (left.key < right.key ? -1 : left.key > right.key ? 1 : 0));
      return records;
    });

  return {
    namespaces(): Promise<readonly ZelavisSystemStoreNamespace[]> {
      return present(
        Effect.gen(function* () {
          const collections = yield* integration(() => tenant.documents.listCollections());
          const out: ZelavisSystemStoreNamespace[] = [];
          for (const col of collections) {
            const count = yield* integration(() => tenant.documents.count(col.name));
            if (count <= 0) continue;
            out.push({
              namespace: collectionToSystemNamespace(col.name),
              recordCount: count,
            });
          }
          out.sort((left, right) => (left.namespace < right.namespace ? -1 : left.namespace > right.namespace ? 1 : 0));
          return out;
        }),
      );
    },

    page(namespace: string, { limit, after }: { limit: number; after?: string }): Promise<ZelavisSystemStorePage> {
      return present(
        Effect.gen(function* () {
          const all = yield* listAllRecords(namespace);
          const filtered = after === undefined ? all : all.filter((record) => record.key > after);
          const slice = filtered.slice(0, limit + 1);
          const pageRecords = slice.slice(0, limit);
          return {
            records: pageRecords,
            ...(slice.length > limit && pageRecords.length > 0 ? { next: pageRecords[pageRecords.length - 1]!.key } : {}),
          };
        }),
      );
    },

    get(namespace: string, key: string): Promise<ZelavisSystemStoreRecord | undefined> {
      return present(
        Effect.gen(function* () {
          const name = normalizePart(namespace, "namespace");
          const normalizedKey = normalizePart(key, "key");
          const collection = systemNamespaceToCollection(name);
          const doc = yield* readDoc(collection, normalizedKey);
          return doc ? documentToRecord(doc, name) : undefined;
        }),
      );
    },

    set(namespace: string, key: string, value: ZelavisSystemStoreValue): Promise<ZelavisSystemStoreRecord> {
      return present(
        Effect.gen(function* () {
          const name = normalizePart(namespace, "namespace");
          const normalizedKey = normalizePart(key, "key");
          const collection = systemNamespaceToCollection(name);
          yield* ensureCollection(collection);

          for (let attempt = 0; attempt < 5; attempt++) {
            const existing = yield* readDoc(collection, normalizedKey);
            const record: ZelavisSystemStoreRecord = {
              namespace: name,
              key: normalizedKey,
              value: cloneValue(value),
              updatedAt: existing
                ? timestampAfter(documentToRecord(existing, name).updatedAt)
                : new Date().toISOString(),
            };
            if (!existing) {
              const inserted = yield* integration(() =>
                tenant.documents.insert({ collection, id: normalizedKey, data: recordToData(record) }),
              ).pipe(
                Effect.map(() => true),
                Effect.catch((failure) => {
                  const tag = errorTagOf(failure);
                  if (tag === "DocumentExists" || tag === "DocumentConflict" || tag === "DocumentAlreadyExists") return Effect.succeed(false);
                  return Effect.fail(failure);
                }),
              );
              if (inserted) return record;
              continue;
            }
            const updated = yield* integration(() =>
              tenant.documents.update({
                collection,
                id: normalizedKey,
                data: recordToData(record),
                mode: "replace",
                expectedVersion: existing.version,
              }),
            ).pipe(
              Effect.map(() => true),
              Effect.catch((failure) => {
                const tag = errorTagOf(failure);
                if (tag === "DocumentConflict" || tag === "DocumentNotFound") return Effect.succeed(false);
                return Effect.fail(failure);
              }),
            );
            if (updated) return record;
          }
          throw new Error(`System Store set("${name}", "${normalizedKey}") exceeded retry limit.`);
        }),
      );
    },

    setIfAbsent(
      namespace: string,
      key: string,
      value: ZelavisSystemStoreValue,
    ): Promise<{ created: boolean; record: ZelavisSystemStoreRecord }> {
      return present(
        Effect.gen(function* () {
          const name = normalizePart(namespace, "namespace");
          const normalizedKey = normalizePart(key, "key");
          const collection = systemNamespaceToCollection(name);
          yield* ensureCollection(collection);

          const record: ZelavisSystemStoreRecord = {
            namespace: name,
            key: normalizedKey,
            value: cloneValue(value),
            updatedAt: new Date().toISOString(),
          };
          const created = yield* integration(() =>
            tenant.documents.insert({ collection, id: normalizedKey, data: recordToData(record) }),
          ).pipe(
            Effect.map(() => true),
            Effect.catch((failure) => {
              const tag = errorTagOf(failure);
              if (tag === "DocumentConflict" || tag === "DocumentAlreadyExists") return Effect.succeed(false);
              return Effect.fail(failure);
            }),
          );
          if (created) return { created: true, record };
          const existing = yield* readDoc(collection, normalizedKey);
          if (!existing) {
            // Lost race to a concurrent delete; retry once.
            yield* integration(() =>
              tenant.documents.insert({ collection, id: normalizedKey, data: recordToData(record) }),
            );
            return { created: true, record };
          }
          return { created: false, record: documentToRecord(existing, name) };
        }),
      );
    },

    compareAndSet(
      namespace: string,
      key: string,
      expectedUpdatedAt: string,
      value: ZelavisSystemStoreValue,
      expectedValue?: ZelavisSystemStoreValue,
    ): Promise<ZelavisSystemStoreRecord | undefined> {
      return present(
        Effect.gen(function* () {
          const name = normalizePart(namespace, "namespace");
          const normalizedKey = normalizePart(key, "key");
          const collection = systemNamespaceToCollection(name);
          const existing = yield* readDoc(collection, normalizedKey);
          if (!existing) return undefined;
          const current = documentToRecord(existing, name);
          if (current.updatedAt !== expectedUpdatedAt) return undefined;
          if (expectedValue !== undefined && !valuesEqual(current.value, expectedValue)) return undefined;

          const record: ZelavisSystemStoreRecord = {
            namespace: name,
            key: normalizedKey,
            value: cloneValue(value),
            updatedAt: timestampAfter(current.updatedAt),
          };
          const updated = yield* integration(() =>
            tenant.documents.update({
              collection,
              id: normalizedKey,
              data: recordToData(record),
              mode: "replace",
              expectedVersion: existing.version,
            }),
          ).pipe(
            Effect.map(() => true),
            Effect.catch((failure) => {
              const tag = errorTagOf(failure);
              if (tag === "DocumentConflict" || tag === "DocumentNotFound") return Effect.succeed(false);
              return Effect.fail(failure);
            }),
          );
          return updated ? record : undefined;
        }),
      );
    },

    compareAndDelete(
      namespace: string,
      key: string,
      expectedUpdatedAt: string,
      expectedValue?: ZelavisSystemStoreValue,
    ): Promise<boolean> {
      return present(
        Effect.gen(function* () {
          const name = normalizePart(namespace, "namespace");
          const normalizedKey = normalizePart(key, "key");
          const collection = systemNamespaceToCollection(name);
          const existing = yield* readDoc(collection, normalizedKey);
          if (!existing) return false;
          const current = documentToRecord(existing, name);
          if (current.updatedAt !== expectedUpdatedAt) return false;
          if (expectedValue !== undefined && !valuesEqual(current.value, expectedValue)) return false;

          return yield* integration(() =>
            tenant.documents.delete({
              collection,
              id: normalizedKey,
              expectedVersion: existing.version,
            }),
          ).pipe(
            Effect.catch((failure) => {
              const tag = errorTagOf(failure);
              if (tag === "DocumentConflict" || tag === "DocumentNotFound" || tag === "CollectionNotFound") {
                return Effect.succeed(false);
              }
              return Effect.fail(failure);
            }),
          );
        }),
      );
    },

    delete(namespace: string, key: string): Promise<boolean> {
      return present(
        Effect.gen(function* () {
          const name = normalizePart(namespace, "namespace");
          const normalizedKey = normalizePart(key, "key");
          const collection = systemNamespaceToCollection(name);
          return yield* integration(() =>
            tenant.documents.delete({ collection, id: normalizedKey }),
          ).pipe(
            Effect.catch((failure) => {
              const tag = errorTagOf(failure);
              if (tag === "CollectionNotFound" || tag === "DocumentNotFound") return Effect.succeed(false);
              return Effect.fail(failure);
            }),
          );
        }),
      );
    },

    list(namespace: string): Promise<readonly ZelavisSystemStoreRecord[]> {
      return present(listAllRecords(namespace));
    },

    [IMPORT_RECORD](record: ZelavisSystemStoreRecord): Promise<ZelavisSystemStoreRecord> {
      return present(
        Effect.gen(function* () {
          const name = normalizePart(record.namespace, "namespace");
          const normalizedKey = normalizePart(record.key, "key");
          const collection = systemNamespaceToCollection(name);
          yield* ensureCollection(collection);
          const preserved: ZelavisSystemStoreRecord = {
            namespace: name,
            key: normalizedKey,
            value: cloneValue(record.value),
            updatedAt: record.updatedAt,
          };
          for (let attempt = 0; attempt < 5; attempt++) {
            const existing = yield* readDoc(collection, normalizedKey);
            if (!existing) {
              const inserted = yield* integration(() =>
                tenant.documents.insert({ collection, id: normalizedKey, data: recordToData(preserved) }),
              ).pipe(
                Effect.map(() => true),
                Effect.catch((failure) => {
                  const tag = errorTagOf(failure);
                  if (tag === "DocumentExists" || tag === "DocumentConflict" || tag === "DocumentAlreadyExists") return Effect.succeed(false);
                  return Effect.fail(failure);
                }),
              );
              if (inserted) return preserved;
              continue;
            }
            const updated = yield* integration(() =>
              tenant.documents.update({
                collection,
                id: normalizedKey,
                data: recordToData(preserved),
                mode: "replace",
                expectedVersion: existing.version,
              }),
            ).pipe(
              Effect.map(() => true),
              Effect.catch((failure) => {
                const tag = errorTagOf(failure);
                if (tag === "DocumentConflict" || tag === "DocumentNotFound") return Effect.succeed(false);
                return Effect.fail(failure);
              }),
            );
            if (updated) return preserved;
          }
          throw new Error(`System Store importRecord("${name}", "${normalizedKey}") exceeded retry limit.`);
        }),
      );
    },

    ...(options.exportSnapshot ? { exportSnapshot: options.exportSnapshot } : {}),
    ...(options.onClose ? { close: options.onClose } : {}),
  } as ImportableSystemStore;
}

/**
 * Copies every record from `source` into `target` (preserving values and `updatedAt` timestamps
 * across all namespaces so fingerprint-sensitive consumers such as `systemStoreIdentitySource`
 * see an identical history after migrating from `system/zelavis.sqlite` into `zelavis/db`).
 */
export function migrateSystemStoreRecords(
  source: ZelavisSystemStore,
  target: ZelavisSystemStore,
): Promise<{ readonly namespaces: number; readonly records: number }> {
  return present(
    Effect.gen(function* () {
      const importer = (target as ImportableSystemStore)[IMPORT_RECORD];
      const namespaces = yield* integrationValue(source.namespaces());
      let records = 0;
      for (const ns of namespaces) {
        let after: string | undefined;
        for (;;) {
          const page = yield* integrationValue(
            source.page(ns.namespace, { limit: 200, ...(after === undefined ? {} : { after }) }),
          );
          for (const rec of page.records) {
            const existing = yield* integrationValue(target.get(rec.namespace, rec.key));
            if (!existing || !valuesEqual(existing.value, rec.value) || (importer !== undefined && existing.updatedAt !== rec.updatedAt)) {
              if (importer) {
                yield* integrationValue(importer(rec));
              } else {
                yield* integrationValue(target.set(rec.namespace, rec.key, rec.value));
              }
              records += 1;
            }
          }
          if (!page.next || page.records.length === 0) break;
          after = page.next;
        }
      }
      return { namespaces: namespaces.length, records };
    }),
  );
}

/**
 * Serves all System Store reads from `primary` (`zelavis/db`) while mirroring committed
 * mutations into `mirror` (`system/zelavis.sqlite`) so live HA storage cutover,
 * pre-migration release rollbacks, and host recovery tools remain 100% compatible.
 */
export function createMirroredDatabaseSystemStore(
  primary: ZelavisSystemStore,
  mirror: ZelavisSystemStore,
): ZelavisSystemStore {
  return {
    namespaces: () => primary.namespaces(),
    page: (namespace, options) => primary.page(namespace, options),
    get: (namespace, key) => primary.get(namespace, key),
    list: (namespace) => primary.list(namespace),
    set: (namespace, key, value) =>
      present(
        Effect.gen(function* () {
          const record = yield* integrationValue(primary.set(namespace, key, value));
          yield* integrationValue(mirror.set(namespace, key, record.value));
          return record;
        }),
      ),
    setIfAbsent: (namespace, key, value) =>
      present(
        Effect.gen(function* () {
          const result = yield* integrationValue(primary.setIfAbsent(namespace, key, value));
          if (result.created) {
            yield* integrationValue(mirror.set(namespace, key, result.record.value));
          }
          return result;
        }),
      ),
    compareAndSet: (namespace, key, expectedUpdatedAt, value, expectedValue) =>
      present(
        Effect.gen(function* () {
          const updated = yield* integrationValue(
            primary.compareAndSet(namespace, key, expectedUpdatedAt, value, expectedValue),
          );
          if (updated) {
            yield* integrationValue(mirror.set(namespace, key, updated.value));
          }
          return updated;
        }),
      ),
    compareAndDelete: (namespace, key, expectedUpdatedAt, expectedValue) =>
      present(
        Effect.gen(function* () {
          const deleted = yield* integrationValue(
            primary.compareAndDelete(namespace, key, expectedUpdatedAt, expectedValue),
          );
          if (deleted) {
            yield* integrationValue(mirror.delete(namespace, key));
          }
          return deleted;
        }),
      ),
    delete: (namespace, key) =>
      present(
        Effect.gen(function* () {
          const deleted = yield* integrationValue(primary.delete(namespace, key));
          if (deleted) {
            yield* integrationValue(mirror.delete(namespace, key));
          }
          return deleted;
        }),
      ),
    ...(mirror.exportSnapshot ? { exportSnapshot: (destinationPath: string) => mirror.exportSnapshot!(destinationPath) } : {}),
    close: () =>
      present(
        Effect.gen(function* () {
          yield* integrationValue(primary.close?.()).pipe(Effect.orElseSucceed(() => undefined));
          yield* integrationValue(mirror.close?.()).pipe(Effect.orElseSucceed(() => undefined));
        }),
      ),
  };
}
