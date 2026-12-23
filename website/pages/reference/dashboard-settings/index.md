---
layout: docs
title: "Dashboard Settings"
---

# Dashboard Settings

Zelavis exposes runtime-editable dashboard settings through:

```txt
GET /zelavis/api/v1/runtime/settings
PATCH /zelavis/api/v1/runtime/settings
```

When `rootPath`, API prefix, or API version are customized, the mounted path changes with them.

## Finding settings in the sidebar

Each Zelavis runtime serves its own versioned sidebar menu from `GET /zelavis/api/v1/runtime/menu`. Platform-wide email and appearance live directly under **Settings** on the Platform slide. Entering a native Zelavis App slides into that Project’s own Zelavis workspace menu (with the same unified section order when running the same version, or its own version’s menu when pinned to a different release), where **Server** holds Domains, Database, Storage, and Workloads and **Settings** holds Project settings.

## Current response shape

`GET` returns:

```ts
interface ZelavisDashboardSettings {
  rootPath: string;
  pendingRootPath?: string;
  apiBasePath: string;
  theme: "light" | "dark" | "auto";
  pageBuilderEnabled: boolean;
  preferences: {
    content?: {
      pinnedTypes?: string[];
      labels?: Record<string, string>;
    };
    media?: {
      orderedPaths?: string[];
    };
  };
  persistence: "runtime" | "read-only";
  editable: {
    rootPath: boolean;
    theme: boolean;
    pageBuilder: boolean;
  };
  restartRequired: boolean;
}
```

## Current update shape

`PATCH` accepts any subset of:

```ts
interface ZelavisDashboardSettingsUpdate {
  rootPath?: string;
  theme?: "light" | "dark" | "auto";
  pageBuilderEnabled?: boolean;
  preferences?: {
    content?: {
      pinnedTypes?: string[];
      labels?: Record<string, string>;
    };
    media?: {
      orderedPaths?: string[];
    };
  };
}
```

The endpoint returns the full normalized settings object after the update is written.

## Notes

- `rootPath` updates are stored as pending settings and set `restartRequired: true` until the runtime restarts with the new mounted path.
- `pendingRootPath` only appears when the stored root path differs from the active mounted root path.
- `pageBuilderEnabled` is stored but has no effect yet: there is no page builder or website service to switch on.
- `preferences.content.pinnedTypes` keeps editor-facing content types pinned and ordered at the top of the dashboard Content screen.
- `preferences.content.labels` stores editor-facing labels while the lower-level database collection slug stays unchanged.
- `preferences.media.orderedPaths` persists project Media ordering through the runtime-backed dashboard settings store.
- Persistence depends on the configured settings store. In-memory fallback behavior is runtime-local.

## Related docs

- [First Runtime](/getting-started/first-runtime/)
- [zelavis package](/packages/zelavis/)
- [Node adapter](/adapters/node/)
