# Open Protocols And Embeddable Core

The official JS/TS SDK ships as `zelavis/sdk`, `zelavis/sdk/browser`, and
`zelavis/sdk/node`, implemented in `packages/zelavis/src/sdk`. Experimental
Python/Java/C#/Rust generator recipes live under `scripts/sdk-codegen`; these are
not shipped SDKs. Keep generated clients and exported specs local and ignored.
A cross-language SDK does not require a separate repository; choose that only
when independent ownership or release cadence warrants it.

Zelavis should be useful as a full product, as an embeddable library, and as a
set of small composable tools. Prefer open protocols and narrow entry points
over closed product-only integration paths.

Design extension surfaces so they can be used by:

- the dashboard
- the CLI
- browser and native-fetch SDK bundles
- background agents
- MCP servers and clients
- local scripts and software-factory workflows
- cloud-hosted connectors and provider plugins

The package boundary should follow a Unix-like composition rule: small focused
programs and services do one thing well, expose stable contracts, and compose by
calling each other through explicit APIs. The full Platform OS can assemble
those pieces, but the pieces must remain useful without the full dashboard or
host runtime.

`zelavis` should therefore keep a clear embeddable core:

- core contracts, schemas, service definitions, and typed clients stay
  runtime-neutral
- `zelavis/sdk/*` surfaces are SDK/client bundles of Zelavis itself, excluding
  UI and host runtime code
- `zelavis/runtimes/*` surfaces are host utilities for long-running Platform OS
  processes
- adapters provide host, storage, or external-system bindings behind explicit
  subpaths
- plugins add optional capabilities without becoming the platform foundation

Do not make the product shell the only integration point. If a capability is
valuable, it should be reachable through a stable endpoint, embeddable API, or
protocol-facing surface so users can build their own CLI, local agent,
background worker, browser app, native-fetch client, or higher-level factory on
top of Zelavis.
