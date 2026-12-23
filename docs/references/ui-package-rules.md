# UI Package Rules

**The dashboard is the Fuzor dashboard**, `packages/zelavis/services/zelavis-ui` (`@zelavis/ui`), decided by
the owner 2026-10-15 and cut over the same day. **All new dashboard UI is built there, natively**: a new
page, control or flow is never another React route. Fuzor owns its routing and compiled server views.
Effect v4 remains mandatory for new asynchronous compiler/client/server/dashboard orchestration.

- **The dashboard shell is document HTML.** `document.html` owns its header, sidebar, workspace and footer. Startup adopts those nodes; it never replaces the frame with a connection/loading/error screen. Only navigation and workspace content wait for runtime data. Keep desktop/mobile frame geometry and first-paint appearance stable, including native browser refresh; hold scripts and startup requests in browser qualification to prove it.
- **The dashboard is entirely native.** Every route is a Fuzor page: a screen in `app/screens.ts` or a module it
  calls (`app/dashboard-routes.ts` lists them, and the route parity test visits each at desktop and mobile
  sizes). Pages are built from the small DOM builders in `app/dom.ts` and `app/page-kit.ts`; a page with live
  state (the terminal, the media gallery, the schema builder, the Assistant conversation, the rich text and code
  editors) is an `fz-island` whose module owns its state and cleans up with the page. **React is used only
  where a library needs it**: the Glide Data Grid. Everything else, including Lexical (without its React
  bindings) and CodeMirror, is plain DOM.
- **Fuzor comes from the owner's checkout when one exists** (`FUZOR_DIR`, default `../fuzor` beside this
  repository) and otherwise from the pinned npm release, so the owner always builds against the Fuzor on
  disk while CI and other contributors use the exact published one. Every build rebuilds a stale checkout
  (`scripts/fuzor-source.mjs`) and records which Fuzor it used in `.fuzor/fuzor-build.json`. Fuzor is
  published to npm by the owner on its own cadence; the `fuzor` pin here moves only to a published
  version, and a feature Zelavis needs from Fuzor is added to Fuzor first (the owner allows patching it).
- **The build is mount-independent.** It is compiled against the placeholder root `/__zelavis__`
  (`app/mount.ts`) and the frontend adapter (`src/mount-rewrite.ts`) replaces it with the Platform's
  `rootPath` as it serves (assets, the server entry's requests and responses). Dashboard code takes the
  mount from `app/mount.ts` and never writes `/zelavis` or `/api/v1` literally. The dashboard calls
  `v1` of the Platform it is mounted on.
- **Caller authority comes from authenticated `runtime/access`.** Public
  `runtime/config` supplies runtime configuration. Browser and server-view
  navigation use the same caller's grants and clear cached navigation when the
  caller changes.
- **Nothing is installed beside the shipped dashboard.** The server entry is bundled so it imports only
  `effect` (which the Platform provides) and Node; the build refuses output that imports anything else.
  The dashboard's server code calls the Platform in-process through the frontend context's `fetch`, never
  over a guessed address.
- Draft recovery is bounded tab-local storage partitioned by opaque session, Project, Tenant and table;
  retain original record versions, surface storage failures, clear saved/discarded entries and
  sign-out journals, and never journal authentication/provider credentials. See
  `.agents/skills/zelavis-dashboard-ui/SKILL.md` for the workflow. Service pages keep extension frames
  opaque and broker requests only within the owner's namespace through the exact Project proxy, with
  bounded requests and scoped cleanup. A new iframe document cannot inherit the old grant. Schema/typed
  record editors use public codecs and existing database operations; schema journals stay separate from
  record journals and retain source versions. Wildcard routes must leave asset and script/style
  requests to asset serving.
- **Qualification** is `pnpm run ci:ui` (also part of `release:check`): the Fuzor package's browser
  suites start throwaway Platforms and check the first-owner and login gates, the embedded production
  bundle at its mount, every route at desktop and mobile sizes, the update banner, representative actions
  (create, upload, edit, save, run) and the Glide data grid. Keep it green; a new page adds its pattern to
  `app/dashboard-routes.ts`. `PARITY_SHOTS=<dir>` makes the parity run save a screenshot of the main pages.
  A browser step that changes data waits for the page's own sign that the server answered (its message or
  new state) before it reads anything back; an element leaving the page is no such sign, because it can leave
  before the request has even reached the server.

Dashboard rules (they hold for every page of `@zelavis/ui`):

- The sidebar uses a slide-based navigation model; treat each slide as a distinct panel. Its menus are
  built natively from what the Platform reports (`app/navigation-menu.ts`: registered service menus,
  capabilities, content types, tables, workloads) and filtered by what the signed-in principal may use.
- Below the desktop breakpoint (`lg`) the sidebar is the whole app shell. Compose pages from small modules
  that work at every size; do not build separate desktop-only and mobile-only versions of a feature.
- Do not add title blocks that repeat the breadcrumb, sidebar slide title, or active navigation item.
  Content should start with the actual workspace, table, form, chart, or contextual controls unless the page
  needs a title for a genuinely distinct object or focused editor.
- Content Studio routes must create collections with `surface: "content-studio"` as a top-level field.
- Database routes that create raw tables must use `surface: "database"`.
- Content Studio sidebar sections show only `surface: "content-studio"` collections and label them as
  Collections. Core Database sidebar sections show all registered collections, label raw collection
  entries as Tables, and keep system tables in a distinct System Tables area.

**Data loading**: a page is a screen function that reads what it needs from the Platform's endpoints with
Effect when it is drawn (never ad hoc in an event handler's callbacks), and an action runs through
`context.run`, which reports failures and refreshes the page. A page with live state is an `fz-island`.

**URL state & reconstructability**:
- Locally rendered URL-backed views use Fuzor’s declarative view ownership (`data-fz-view-query`, `data-fz-view-value`, `data-fz-view-values`). The dashboard recognizes them through `router.isViewNavigation`; never add per-page query exceptions or loading/rebuild cycles for those view changes. Data-bearing query changes still run their loader.
- Everything that can survive a reload must be in the URL (`context.setSearch`). Filters, tabs, the selected
  record, the open panel and the form values a link may carry belong in the query string.
- Every navigation step and sidebar slide depth must be reflected in the URL (`pathname` + `?sidebar=...`).
  Sharing or reloading a URL must reconstruct the exact same sidebar slide depth and active content area.

**Menu items and content area rules**:
- **Rule 1 (Always Change Content)**: Clicking any menu item or slide **MUST** update the URL and change the content area to its own dedicated page or panel. Even parent items with nested child items must land on an Overview page/route of that section when opened.
- **Rule 2 (No Empty/Missing Content)**: If a specific domain feature is not yet built or is planned, a structured placeholder page/panel **MUST** still be rendered. A menu item must never be without content or act as a dead click.
- **Rule 3 (Back Button Synchronization)**: Clicking the Back button on any sidebar slide must navigate both the sidebar slide and the content area back to the corresponding parent route and update the URL.
- **Rule 4 (URL State Reconstructability)**: Every navigation step and sidebar slide depth must be reflected in the URL (`pathname` + `?sidebar=...`). Sharing or reloading a URL must reconstruct the exact same sidebar slide depth and active content area.

When working on UI behavior:

- Treat the dashboard as one client of Zelavis endpoints. Do not put platform-only behavior in route components, local React state, or dashboard-only actions.
- Prefer `pnpm dev` for end-to-end runtime and dashboard iteration.
- Use `pnpm --filter @zelavis/ui typecheck`, `build` and `test` to validate UI-only changes, and `pnpm run ci:ui` for the browser suites.
- Preserve the existing design language unless the task explicitly asks for redesign.
