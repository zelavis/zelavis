import { Effect } from "effect";
import { integration, present } from "../core/runtime/effect-boundary.js";
import type { ZelavisSystemStore, ZelavisSystemStoreValue } from "../system-store.js";

/**
 * Real-Time Collaboration subsystem scoped to Zelavis Projects:
 * - Ephemeral bounded Presence (heartbeats, cursor/selection state, TTL expiry)
 * - Optimistic CAS Shared Editing (versioned collaborative documents per surface)
 * - Persistent Threaded Comments (create, reply, resolve/unresolve, delete)
 * - Bounded live event fan-out for SSE streams
 */

export const COLLAB_DOCS_NAMESPACE = "collab.documents.v1";
export const COLLAB_COMMENTS_NAMESPACE = "collab.comments.v1";

export const COLLAB_DEFAULT_PRESENCE_TTL_MS = 30_000;
export const COLLAB_MAX_PEERS_PER_SURFACE = 64;
export const COLLAB_MAX_DOCUMENT_BYTES = 256 * 1024;
export const COLLAB_MAX_COMMENT_CHARS = 8_000;
export const COLLAB_MAX_SUBSCRIBERS_PER_PROJECT = 128;

export interface ZelavisPresenceCursor {
  readonly x?: number;
  readonly y?: number;
  readonly path?: string;
  readonly selection?: string;
}

export interface ZelavisPresenceEntry {
  readonly projectId: string;
  readonly surfaceId: string;
  readonly principalId: string;
  readonly displayName?: string;
  readonly status: "active" | "idle";
  readonly cursor?: ZelavisPresenceCursor;
  readonly updatedAt: string;
  readonly expiresAt: string;
}

export interface ZelavisSharedDocumentState {
  readonly projectId: string;
  readonly surfaceId: string;
  readonly revision: number;
  readonly content: string;
  readonly updatedBy: string;
  readonly updatedAt: string;
}

export interface ZelavisCollaborationComment {
  readonly id: string;
  readonly projectId: string;
  readonly surfaceId: string;
  readonly parentId?: string;
  readonly authorId: string;
  readonly authorName?: string;
  readonly body: string;
  readonly resolved: boolean;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export type ZelavisCollaborationEvent =
  | { readonly type: "presence"; readonly projectId: string; readonly surfaceId: string; readonly peers: readonly ZelavisPresenceEntry[] }
  | { readonly type: "document"; readonly projectId: string; readonly surfaceId: string; readonly document: ZelavisSharedDocumentState }
  | { readonly type: "comment"; readonly projectId: string; readonly surfaceId: string; readonly action: "created" | "updated" | "deleted"; readonly commentId: string; readonly comment?: ZelavisCollaborationComment };

export class ZelavisCollaborationValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ZelavisCollaborationValidationError";
  }
}

export class ZelavisCollaborationNotFoundError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ZelavisCollaborationNotFoundError";
  }
}

export class ZelavisCollaborationConflictError extends Error {
  readonly current: ZelavisSharedDocumentState;
  constructor(message: string, current: ZelavisSharedDocumentState) {
    super(message);
    this.name = "ZelavisCollaborationConflictError";
    this.current = current;
  }
}

const isObj = (v: unknown): v is Record<string, unknown> =>
  v !== null && typeof v === "object" && !Array.isArray(v);

function cleanSurfaceId(raw: unknown): string {
  const value = typeof raw === "string" ? raw.trim() : "";
  if (!value || value.length > 180) {
    throw new ZelavisCollaborationValidationError("surfaceId is required (1..180 chars).");
  }
  return value;
}

function parseCursor(raw: unknown): ZelavisPresenceCursor | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (!isObj(raw)) throw new ZelavisCollaborationValidationError("cursor must be an object.");
  const x = typeof raw.x === "number" && Number.isFinite(raw.x) ? raw.x : undefined;
  const y = typeof raw.y === "number" && Number.isFinite(raw.y) ? raw.y : undefined;
  const path = typeof raw.path === "string" ? raw.path.slice(0, 240) : undefined;
  const selection = typeof raw.selection === "string" ? raw.selection.slice(0, 240) : undefined;
  return {
    ...(x !== undefined ? { x } : {}),
    ...(y !== undefined ? { y } : {}),
    ...(path !== undefined ? { path } : {}),
    ...(selection !== undefined ? { selection } : {}),
  };
}

export interface ZelavisCollaborationController {
  heartbeat(
    projectId: string,
    principal: { readonly id: string; readonly displayName?: string },
    input: unknown,
  ): { readonly entry: ZelavisPresenceEntry; readonly peers: readonly ZelavisPresenceEntry[] };
  listPresence(projectId: string, surfaceId?: string): readonly ZelavisPresenceEntry[];
  getDocument(projectId: string, surfaceId: string): Promise<ZelavisSharedDocumentState>;
  updateDocument(
    projectId: string,
    principalId: string,
    input: unknown,
  ): Promise<ZelavisSharedDocumentState>;
  listComments(projectId: string, surfaceId?: string): Promise<readonly ZelavisCollaborationComment[]>;
  addComment(
    projectId: string,
    author: { readonly id: string; readonly displayName?: string },
    input: unknown,
  ): Promise<ZelavisCollaborationComment>;
  updateComment(
    projectId: string,
    commentId: string,
    patch: unknown,
  ): Promise<ZelavisCollaborationComment>;
  deleteComment(projectId: string, commentId: string): Promise<boolean>;
  subscribe(projectId: string, listener: (event: ZelavisCollaborationEvent) => void): () => void;
  cleanupProject(projectId: string): Promise<{ readonly deletedDocuments: number; readonly deletedComments: number }>;
}

export function createCollaborationController(options: {
  readonly store: ZelavisSystemStore;
  readonly presenceTtlMs?: number;
  readonly now?: () => number;
}): ZelavisCollaborationController {
  const { store } = options;
  const presenceTtlMs = Math.max(5_000, options.presenceTtlMs ?? COLLAB_DEFAULT_PRESENCE_TTL_MS);
  const now = options.now ?? Date.now;

  // Map<`${projectId}:${surfaceId}`, Map<principalId, ZelavisPresenceEntry>>
  const presenceBySurface = new Map<string, Map<string, ZelavisPresenceEntry>>();
  const listenersByProject = new Map<string, Set<(event: ZelavisCollaborationEvent) => void>>();

  const emit = (event: ZelavisCollaborationEvent) => {
    const listeners = listenersByProject.get(event.projectId);
    if (!listeners) return;
    for (const listener of listeners) {
      Effect.runSync(
        Effect.try({ try: () => listener(event), catch: () => undefined }).pipe(Effect.ignore),
      );
    }
  };

  const pruneSurface = (key: string, atMs: number): Map<string, ZelavisPresenceEntry> => {
    let map = presenceBySurface.get(key);
    if (!map) {
      map = new Map();
      presenceBySurface.set(key, map);
      return map;
    }
    for (const [principalId, entry] of map) {
      if (Date.parse(entry.expiresAt) <= atMs) map.delete(principalId);
    }
    if (map.size === 0) presenceBySurface.delete(key);
    return map;
  };

  const docKey = (projectId: string, surfaceId: string) => `${projectId}:${surfaceId}`;
  const commentKey = (projectId: string, commentId: string) => `${projectId}:${commentId}`;

  return {
    heartbeat(projectId, principal, raw) {
      if (!isObj(raw)) throw new ZelavisCollaborationValidationError("Presence payload must be an object.");
      const surfaceId = cleanSurfaceId(raw.surfaceId);
      const status = raw.status === "idle" ? "idle" : "active";
      const cursor = parseCursor(raw.cursor);
      const displayName =
        typeof raw.displayName === "string" && raw.displayName.trim()
          ? raw.displayName.trim().slice(0, 80)
          : principal.displayName;
      const at = now();
      const key = docKey(projectId, surfaceId);
      const surfaceMap = pruneSurface(key, at);
      if (!surfaceMap.has(principal.id) && surfaceMap.size >= COLLAB_MAX_PEERS_PER_SURFACE) {
        const oldestKey = surfaceMap.keys().next().value;
        if (oldestKey !== undefined) surfaceMap.delete(oldestKey);
      }
      const entry: ZelavisPresenceEntry = {
        projectId,
        surfaceId,
        principalId: principal.id,
        ...(displayName ? { displayName } : {}),
        status,
        ...(cursor ? { cursor } : {}),
        updatedAt: new Date(at).toISOString(),
        expiresAt: new Date(at + presenceTtlMs).toISOString(),
      };
      surfaceMap.set(principal.id, entry);
      presenceBySurface.set(key, surfaceMap);
      const peers = [...surfaceMap.values()];
      emit({ type: "presence", projectId, surfaceId, peers });
      return { entry, peers };
    },

    listPresence(projectId, surfaceId) {
      const at = now();
      if (surfaceId !== undefined) {
        const clean = cleanSurfaceId(surfaceId);
        const key = docKey(projectId, clean);
        const map = presenceBySurface.get(key);
        if (!map) return [];
        const live = pruneSurface(key, at);
        return [...live.values()];
      }
      const prefix = `${projectId}:`;
      const all: ZelavisPresenceEntry[] = [];
      for (const key of [...presenceBySurface.keys()]) {
        if (!key.startsWith(prefix)) continue;
        const live = pruneSurface(key, at);
        for (const entry of live.values()) all.push(entry);
      }
      return all;
    },

    getDocument(projectId, surfaceId) {
      return present(Effect.gen(function* () {
        const clean = cleanSurfaceId(surfaceId);
        const record = yield* integration(() => store.get(COLLAB_DOCS_NAMESPACE, docKey(projectId, clean)));
        if (!record) {
          return {
            projectId,
            surfaceId: clean,
            revision: 0,
            content: "",
            updatedBy: "",
            updatedAt: new Date(0).toISOString(),
          };
        }
        return record.value as unknown as ZelavisSharedDocumentState;
      }));
    },

    updateDocument(projectId, principalId, raw) {
      return present(Effect.gen(function* () {
        if (!isObj(raw)) throw new ZelavisCollaborationValidationError("Document update payload must be an object.");
        const surfaceId = cleanSurfaceId(raw.surfaceId);
        const content = typeof raw.content === "string" ? raw.content : undefined;
        if (content === undefined) throw new ZelavisCollaborationValidationError("content string is required.");
        if (new TextEncoder().encode(content).byteLength > COLLAB_MAX_DOCUMENT_BYTES) {
          throw new ZelavisCollaborationValidationError(`Document exceeds ${COLLAB_MAX_DOCUMENT_BYTES} bytes.`);
        }
        const expectedRevision = raw.expectedRevision;
        if (typeof expectedRevision !== "number" || !Number.isInteger(expectedRevision) || expectedRevision < 0) {
          throw new ZelavisCollaborationValidationError("expectedRevision must be a non-negative integer.");
        }

        const key = docKey(projectId, surfaceId);
        const existingRecord = yield* integration(() => store.get(COLLAB_DOCS_NAMESPACE, key));
        const current: ZelavisSharedDocumentState = existingRecord
          ? (existingRecord.value as unknown as ZelavisSharedDocumentState)
          : {
              projectId,
              surfaceId,
              revision: 0,
              content: "",
              updatedBy: "",
              updatedAt: new Date(0).toISOString(),
            };

        if (current.revision !== expectedRevision) {
          throw new ZelavisCollaborationConflictError(
            `Revision conflict: expected ${expectedRevision}, current is ${current.revision}.`,
            current,
          );
        }

        const next: ZelavisSharedDocumentState = {
          projectId,
          surfaceId,
          revision: current.revision + 1,
          content,
          updatedBy: principalId,
          updatedAt: new Date(now()).toISOString(),
        };
        yield* integration(() =>
          store.set(COLLAB_DOCS_NAMESPACE, key, next as unknown as ZelavisSystemStoreValue),
        );
        emit({ type: "document", projectId, surfaceId, document: next });
        return next;
      }));
    },

    listComments(projectId, surfaceId) {
      return present(Effect.gen(function* () {
        const clean = surfaceId !== undefined ? cleanSurfaceId(surfaceId) : undefined;
        const records = yield* integration(() => store.list(COLLAB_COMMENTS_NAMESPACE));
        return records
          .map((r) => r.value as unknown as ZelavisCollaborationComment)
          .filter(
            (c): c is ZelavisCollaborationComment =>
              Boolean(c) && c.projectId === projectId && (clean === undefined || c.surfaceId === clean),
          )
          .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      }));
    },

    addComment(projectId, author, raw) {
      return present(Effect.gen(function* () {
        if (!isObj(raw)) throw new ZelavisCollaborationValidationError("Comment payload must be an object.");
        const surfaceId = cleanSurfaceId(raw.surfaceId);
        const body = typeof raw.body === "string" ? raw.body.trim() : "";
        if (!body || body.length > COLLAB_MAX_COMMENT_CHARS) {
          throw new ZelavisCollaborationValidationError(`Comment body is required (1..${COLLAB_MAX_COMMENT_CHARS} chars).`);
        }
        const parentId =
          typeof raw.parentId === "string" && raw.parentId.trim() ? raw.parentId.trim() : undefined;
        if (parentId) {
          const parent = yield* integration(() =>
            store.get(COLLAB_COMMENTS_NAMESPACE, commentKey(projectId, parentId)),
          );
          if (!parent) throw new ZelavisCollaborationNotFoundError(`Parent comment "${parentId}" not found.`);
        }
        const id = `cmt_${crypto.randomUUID().replaceAll("-", "").slice(0, 12)}`;
        const iso = new Date(now()).toISOString();
        const comment: ZelavisCollaborationComment = {
          id,
          projectId,
          surfaceId,
          ...(parentId ? { parentId } : {}),
          authorId: author.id,
          ...(author.displayName ? { authorName: author.displayName } : {}),
          body,
          resolved: false,
          createdAt: iso,
          updatedAt: iso,
        };
        yield* integration(() =>
          store.set(
            COLLAB_COMMENTS_NAMESPACE,
            commentKey(projectId, id),
            comment as unknown as ZelavisSystemStoreValue,
          ),
        );
        emit({ type: "comment", projectId, surfaceId, action: "created", commentId: id, comment });
        return comment;
      }));
    },

    updateComment(projectId, commentId, raw) {
      return present(Effect.gen(function* () {
        if (!isObj(raw)) throw new ZelavisCollaborationValidationError("Comment patch must be an object.");
        const existingRecord = yield* integration(() =>
          store.get(COLLAB_COMMENTS_NAMESPACE, commentKey(projectId, commentId)),
        );
        if (!existingRecord) throw new ZelavisCollaborationNotFoundError(`Comment "${commentId}" not found.`);
        const current = existingRecord.value as unknown as ZelavisCollaborationComment;
        const body = raw.body === undefined ? current.body : typeof raw.body === "string" ? raw.body.trim() : "";
        if (!body || body.length > COLLAB_MAX_COMMENT_CHARS) {
          throw new ZelavisCollaborationValidationError(`Comment body must be 1..${COLLAB_MAX_COMMENT_CHARS} chars.`);
        }
        const resolved =
          raw.resolved === undefined
            ? current.resolved
            : typeof raw.resolved === "boolean"
              ? raw.resolved
              : (() => {
                  throw new ZelavisCollaborationValidationError("resolved must be a boolean.");
                })();
        const updated: ZelavisCollaborationComment = {
          ...current,
          body,
          resolved,
          updatedAt: new Date(now()).toISOString(),
        };
        yield* integration(() =>
          store.set(
            COLLAB_COMMENTS_NAMESPACE,
            commentKey(projectId, commentId),
            updated as unknown as ZelavisSystemStoreValue,
          ),
        );
        emit({
          type: "comment",
          projectId,
          surfaceId: updated.surfaceId,
          action: "updated",
          commentId: updated.id,
          comment: updated,
        });
        return updated;
      }));
    },

    deleteComment(projectId, commentId) {
      return present(Effect.gen(function* () {
        const existingRecord = yield* integration(() =>
          store.get(COLLAB_COMMENTS_NAMESPACE, commentKey(projectId, commentId)),
        );
        if (!existingRecord) return false;
        const current = existingRecord.value as unknown as ZelavisCollaborationComment;
        const deleted = yield* integration(() =>
          store.delete(COLLAB_COMMENTS_NAMESPACE, commentKey(projectId, commentId)),
        );
        if (deleted) {
          emit({
            type: "comment",
            projectId,
            surfaceId: current.surfaceId,
            action: "deleted",
            commentId,
          });
        }
        return deleted;
      }));
    },

    subscribe(projectId, listener) {
      let set = listenersByProject.get(projectId);
      if (!set) {
        set = new Set();
        listenersByProject.set(projectId, set);
      }
      if (set.size >= COLLAB_MAX_SUBSCRIBERS_PER_PROJECT) {
        const oldest = set.values().next().value;
        if (oldest) set.delete(oldest);
      }
      set.add(listener);
      return () => {
        const current = listenersByProject.get(projectId);
        if (!current) return;
        current.delete(listener);
        if (current.size === 0) listenersByProject.delete(projectId);
      };
    },

    cleanupProject(projectId) {
      return present(Effect.gen(function* () {
        const prefix = `${projectId}:`;
        for (const key of [...presenceBySurface.keys()]) {
          if (key.startsWith(prefix)) presenceBySurface.delete(key);
        }
        const [docs, comments] = yield* Effect.all([
          integration(() => store.list(COLLAB_DOCS_NAMESPACE)),
          integration(() => store.list(COLLAB_COMMENTS_NAMESPACE)),
        ]);
        let deletedDocuments = 0;
        let deletedComments = 0;
        for (const entry of docs) {
          if (entry.key.startsWith(prefix) && (yield* integration(() => store.delete(COLLAB_DOCS_NAMESPACE, entry.key)))) {
            deletedDocuments += 1;
          }
        }
        for (const entry of comments) {
          if (entry.key.startsWith(prefix) && (yield* integration(() => store.delete(COLLAB_COMMENTS_NAMESPACE, entry.key)))) {
            deletedComments += 1;
          }
        }
        return { deletedDocuments, deletedComments };
      }));
    },
  };
}
