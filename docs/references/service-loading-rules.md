# Service Loading Rules

- A service is a folder with a `package.json` manifest and an ES module entry,
  loaded by `import()`. npm and registries are only a transport; the
  allow-list decides trust. The server never runs `npm install`.
- Default services ship inside the `zelavis` package (`services/`), at the
  Platform's version. They are not copied into generated projects and cannot be
  shadowed from a services folder (official identities are refused).
- `zelavis` and `effect` are host-provided: imports of them from managed service
  roots resolve to the Platform's copy (`_service-resolution.ts`, Node
  `registerHooks`; a documented no-op on Bun). Every other dependency must be
  bundled into the service; acquisition refuses a package whose manifest lists
  `dependencies` the Platform will not install.
- Acquired packages live in content-addressed folders, so an update is a new
  module with no restart; unreferenced folders are pruned at start.
- A served engine composes its runtime once. Under the persistent host, a
  plugin or frontend install, update or uninstall is activated by `engineReload`:
  the engine asks its host (`reload`, engine-token authority) for a fresh engine
  of the same release through the shared handover, scheduled rather than awaited
  because the asking request is drained first; requests wait, none are refused,
  and the new process holds no previous code. A recipe (`kind: "app"`) triggers
  no reload: recipes are read live from the registry (`resolveLiveServiceRegistry`)
  when Projects are listed, created or upgraded. Without a host, activation keeps
  `restartRecommended` for updates and uninstalls.
- Platform and native App engine handover is implemented; its contract and
  qualification limits are in `website/pages/architecture/updates/index.md`. Exact installed native App engine
  version selection is available through dashboard, SDK, HTTP and CLI. Loadable service activation reuses
  that handover as a same-release reload (above).

A service may request Platform permissions in `zelavis.principal.permissions`; every install path refuses until the installing operator approves exactly that list, within their own authority. The Platform then creates the service's own service account, keeps its token sealed, and the service calls Platform operations in-process through `core.fetch` as that account; disabling the service revokes it. A service cannot be disabled while an installed service extends it.

Service setup receives per-service `core.secrets` beside `core.store` on both
runtime roles. Credentials are sealed under that runtime's master secret and
bound to the service and credential name; list names only and never return or
log values. Service workers use `context.addRuntimePlugin` and the existing
runtime start/cleanup lifecycle. Start after setup/mounting and stop before
databases close, including failed startup; never leave setup-owned timers running.
Native Apps admit provider callbacks on verified hostnames and previews only at
`POST <api-base>/plugins/<namespace>/webhooks/<provider>`, separately from the
exact public Auth allow-list. Preserve signed bytes/headers, cap bodies at
256 KiB, strip Platform authority and require signature verification in the
owning service; ordinary service administration stays behind the Gateway.
