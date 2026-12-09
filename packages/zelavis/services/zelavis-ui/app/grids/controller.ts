import { schemaVersions } from "../schema-editor.ts";
import { schemaRecordFields } from "../schema-record.ts";
import { draftJournal, type InspectorDraft } from "./drafts.ts";
import { Cause, Effect, Fiber } from "effect";
import { getRouter } from "fuzor/runtime";
import { request, object } from "../api.ts";
import { button, message, node } from "../dom.ts";
import { dropdown } from "../dropdown.ts";
import { gridData, filterOperators, filterParam, hiddenParam, orderVisibleColumns, parseFilter, parseHidden, parsePinned, parseSort, parseEdit, pinnedParam, changedRecord, type FilterOperator, type GridAdapter, type GridAdapterOptions, type GridRecord } from "./model.ts";
import { createGridViewsStore } from "./views.ts";

/** A mounted workspace piece: the grid or schema editor. `update` receives the freshest public answer; `dispose` ends its work. */
export type PersistentClient = { update(props: Record<string, unknown>, operation?: { readonly signal: AbortSignal }): unknown; dispose(): unknown };

/** The database workspace component owns the shared workspace; vendor grids only render and edit cells. */
export function mountPersistent(host: HTMLElement, initialProps: Record<string, unknown>) {
  let props = initialProps;
  const router = getRouter(host.ownerDocument);
  if (!router) throw new Error("The grid needs the dashboard router.");
  let initial = gridData(typeof props.recordsJson === "string" ? JSON.parse(props.recordsJson) : props.records as unknown[]);
  const originals = new Map(initial.records.map(row => [row.id, row]));
  const drafts = new Map<string, GridRecord>();
  const readonly = props.readonly === true;
  let adapter: GridAdapter | undefined;
  let disposed = false, revision = 0, busy = false;
  const lifetime = new AbortController();
  let saveFiber: Fiber.Fiber<unknown, never> | undefined;
  const gridHost = node("div", { class: "database-grid", "aria-label": "Database records" });
  const status = node("div", { "aria-live": "polite" });
  const draftStatus = node("div", { "aria-live": "polite", class: "draft-status" });
  let inspectorDraft: InspectorDraft | undefined;
  let journal: ReturnType<typeof draftJournal> | undefined;
  if (!readonly && typeof props.draftScope === "string") {
    Effect.runSync(Effect.try({ try: () => draftJournal(host.ownerDocument.defaultView!.sessionStorage, { draftScope: props.draftScope, projectId: props.projectId, tenant: props.tenant, collection: props.collection }), catch: cause => cause }).pipe(
      Effect.flatMap(storage => { journal = storage; return storage.read; }),
      Effect.map(saved => { for (const row of saved.records) drafts.set(row.id, row); inspectorDraft = saved.inspector; if (saved.records.length || saved.inspector) draftStatus.replaceChildren(message("Restored this tab's unsaved drafts; saves still check original record versions.")); }),
      Effect.catch(cause => Effect.sync(() => draftStatus.replaceChildren(message(`Draft restoration unavailable: ${String(cause)}`, true))))
    ));
  }
  function retainDrafts() {
    if (!journal) return;
    Effect.runSync(journal.write({ records: [...drafts.values()], ...(inspectorDraft ? { inspector: inspectorDraft } : {}) }).pipe(Effect.tap(() => Effect.sync(() => draftStatus.replaceChildren())), Effect.catch(cause => Effect.sync(() => draftStatus.replaceChildren(message(`Drafts remain in memory, but reload recovery failed: ${String(cause)}`, true))))));
  }
  const inspector = node("section", { class: "record-inspector" });
  function search(values: Record<string, string | undefined>) {
    const next = new URL(router!.url());
    for (const [key, value] of Object.entries(values)) { if (value === undefined) next.searchParams.delete(key); else next.searchParams.set(key, value); }
    if (next.href !== router!.url()) void router!.navigate(next.pathname + next.search + next.hash).catch(error => status.replaceChildren(message(String(error), true)));
  }
  // Filter and sort go to the database: they change the URL, the server view re-queries, and the grid receives the new window.
  const where = parseFilter(new URL(router.url()).searchParams.get("databaseWhere")), order = parseSort(new URL(router.url()).searchParams.get("databaseSort"));
  const paths = node("datalist", { id: `grid-fields-${props.collection ?? "records"}` }, ...initial.columns.filter(column => column.key !== undefined).map(column => node("option", { value: column.key! })));
  const filterPath = node("input", { "aria-label": "Filter field", placeholder: "Field", list: paths.id, value: where?.path ?? "" });
  const filterOp = dropdown({ label: "Filter operator", value: where?.op ?? "eq" }, filterOperators.map(op => ({ value: op, label: op })));
  const filterText = node("input", { "aria-label": "Filter value", placeholder: "Value (JSON or text)", value: where ? (typeof where.value === "string" ? where.value : JSON.stringify(where.value)) : "" });
  const filterForm = node("form", { class: "grid-filter grid-controls" }, paths, filterPath, filterOp, filterText, node("button", { type: "submit" }, "Apply filter"), button("Clear filter", () => search({ databaseWhere: undefined, databaseAfter: undefined, databaseRow: undefined })));
  filterForm.addEventListener("submit", event => { event.preventDefault(); search({ databaseWhere: filterPath.value ? filterParam(filterPath.value, filterOp.value as FilterOperator, filterText.value) : undefined, databaseAfter: undefined, databaseRow: undefined }); });
  const sortPath = node("input", { "aria-label": "Sort field", placeholder: "Sort by field", list: paths.id, value: order?.path ?? "" });
  const sortDirection = dropdown({ label: "Sort direction", value: order?.direction ?? "asc" }, [{ value: "asc", label: "ascending" }, { value: "desc", label: "descending" }]);
  const sortForm = node("form", { class: "grid-sort grid-controls" }, sortPath, sortDirection, node("button", { type: "submit" }, "Sort"), button("Server order", () => search({ databaseSort: undefined, databaseAfter: undefined, databaseRow: undefined })));
  sortForm.addEventListener("submit", event => { event.preventDefault(); search({ databaseSort: sortPath.value ? `${sortPath.value}:${sortDirection.value}` : undefined, databaseAfter: undefined, databaseRow: undefined }); });
  const queryError = node("div", { "aria-live": "polite" });
  const columnsMenu = node("details", { class: "grid-columns" }, node("summary", {}, "Columns"));
  const viewsMenu = node("details", { class: "grid-views" }, node("summary", {}, "Views"));
  let viewsStore: ReturnType<typeof createGridViewsStore> | undefined;
  try {
    const ls = host.ownerDocument.defaultView?.localStorage;
    if (ls && props.collection) {
      viewsStore = createGridViewsStore(ls, { projectId: props.projectId, tenant: props.tenant, collection: props.collection });
    }
  } catch {
    viewsStore = undefined;
  }
  let renderedColumns = "", renderedView = "", renderedSavedViews = "";
  function drawViews() {
    if (!viewsStore) { viewsMenu.hidden = true; return; }
    const saved = viewsStore.list();
    const signature = JSON.stringify(saved.map(v => v.name));
    if (signature === renderedSavedViews) return;
    renderedSavedViews = signature;
    const viewName = node("input", { type: "text", name: "viewName", placeholder: "New view name", "aria-label": "Saved view name", maxlength: "64" });
    const saveViewForm = node("form", { class: "k-inline" }, viewName, node("button", { type: "submit" }, "Save view"));
    saveViewForm.addEventListener("submit", event => {
      event.preventDefault();
      const name = viewName.value.trim();
      if (!name || !viewsStore) return;
      const current = new URL(router!.url()).searchParams;
      viewsStore.save({
        name,
        ...(current.get("databaseWhere") ? { where: current.get("databaseWhere")! } : {}),
        ...(current.get("databaseSort") ? { sort: current.get("databaseSort")! } : {}),
        ...(parseHidden(current.get("databaseHide")).length ? { hidden: parseHidden(current.get("databaseHide")) } : {}),
        ...(parsePinned(current.get("databasePin")).length ? { pinned: parsePinned(current.get("databasePin")) } : {}),
        ...(current.get("databaseLimit") ? { limit: current.get("databaseLimit")! } : {}),
      });
      viewName.value = "";
      renderedSavedViews = "";
      drawViews();
      status.replaceChildren(message(`Saved view "${name}".`));
    });
    const listNodes = saved.length
      ? saved.map(view => node("div", { class: "grid-column-choice" },
          button(view.name, () => {
            search({
              databaseWhere: view.where,
              databaseSort: view.sort,
              databaseHide: view.hidden?.length ? hiddenParam(view.hidden) : undefined,
              databasePin: view.pinned?.length ? pinnedParam(view.pinned) : undefined,
              databaseLimit: view.limit,
              databaseAfter: undefined,
              databaseRow: undefined,
            });
          }),
          button("Delete", () => {
            viewsStore?.remove(view.name);
            renderedSavedViews = "";
            drawViews();
          }, { "aria-label": `Delete view ${view.name}` }),
        ))
      : [node("p", { class: "muted" }, "No saved views yet.")];
    viewsMenu.replaceChildren(
      node("summary", {}, saved.length ? `Views (${saved.length})` : "Views"),
      saveViewForm,
      ...listNodes,
    );
  }
  function drawColumns(hidden: ReadonlySet<string>, pinned: readonly string[]) {
    const pinnedSet = new Set(pinned);
    const keys = [...new Set([...initial.columns.flatMap(column => column.key === undefined ? [] : [column.key]), ...hidden, ...pinned])].sort();
    const signature = JSON.stringify([keys, [...hidden], pinned]);
    if (signature === renderedColumns) return;
    renderedColumns = signature;
    const summaryParts = [
      ...(hidden.size ? [`${hidden.size} hidden`] : []),
      ...(pinned.length ? [`${pinned.length} pinned`] : []),
    ];
    columnsMenu.replaceChildren(
      node("summary", {}, summaryParts.length ? `Columns (${summaryParts.join(", ")})` : "Columns"),
      ...keys.map(key => {
        const box = node("input", { type: "checkbox", ...(hidden.has(key) ? {} : { checked: "" }) });
        box.addEventListener("change", () => { const next = new Set(hidden); if (box.checked) next.delete(key); else next.add(key); search({ databaseHide: hiddenParam([...next]) }); });
        const isPinned = pinnedSet.has(key);
        const pinBtn = button(isPinned ? "Unpin" : "Pin", () => {
          const next = isPinned ? pinned.filter(entry => entry !== key) : [...pinned, key];
          search({ databasePin: pinnedParam(next) });
        }, { "aria-label": `${isPinned ? "Unpin" : "Pin"} ${key}` });
        return node("div", { class: "grid-column-choice" }, node("label", {}, box, node("span", {}, key)), pinBtn);
      }),
      ...(hidden.size ? [button("Show all", () => search({ databaseHide: undefined }))] : []),
      ...(pinned.length ? [button("Unpin all", () => search({ databasePin: undefined }))] : []),
    );
  }
  const save = button("Save changes", () => saveChanges());
  const discard = button("Discard changes", () => { drafts.clear(); inspectorDraft = undefined; inspected = undefined; retainDrafts(); draw(true); status.replaceChildren(message("Drafts discarded.")); });
  const count = node("span");
  host.replaceChildren(...(readonly ? [] : [node("div", { class: "grid-query" }, filterForm, sortForm)]), node("div", { class: "grid-controls" }, count, columnsMenu, ...(!readonly ? [viewsMenu, save, discard] : [])), node("p", { class: "muted" }, readonly ? "Read-only system records." : 'Double-click a cell to edit JSON: "text", 42, true, null, [] or {}. Edits are staged. Filter and sort run in the database over the whole table.'), queryError, gridHost, status, draftStatus, inspector);
  function stage(row: GridRecord) {
    if (!Number.isSafeInteger(row.version) || Number(row.version) < 0) throw new Error("A record has no safe version. Refresh before editing.");
    if (!drafts.has(row.id) && drafts.size >= 250) throw new Error("Save or discard the current 250 drafts before staging more records.");
    drafts.set(row.id, row);
  }
  function records() { return initial.records.map(row => drafts.get(row.id) ?? originals.get(row.id)!); }
  let inspected: GridRecord | undefined;
  let inspectedJson = "";
  let inspectedSchemaVersion: number | undefined;
  let fieldEditor: ReturnType<typeof schemaRecordFields> | undefined;
  function inspect() {
    const selected = new URL(router!.url()).searchParams.get("databaseRow");
    const row = records().find(row => row.id === selected);
    const active = schemaVersions(String(props.schemasJson ?? "[]")).find(schema => schema.active);
    const existing = inspector.querySelector<HTMLTextAreaElement>('[aria-label="Selected record JSON"]');
    if (existing) existing.disabled = busy;
    fieldEditor?.setDisabled(busy);
    if (row && inspected?.id === row.id && inspectedSchemaVersion === active?.version && existing) {
      const fresh = JSON.stringify(row.data, null, 2);
      if (existing.value === inspectedJson && inspectorDraft?.id !== row.id) { existing.value = fresh; inspectedJson = fresh; inspected = row; fieldEditor?.sync(); }
      return;
    }
    inspector.replaceChildren(); inspected = row; inspectedSchemaVersion = active?.version; fieldEditor = undefined;
    if (!row) return;
    inspectedJson = JSON.stringify(row.data, null, 2);
    const text = node("textarea", { rows: "9", "aria-label": "Selected record JSON", maxlength: "1048576", ...(readonly ? { readonly: "" } : {}) }, inspectorDraft?.id === row.id ? inspectorDraft.text : inspectedJson);
    text.addEventListener("input", () => {
      const version = inspectorDraft?.id === row.id ? inspectorDraft.version : inspected?.version;
      if (readonly || busy || !Number.isSafeInteger(version)) return;
      inspectorDraft = { id: row.id, version: version!, text: text.value };
      discard.disabled = busy;
      retainDrafts();
    });
    if (active?.fields.length) { fieldEditor = schemaRecordFields(active.fields, text, readonly); inspector.append(fieldEditor.element); }
    text.disabled = busy; fieldEditor?.setDisabled(busy);
    inspector.append(node("h3", {}, `Record ${row.id}`), node("p", { class: "muted" }, `Version ${row.version ?? "unavailable"}`), text);
    if (!readonly) inspector.append(button("Stage record JSON", () => {
      if (busy) return;
      try { const value = parseEdit(text.value); if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Record data must be a JSON object."); stage({ ...inspected!, ...(inspectorDraft?.id === row.id ? { version: inspectorDraft.version } : {}), data: value as Record<string, unknown> }); inspectorDraft = undefined; retainDrafts(); draw(true); status.replaceChildren(message("Record staged. Save changes to persist it.")); }
      catch (error) { status.replaceChildren(message(String(error), true)); }
    }));
  }
  function edit(id: string, key: string, text: string) {
    if (readonly || busy) return;
    try { const row = records().find(row => row.id === id)!; stage(changedRecord(row, key, parseEdit(text))); retainDrafts(); status.replaceChildren(message("Cell staged. Save changes to persist it.")); }
    catch (error) { status.replaceChildren(message(String(error), true)); }
    // Re-render outside vendor callbacks, including after invalid edits.
    queueMicrotask(() => { if (!disposed) draw(true); });
  }
  const drawEffect = Effect.fn("new-ui.grid.draw")(function*(force = false) {
    if (disposed) return;
    const params = new URL(router!.url()).searchParams;
    const urlWhere = parseFilter(params.get("databaseWhere")), urlOrder = parseSort(params.get("databaseSort"));
    filterPath.value = urlWhere?.path ?? ""; filterOp.value = urlWhere?.op ?? "eq"; filterText.value = urlWhere ? (typeof urlWhere.value === "string" ? urlWhere.value : JSON.stringify(urlWhere.value)) : "";
    sortPath.value = urlOrder?.path ?? ""; sortDirection.value = urlOrder?.direction ?? "asc";
    save.disabled = busy || drafts.size === 0; discard.disabled = busy || drafts.size === 0 && !inspectorDraft;
    queryError.replaceChildren(...(typeof props.queryError === "string" ? [message(props.queryError, true)] : []));
    count.textContent = `${initial.records.length} loaded · ${drafts.size} changed`;
    inspect();
    const hidden = new Set(parseHidden(params.get("databaseHide")));
    const pinned = parsePinned(params.get("databasePin"));
    drawColumns(hidden, pinned);
    drawViews();
    const view = JSON.stringify([[...hidden], pinned, urlOrder]);
    const viewChanged = view !== renderedView; renderedView = view;
    if (!force && !viewChanged && adapter) return;
    const version = ++revision;
    const reusable = adapter !== undefined;
    if (!reusable) gridHost.replaceChildren(message("Loading grid…"));
    const data = gridData(records());
    const ordered = orderVisibleColumns(data.columns, hidden, pinned);
    data.columns = ordered.columns;
    return yield* Effect.gen(function* () {
      const options: GridAdapterOptions = {
        data,
        freezeColumns: ordered.freezeColumns,
        pinned: new Set(pinned),
        readonly: readonly || busy,
        selectedId: params.get("databaseRow") ?? undefined,
        ...(urlOrder ? { sort: urlOrder } : {}),
        onSort: (key: string) => search({ databaseSort: urlOrder?.path === key ? (urlOrder.direction === "asc" ? `${key}:desc` : undefined) : `${key}:asc`, databaseAfter: undefined, databaseRow: undefined }),
        onSelect: (id: string) => search({ databaseRow: id }),
        onEdit: edit,
      };
      if (reusable && adapter) { yield* Effect.tryPromise({ try: () => Promise.resolve(adapter!.update(options)), catch: cause => cause }); return; }
      const module = yield* Effect.tryPromise<{ mount(host: HTMLElement, options: GridAdapterOptions, signal?: AbortSignal): GridAdapter | Promise<GridAdapter> }, unknown>({ try: () => import("./glide.ts"), catch: cause => cause });
      if (disposed || version !== revision) return;
      gridHost.replaceChildren();
      const result = yield* Effect.tryPromise({ try: signal => Promise.resolve(module.mount(gridHost, options, signal)), catch: cause => cause });
      if (disposed || version !== revision) result.dispose(); else adapter = result;
    }).pipe(Effect.catchCause(cause => Effect.sync(() => { if (!disposed && version === revision) { gridHost.replaceChildren(message(String(Cause.squash(cause)), true), button("Retry grid", () => { void draw(true); })); } })));
  });
  const draw = (force = false, signal?: AbortSignal) => Effect.runPromise(drawEffect(force), { signal: signal ? AbortSignal.any([signal, lifetime.signal]) : lifetime.signal }).catch(cause => { if (!lifetime.signal.aborted && !signal?.aborted) status.replaceChildren(message(String(cause), true)); });
  function saveChanges() {
    if (readonly || busy || !drafts.size) return;
    busy = true; void draw(true);
    saveFiber = Effect.runFork(Effect.gen(function* () {
      let saved = 0;
      for (const row of [...drafts.values()]) {
        if (!Number.isSafeInteger(row.version)) throw new Error("A record has no safe version. Refresh before editing.");
        const result = yield* request(`${props.apiBase}/database/documents/${encodeURIComponent(String(props.collection))}/${encodeURIComponent(row.id)}`, "PATCH", { tenantId: props.tenant, data: row.data, mode: "replace", expectedVersion: row.version });
        const updated = object(object(result).document ?? result);
        if (typeof updated.version !== "number" || !Number.isSafeInteger(updated.version) || updated.version < 0) throw new Error("Save returned no record version. Refresh before further edits.");
        originals.set(row.id, { ...row, version: updated.version }); drafts.delete(row.id);
        if (inspectorDraft?.id === row.id) {
          if (inspectorDraft.text === JSON.stringify(row.data, null, 2)) inspectorDraft = undefined;
          else inspectorDraft = { ...inspectorDraft, version: updated.version };
        }
        retainDrafts(); saved++;
      }
      if (!disposed) status.replaceChildren(message(`${saved} record${saved === 1 ? "" : "s"} saved.`));
    }).pipe(Effect.catchCause(cause => Effect.sync(() => { const error = Cause.squash(cause); if (!disposed) status.replaceChildren(message(`Save stopped; remaining drafts are retained. ${error instanceof Error ? error.message : String(error)}`, true)); })), Effect.ensuring(Effect.sync(() => { busy = false; if (!disposed) void draw(true); }))));
  }
  const unsubscribe = router.subscribeUrl(() => { void draw(); });
  void draw();
  return {
    update(next: Record<string, unknown>, operation?: { readonly signal: AbortSignal }) {
      const loaded = gridData(typeof next.recordsJson === "string" ? JSON.parse(next.recordsJson) : next.records as unknown as unknown[]);
      const changed = JSON.stringify(initial.records) !== JSON.stringify(loaded.records);
      const loadedIds = new Set(loaded.records.map(row => row.id));
      for (const id of originals.keys()) if (!loadedIds.has(id) && !drafts.has(id) && inspectorDraft?.id !== id) originals.delete(id);
      for (const row of loaded.records) if (!drafts.has(row.id)) originals.set(row.id, row);
      initial = loaded; props = next;
      if (changed && drafts.size) status.replaceChildren(message("Server records refreshed; local drafts keep their original versions for conflict checking."));
      return draw(changed, operation?.signal);
    },
    dispose() { disposed = true; lifetime.abort(); revision++; unsubscribe(); adapter?.dispose(); if (saveFiber) Effect.runFork(Fiber.interrupt(saveFiber)); },
  };
}
export function mount(host: HTMLElement, props: Record<string, unknown>) {
  const client = mountPersistent(host, props);
  return () => client.dispose();
}
