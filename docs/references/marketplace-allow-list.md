# Marketplace Allow-List

`@zelavis/marketplace` owns what may be installed. The marketplace hosts no code:
services live on npm, and the allow-list (`services/zelavis-marketplace/src/allowlist`,
documented in `website/pages/architecture/marketplace-allowlist/index.md`) names which
packages an installation may install, at which exact versions, with which digest.
Rules that hold for every change:

- The list is plain JSON served over https from `https://zelavis.com/allowlist.json`;
  that origin is the trust anchor, the same as for the installer. There are no
  keys or envelopes. Never add a path that changes what may be installed from an
  unverified or non-https source, or from a redirect nobody named.
- A client never moves backwards: sequence is strictly increasing, an older list is
  a replay and is ignored, and the cache is parsed again on every read. Keep expiry,
  https-only, no-redirect and size bounds.
- The install gate authorizes an exact listed version before any fetch and
  verifies the listed digest after; a tag or range is never a listed version.
  Each listed version names `platform`, the oldest Zelavis it runs on (from that
  version's published `peerDependencies.zelavis`, which must be `>=<exact>`). An
  installation is offered the newest version its own Zelavis runs, and the gate
  refuses one that needs a newer Platform (`platform_too_old`). Never pick a listed
  version anywhere else than `selectListedVersion`.
  Registry `official` is reserved for what the host bundled, so listed services
  are `community` in the registry and their maintainer is separate metadata.
- The development shortcut (`ZELAVIS_OFFICIAL_SERVICES_DIR`) only ever names
  packages in the operator's own checkout and must never become a way to install
  from anywhere else.
- Releases run `pnpm allowlist update` (rebuild the list from `zelavis-services/*`
  with npm's digests, or the local pack's for a version npm does not have yet, bump
  `sequence`) and `pnpm allowlist publish` (a plain copy with a fresh expiry at
  `website/public/allowlist.json`, served by the next website deploy). The publisher
  checks every service tarball against the listed digest before it publishes anything,
  and publishes a changed service only with the Platform that ships its listing; deploy
  the website list after that publish. `pnpm allowlist check` refuses stale defaults during release
  validation. A runtime composes its catalogue from the shipped snapshot; a
  background website refresh applies on the next start, not to that initial catalogue.
- Operators see and refresh the list through `runtime/marketplace/allowlist`, the
  SDK and `zelavis marketplace`; keep the three in step.
- An installed service the list offers at a newer version is an update
  (`update: { version }` in `runtime/services`; `POST runtime/services/:name/update`,
  `client.marketplace.update`, `zelavis marketplace update`). The version comes from
  the list, never the request, and installs through the same gate. The store is the
  authority for every package the composition took from it, so the live registry
  serves the new version without a restart, and a registry change tells the Project
  manager its recipe reading is stale.
- A recipe (`kind: "app"`) is never run from its installed copy: each Project freezes
  its own. So creating a Project from a recipe or upgrading one first brings the recipe
  to the newest listed version (`acquireRecipe`, acquired through the same gate when it
  is only listed or installed older), and the Marketplace shows **Update** only for
  plugins and frontends, which do run from their installed copy. Never move that
  acquisition into a client: the SDK, CLI and HTTP get it from the Project operations.
