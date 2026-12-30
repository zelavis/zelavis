# Zelavis Auth

Zelavis Auth (`zelavis/auth`, `packages/zelavis/src/auth`) is a Platform
Subsystem composed once per runtime (`subsystems.auth`), structured into
focused modules with transactional guarantees.

- **One Auth partition per runtime.** Every module (`core`, `username`,
  `password`, `email`, `oauth`, `google`, `apple`, `github`, `discord`, `passkey`, `totp`,
  and the Zelavis modules `accounts`, `registration`, `bootstrap`, `admin`,
  `serviceAccounts`, `security`, `invitations`, `roles`) keeps its tables, named
  `<module>_<table>`, in the Tenant `service:zelavis-auth`: the Project
  database for an App, and the Platform identity database
  (`<data>/identity-database/`, never handed to services or routes, backed up
  as component `identity`) for the Platform. Never put a module's tables in a
  Tenant of their own: atomic sign-up across modules depends on one partition.
- **Guarantees come from transactions, not claims.** Each upstream mutation is
  one `documents.transaction` (read-decide-write with the read set re-checked
  under the partition's writer). Uniqueness of usernames, verified emails and
  provider accounts, single redemption of a refresh token, code or ticket, and
  "one invitation creates one account" hold because the check and the write are
  in the same transaction. Password hashing and network calls run outside it.
- **Sessions.** A session row per sign-in; refresh tokens rotate, and
  presenting a spent or dropped one revokes its session. Access tokens are ES256
  JWTs signed by a per-runtime key (sealed at rest, public keys at
  `GET /auth/jwks`), and every request reads the session row, so a deleted
  session stops authenticating at once. Zelavis pages hold tokens in HttpOnly
  cookies; other clients hold the bundle and refresh through
  `POST /auth/session/refresh`.
- **Isolation.** Platform users and App users never share a store, signing key,
  issuer or cookie. A Platform principal reaches an App only through the
  Gateway's signed authority.
- **Limits** (state them, never paper over them): no SAML SSO and no SCIM; one
  Auth writer per App (the partition is not split across shards); no live
  revocation push (clients learn on their next request or refresh); passkeys
  use one relying-party id per runtime; anonymous sign-in is not ported.
- **Provenance and Effect discipline.** `packages/zelavis/src/auth/upstream.json`
  records every derived Apache-2.0 file with its provenance header;
  `pnpm auth:upstream` checks upstream changes against the pinned reference
  source in `scripts/reference-sources.json`. All Auth runtime code uses
  Effect (`Effect.fn` generators over `tx.db`, bounded sweeps, typed
  failures) rather than `async`/`await` (`check:effect-usage` has an empty
  baseline).
- **License.** Derived files keep Apache-2.0: each carries its provenance header,
  `packages/zelavis/NOTICE` carries the attribution and points to `upstream.json`, and `LICENSE-APACHE` and
  `NOTICE` ship in the npm package (`license`: `MIT AND Apache-2.0`). Never
  relicense a derived file or drop its header.
