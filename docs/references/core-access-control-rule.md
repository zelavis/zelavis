# Core Access-Control Rule

Zelavis uses one core principal, permission, and scoped-grant model across the
owner console, project dashboards, future customer/reseller/operator views,
service accounts, CLI calls, scripts, plugins, and AI agents.

Unscoped and system grants authorize runtime-wide routes. Project and service
grants require the same explicit route identity and never satisfy an unscoped
requirement; top-level principal permissions express authority spanning scopes.
An isolated Project Gateway child translates signed audience-bound permissions
into local authority. Do not relax root scope matching for child administration,
or infer Platform host-code installation authority from a Project grant.

The base authorization contract belongs in `zelavis/core`, because every
runtime service route needs to declare and enforce access requirements
independently of the authentication method that produced the caller.

`zelavis/auth` (Zelavis Auth) owns authentication: accounts, credentials,
sessions, sign-in methods, roles, permissions and grants. It ships the
credential ceremonies whose dangerous parts are generic and identical for every
provider (password verification, email challenges, the state, nonce and PKCE
custody of an OAuth redirect, WebAuthn and TOTP) so they are written and audited
once. It resolves sessions and tokens into principals; the server contract
enforces route access. See `## Zelavis Auth`.

What is vendor-specific stays a plugin. A bearer authenticator plugin declares
`zelavis/auth:authenticator`; a plugin naming OpenID Connect issuers declares
`zelavis/auth:oauth` (`defineOAuthProviders`) and supplies only issuer metadata,
while the operator supplies the client credentials. Google, Apple, GitHub and
any OpenID Connect issuer need no plugin: pasting an issuer URL is enough,
because the issuer publishes its own endpoints. There are no custom
credential-exchange plugins.

Future official modules such as Hosting Provider must not create a separate
customer permission system. Customers, resellers, operators, and owners are
Zelavis principals with system, project, or service-scoped grants. The same
`/zelavis` shell should render different menus, project lists, and actions from
those grants, while endpoints remain the authority layer.
