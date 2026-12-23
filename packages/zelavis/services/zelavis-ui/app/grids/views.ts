/**
 * Scoped saved grid views persisted in browser localStorage per (project, tenant, collection).
 */

export interface SavedGridView {
  readonly name: string;
  readonly where?: string;
  readonly sort?: string;
  readonly hidden?: readonly string[];
  readonly pinned?: readonly string[];
  readonly limit?: string;
  readonly savedAt: string;
}

const MAX_SAVED_VIEWS = 32;

function storageKey(scope: { readonly projectId?: unknown; readonly tenant?: unknown; readonly collection?: unknown }): string {
  return `zelavis.db.views.v1:${String(scope.projectId ?? "")}:${String(scope.tenant ?? "")}:${String(scope.collection ?? "")}`;
}

function parseSavedViews(raw: string | null): SavedGridView[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((entry): entry is SavedGridView => Boolean(entry) && typeof entry === "object" && typeof (entry as { name?: unknown }).name === "string" && (entry as { name: string }).name.trim().length > 0)
      .slice(0, MAX_SAVED_VIEWS);
  } catch {
    return [];
  }
}

export function createGridViewsStore(
  storage: Storage,
  scope: { readonly projectId?: unknown; readonly tenant?: unknown; readonly collection?: unknown },
) {
  const key = storageKey(scope);
  return {
    list(): readonly SavedGridView[] {
      return parseSavedViews(storage.getItem(key));
    },
    save(view: Omit<SavedGridView, "savedAt">): readonly SavedGridView[] {
      const name = view.name.trim().slice(0, 64);
      if (!name) throw new Error("View name is required.");
      const existing = parseSavedViews(storage.getItem(key)).filter((item) => item.name !== name);
      const next: SavedGridView[] = [
        { ...view, name, savedAt: new Date().toISOString() },
        ...existing,
      ].slice(0, MAX_SAVED_VIEWS);
      storage.setItem(key, JSON.stringify(next));
      return next;
    },
    remove(name: string): readonly SavedGridView[] {
      const next = parseSavedViews(storage.getItem(key)).filter((item) => item.name !== name);
      if (next.length === 0) storage.removeItem(key);
      else storage.setItem(key, JSON.stringify(next));
      return next;
    },
  };
}
