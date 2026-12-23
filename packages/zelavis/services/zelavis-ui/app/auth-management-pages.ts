import { Effect, Schema } from "effect";
import { accountAccessEditor, canEditAccountAccess } from "./account-access-editor.ts";
import { API_KEY_PRESETS } from "./api-key-presets.ts";
import { array, decode, label, object, request, type ApiError, type Config } from "./api.ts";
import { accountPageControls, accountSessionsCard, canManageAccounts, createAccountCard, readAuthAccounts } from "./auth-accounts.ts";
import { button, field, link, message, node } from "./dom.ts";
import { dropdown } from "./dropdown.ts";
import { emailSettingsCards } from "./email-settings.ts";
import { invitationsPanel } from "./invitations-page.ts";
import { canAccess, projectDomainAccess } from "./navigation-menu.ts";
import { badge, card, columns, dataRow, flashNotice, page, resourceNotice, rowsCard, setFlash, statCard } from "./page-kit.ts";
import { notRunning, projectContext } from "./project-context.ts";
import { activeProjectDomainUrl, readProjectDomains } from "./project-domains-page.ts";
import { siteUrl } from "./projects-pages.ts";
import type { ScreenContext } from "./screens.ts";

/**
 * Unified native Auth management screens shared by both the Platform (`/auth`, `/server/access/users`)
 * and every native Zelavis App (`/projects/:projectId/auth`, `/projects/:projectId/users`).
 */

const RegistrationSettings = Schema.Struct({
  enabled: Schema.Boolean,
  revision: Schema.Natural,
});

const Methods = Schema.Struct({
  enabled: Schema.Array(Schema.String),
  revision: Schema.Natural,
});

const Passkeys = Schema.Struct({
  rpId: Schema.String,
  rpName: Schema.String,
  origins: Schema.Array(Schema.String),
});

const Mfa = Schema.Struct({
  requiredFor: Schema.Literals(["none", "privileged", "all"]),
  revision: Schema.Natural,
});

const AUTH_OWNER = "zelavis/auth";

const usable = (scoped: Config, name: string) => {
  const entry = object(object(scoped.capabilities)[name]);
  return entry.available === true;
};

function registrationUnavailable(error: ApiError, projectId?: string) {
  return message(
    error.status === 404 && projectId
      ? "Registration settings are unavailable. Check that the Project exists and its App engine supports registration settings."
      : error.message,
    true,
  );
}

/** Public registration toggle with optimistic revision conflict handling for Platform or Project. */
export const registrationSettingsCard = Effect.fn("ui.registrationSettingsCard")(function*(context: ScreenContext, projectId?: string) {
  const path = projectId
    ? `${context.config.api.basePath}/runtime/projects/${encodeURIComponent(projectId)}/auth/registration/settings`
    : `${context.config.api.basePath}/auth/registration/settings`;
  const read = request(path).pipe(Effect.flatMap(value => decode(RegistrationSettings, value)));
  const initial = yield* Effect.result(read);
  if (initial._tag === "Failure") return card("Public registration", registrationUnavailable(initial.failure, projectId));

  let settings = initial.success;
  const enabled = node("input", { type: "checkbox" });
  const save = node("button", { type: "submit", class: "primary", disabled: "" }, "Save");
  const status = node("div", { role: "status", class: "muted" });
  const show = (current: typeof settings, notice: string) => {
    settings = current;
    enabled.checked = current.enabled;
    enabled.disabled = false;
    save.disabled = true;
    status.textContent = notice;
  };
  show(settings, settings.enabled ? "Registration is open." : "Registration is closed.");
  const changed = () => {
    save.disabled = enabled.checked === settings.enabled;
  };
  enabled.addEventListener("change", changed);
  const form = node("form", { class: "form" },
    node("label", { class: "checkbox-field" }, enabled, "Allow public registration"), save, status);
  form.addEventListener("submit", event => {
    event.preventDefault();
    if (save.disabled) return;
    enabled.disabled = true;
    save.disabled = true;
    const input = {
      enabled: enabled.checked,
      expectedRevision: settings.revision,
    };
    const update = Effect.gen(function* () {
      const result = yield* Effect.result(request(path, "PUT", input).pipe(
        Effect.flatMap(value => decode(RegistrationSettings, value))));
      if (result._tag === "Success") {
        const notice = result.success.enabled ? "Registration opened." : "Registration closed.";
        return { settings: result.success, notice };
      }
      const current = yield* Effect.result(read);
      if (current._tag === "Failure") return { error: current.failure };
      return {
        settings: current.success,
        notice: result.failure.code === "registration_settings_conflict"
          ? "Registration settings changed. Review the current setting and try again."
          : result.failure.message,
      };
    });
    context.run(update, result => {
      if (result.error) form.replaceChildren(registrationUnavailable(result.error, projectId));
      else show(result.settings, result.notice);
    });
  });
  return card("Public registration", form);
});

const authSettingsCards = Effect.fn("ui.authSettingsCards")(function*(
  context: ScreenContext,
  authSettingsApi: string,
  knownMethods: readonly string[],
) {
  const [methods, passkeys, policy] = yield* Effect.all([
    request(`${authSettingsApi}/methods/settings`).pipe(Effect.flatMap(value => decode(Methods, value))),
    request(`${authSettingsApi}/passkeys/settings`).pipe(Effect.flatMap(value => decode(Passkeys, value))),
    request(`${authSettingsApi}/mfa/policy`).pipe(Effect.flatMap(value => decode(Mfa, value))),
  ], { concurrency: 3 });

  const save = (path: string, body: object, notice: string, method = "PUT") => context.run(
    request(`${authSettingsApi}/${path}`, method, body),
    () => { setFlash(notice); context.refresh(); },
  );

  const form = (submit: string, fields: HTMLElement[], changed: (data: FormData) => void) => {
    const root = node("form", { class: "form", method: "post" }, ...fields, node("button", { type: "submit", class: "primary" }, submit));
    root.addEventListener("submit", event => { event.preventDefault(); changed(new FormData(root)); });
    return root;
  };

  const text = (name: keyof typeof passkeys, fieldLabel: string, value: string) =>
    node("label", {}, fieldLabel, node("input", { name, value, required: "" }));

  const names = [...new Set(["usernamePassword", "emailPassword", "usernamePasskey", ...knownMethods, ...methods.enabled])];
  const methodForm = form("Save methods", names.map(name => node("label", { class: "checkbox-field" },
    node("input", { name: "method", type: "checkbox", value: name, ...(methods.enabled.includes(name) ? { checked: "" } : {}) }),
    name.replace(/^oauth:/u, "OAuth: "))),
  data => save("methods/settings", { enabled: data.getAll("method"), expectedRevision: methods.revision }, "Sign-in methods saved."));

  const passkeyForm = form("Save passkey settings", [
    text("rpId", "Relying-party ID", passkeys.rpId),
    text("rpName", "Relying-party name", passkeys.rpName),
    text("origins", "Allowed origins, comma-separated", passkeys.origins.join(", ")),
  ], data => save("passkeys/settings", {
    rpId: String(data.get("rpId") ?? ""),
    rpName: String(data.get("rpName") ?? ""),
    origins: String(data.get("origins") ?? "").split(",").map(origin => origin.trim()).filter(Boolean),
  }, "Passkey settings saved."));

  const policyForm = form("Save MFA policy", [
    node("label", {}, "Require MFA for", node("select", { name: "requiredFor" },
      ...([["none", "No accounts"], ["privileged", "Privileged accounts"], ["all", "All accounts"]] as const).map(([value, title]) =>
        node("option", { value, ...(value === policy.requiredFor ? { selected: "" } : {}) }, title)))),
  ], data => save("mfa/policy", { requiredFor: data.get("requiredFor"), expectedRevision: policy.revision }, "MFA policy saved."));

  return [
    flashNotice("Auth settings"),
    card("Sign-in methods", methodForm),
    card("Passkeys", passkeyForm),
    card("Multi-factor authentication", policyForm),
    card("Signing keys", button("Rotate signing key", () => save("keys/rotate", {}, "Signing key rotated.", "POST"))),
  ];
});

const authProvidersSection = Effect.fn("ui.authProvidersSection")(function*(
  context: ScreenContext,
  options: {
    readonly authReadApi: string;
    readonly authSettingsApi: string;
    readonly canConfigure: boolean;
    readonly projectId?: string;
  },
) {
  const { authReadApi, authSettingsApi, canConfigure, projectId } = options;
  const [methodsRes, connectionsRes] = yield* Effect.all([
    request(`${authReadApi}/methods`),
    request(`${authSettingsApi}/oauth/connections`),
  ], { concurrency: 2 });

  const allMethods = array(object(methodsRes).methods).map(object);
  const providers = allMethods.filter(method => method.signIn === true).map(method => label(method.name));
  const connections = array(object(connectionsRes).providers).map(object);
  const configured = connections.filter(entry => entry.configured === true).length;

  const save = (name: string, body: Record<string, unknown>, text: string) =>
    context.run(request(`${authSettingsApi}/oauth/connections/${encodeURIComponent(name)}`, "PUT", body), () => {
      setFlash(text);
      context.refresh();
    });

  const provider = field("provider", "Provider name", "text", "github");
  const issuer = field("issuer", "OIDC issuer URL (optional for GitHub)", "text", "", false);
  const redirect = field("redirectUri", "Redirect URI", "text", "");
  const preset = (name: "github" | "google") => {
    (provider.querySelector("input") as HTMLInputElement).value = name;
    (issuer.querySelector("input") as HTMLInputElement).value = name === "google" ? "https://accounts.google.com" : "";
    (redirect.querySelector("input") as HTMLInputElement).value = `${location.origin}${authReadApi}/oauth/${name}/callback`;
  };
  const form = node("form", { class: "form" },
    node("div", { class: "actions" }, button("GitHub", () => preset("github")), button("Google", () => preset("google"))),
    provider,
    issuer,
    field("clientId", "Client ID"),
    field("clientSecret", "Client secret (write-only)", "password", "", false),
    redirect,
    node("button", { type: "submit", class: "primary" }, "Save provider"));
  form.addEventListener("submit", event => {
    event.preventDefault();
    const data = new FormData(form);
    const read = (key: string) => String(data.get(key) ?? "").trim();
    save(read("provider"), {
      ...(read("issuer") ? { issuer: read("issuer") } : {}),
      clientId: read("clientId"),
      ...(String(data.get("clientSecret") ?? "") ? { clientSecret: String(data.get("clientSecret")) } : {}),
      redirectUri: read("redirectUri"),
      enabled: true,
    }, `${read("provider")} is configured and active.`);
  });

  const scopeWord = projectId ? "Project" : "Platform";
  const stats = columns(3,
    statCard("Password", providers.some(name => name === "usernamePassword" || name === "emailPassword") ? "active" : "unavailable", "Email or username with the built-in password ceremony."),
    statCard("Active providers", String(providers.length), providers.join(", ") || "No credential providers registered"),
    statCard("OAuth connections", String(configured), `${scopeWord}-owned, write-only provider credentials.`));

  const cards: HTMLElement[] = [
    rowsCard("Sign-in providers",
      dataRow("Email / password", `Built into Zelavis Auth; passwords are hashed and sessions are ${scopeWord}-scoped.`, badge(providers.some(name => name === "usernamePassword" || name === "emailPassword") ? "active" : "unavailable")),
      ...connections.map(connection => dataRow(
        label(connection.title ?? connection.provider),
        connection.configured === true
          ? `${label(connection.clientId)} · ${label(connection.redirectUri)}${connection.hasClientSecret === true ? " · secret set" : ""}`
          : "Not configured",
        connection.configured === true && canConfigure
          ? button(connection.enabled === true ? "Disable" : "Enable", () => save(
            label(connection.provider, ""),
            {
              ...(connection.issuer ? { issuer: label(connection.issuer) } : {}),
              clientId: label(connection.clientId, ""),
              redirectUri: label(connection.redirectUri, ""),
              enabled: connection.enabled !== true,
            },
            `${label(connection.provider)} ${connection.enabled === true ? "disabled" : "enabled"}.`,
          ))
          : badge(connection.configured === true ? connection.enabled === true ? "active" : "disabled" : "available"),
      ))),
    ...(canConfigure ? [card("Configure OAuth or OpenID Connect", form)] : []),
  ];

  return {
    stats,
    cards,
    methodNames: allMethods.map(method => label(method.name, "")).filter(Boolean),
  };
});

const authPluginsCard = Effect.fn("ui.authPluginsCard")(function*(
  context: ScreenContext,
  runtimeApi: string,
  canManage: boolean,
  projectId?: string,
) {
  const result = yield* Effect.result(request(`${runtimeApi}/runtime/extensions?owner=${encodeURIComponent(AUTH_OWNER)}`));
  if (result._tag === "Failure") return undefined;
  const points = array(object(result.success).extensionPoints).map(object);
  const extensions = array(points[0]?.extensions).map(object);
  const marketplacePath = projectId ? `/projects/${encodeURIComponent(projectId)}/marketplace` : "/marketplace";

  if (extensions.length === 0) {
    return rowsCard("Auth plugins",
      dataRow("No auth plugins registered", "Install authentication plugins from Marketplace to add sign-in methods.", link("Open Marketplace", marketplacePath)));
  }

  return rowsCard("Auth plugins", ...extensions.map(extension => {
    const name = label(extension.name, "");
    const title = label(object(extension.marketplace).title ?? name);
    const status = label(extension.status, "available");
    const installed = status === "installed";
    return dataRow(title, name, node("div", { class: "actions" },
      badge(installed ? "ready" : status),
      canManage
        ? button(installed ? "Disable" : "Install", () => context.run(
          request(`${runtimeApi}/runtime/services/${encodeURIComponent(name)}`, "PATCH", { status: installed ? "available" : "installed" }),
          () => { setFlash(`${title} ${installed ? "disabled" : "installed"}.`); context.refresh(); },
        ))
        : undefined));
  }));
});

/**
 * Unified Auth Overview screen for BOTH Platform (`/auth`) and every native Zelavis App (`/projects/:projectId/auth`).
 */
export const authOverviewScreen = Effect.fn("ui.authOverviewScreen")(function*(context: ScreenContext, projectId?: string) {
  const manage = canAccess(
    context.config.access,
    projectId
      ? { permissions: ["project.settings.manage"], scope: { type: "project", projectId } }
      : { permissions: ["system.settings.manage"], scope: { type: "system" } },
  );

  let runtimeConfig = context.config;
  let loginCard: HTMLElement | undefined;
  let registration: HTMLElement | undefined;

  if (projectId) {
    const [reg, entered] = yield* Effect.all([
      manage ? registrationSettingsCard(context, projectId) : Effect.succeed(undefined),
      projectContext(context, { optionalRuntime: manage }),
    ], { concurrency: 2 });
    registration = reg;
    if (entered.missing) return registration ? page(registration) : entered.missing;
    if (!entered.scoped) {
      return registration ? page(registration, entered.runtimeError ? message(entered.runtimeError.message, true) : undefined) : notRunning();
    }
    runtimeConfig = entered.scoped;
    const publicAuth = usable(entered.scoped, "appPublicAuth");
    const domains = publicAuth && canAccess(context.config.access, projectDomainAccess(projectId))
      ? yield* readProjectDomains(context, projectId).pipe(Effect.catch(() => Effect.succeed({ domains: [] })))
      : { domains: [] };
    const verifiedSite = domains.domains.map(activeProjectDomainUrl).find(url => url !== undefined);
    const site = publicAuth && (verifiedSite ?? (object(entered.project.preview).status === "ready"
      ? siteUrl(entered.project, context.url) : undefined));
    const authMount = entered.scoped.rootPath.replace(/\/$/u, "");
    if (site && /^(?:\/[\w~-]+)*$/u.test(authMount)) {
      loginCard = rowsCard("App sign-in",
        dataRow("Login page", new URL(`${authMount}/login`, site).href,
          node("a", { href: new URL(`${authMount}/login`, site).href, target: "_blank", rel: "noreferrer" }, "Open App login")),
        ...(verifiedSite
          ? [dataRow("Sign-up page", new URL(`${authMount}/sign-up`, verifiedSite).href,
            node("a", { href: new URL(`${authMount}/sign-up`, verifiedSite).href, target: "_blank", rel: "noreferrer" }, "Open App signup"))]
          : []));
    }
  } else {
    registration = manage ? yield* registrationSettingsCard(context) : undefined;
    const rootMount = context.config.rootPath.replace(/\/$/u, "");
    const loginHref = `${context.url.origin}${rootMount}/login`;
    const signupHref = `${context.url.origin}${rootMount}/sign-up`;
    loginCard = rowsCard("Platform sign-in",
      dataRow("Login page", loginHref, node("a", { href: loginHref, target: "_blank", rel: "noreferrer" }, "Open Platform login")),
      dataRow("Sign-up page", signupHref, node("a", { href: signupHref, target: "_blank", rel: "noreferrer" }, "Open Platform signup")));
  }

  const runtimeApi = runtimeConfig.api.basePath;
  const authReadApi = `${runtimeApi}/auth`;
  const authSettingsApi = projectId
    ? `${context.config.api.basePath}/runtime/projects/${encodeURIComponent(projectId)}/auth`
    : `${context.config.api.basePath}/auth`;

  const [email, providersResult, plugins] = yield* Effect.all([
    manage ? emailSettingsCards(context, projectId) : Effect.succeed([] as HTMLElement[]),
    Effect.result(authProvidersSection(context, { authReadApi, authSettingsApi, canConfigure: manage, projectId })),
    authPluginsCard(context, runtimeApi, manage, projectId),
  ], { concurrency: 3 });

  if (providersResult._tag === "Failure" && !registration) return yield* Effect.fail(providersResult.failure);

  const knownMethods = providersResult._tag === "Success" ? providersResult.success.methodNames : [];
  const settingsResult = manage
    ? yield* Effect.result(authSettingsCards(context, authSettingsApi, knownMethods))
    : undefined;

  return page(
    flashNotice("Saved"),
    ...(providersResult._tag === "Success" ? [providersResult.success.stats] : []),
    loginCard,
    registration,
    ...(providersResult._tag === "Success" ? providersResult.success.cards : [message(providersResult.failure.message, true)]),
    ...(settingsResult === undefined ? [] : settingsResult._tag === "Success" ? settingsResult.success : [message(settingsResult.failure.message, true)]),
    ...email,
    plugins,
    resourceNotice(
      projectId ? "Provider credentials belong to this Project" : "Auth configuration belongs to this Platform",
      projectId
        ? "Secrets are write-only and remain in the Project runtime. Platform login providers and other Projects use separate configuration."
        : "Sign-in methods, passkeys, MFA policy, OAuth connections, and email delivery configured here apply to this Platform instance. Each Zelavis App maintains its own isolated Auth configuration.",
    ),
  );
});

/**
 * Unified Users screen for BOTH Platform (`/server/access/users`) and every native Zelavis App (`/projects/:projectId/users`).
 */
export const authUsersScreen = Effect.fn("ui.authUsersScreen")(function*(context: ScreenContext, scoped?: Config) {
  const projectId = scoped ? context.projectId : undefined;
  const api = `${(scoped ?? context.config).api.basePath}/auth`;
  const accountPage = yield* readAuthAccounts(context, api);
  const { accounts } = accountPage;
  const serviceAccounts = projectId
    ? []
    : array(object(yield* request(`${api}/service-accounts`)).serviceAccounts).map(object);
  const invitations = yield* invitationsPanel(context, projectId);
  const editor = yield* accountAccessEditor(context, accounts, projectId);

  const people = accounts.filter(account => account.kind === "human");
  const owners = people.filter(account => array(account.roles).includes("owner")).length;
  const query = (context.url.searchParams.get("q") ?? "").trim().toLowerCase();
  const nameOf = (account: Record<string, unknown>) => label(account.displayName ?? account.email ?? account.username ?? account.id);
  const visible = people.filter(account =>
    !query || [account.displayName, account.email, account.username, account.id].some(value => typeof value === "string" && value.toLowerCase().includes(query)),
  );

  const search = node("input", { type: "search", name: "q", value: context.url.searchParams.get("q") ?? "", placeholder: "Search users", "aria-label": "Search users" });
  const searchForm = node("form", { role: "search" }, search);
  searchForm.addEventListener("submit", event => {
    event.preventDefault();
    context.setSearch({ q: search.value.trim() || undefined });
  });

  const userRows = visible.map(account => {
    const name = nameOf(account);
    const secondary = account.email && account.email !== name
      ? label(account.email)
      : account.username && account.username !== name
        ? `@${label(account.username)}`
        : label(account.id);
    const created = new Date(typeof account.createdAt === "number" ? account.createdAt : label(account.createdAt, ""));
    return dataRow(
      name,
      `${secondary}${Number.isNaN(created.getTime()) ? "" : ` · ${created.toLocaleDateString()}`}`,
      node("div", { class: "actions" },
        badge(label(array(account.roles)[0], "user")),
        canManageAccounts(context) ? button("Sessions", () => context.setSearch({ accountSessions: label(account.id, "") })) : undefined,
        canEditAccountAccess(context, account, projectId)
          ? button("Edit access", () => context.setSearch({ accountAccess: label(account.id, "") }), { "aria-label": `Edit access for ${name}` })
          : undefined),
    );
  });

  const stats = projectId
    ? columns(3,
      statCard("Users", String(people.length), `${visible.length} shown on this page.`),
      statCard("Invitations", "project-scoped", "Invite users or create accounts directly in this App."),
      statCard("Authority", "core", "Users and roles share the same grants and endpoint enforcement."))
    : columns(3,
      statCard("People", String(people.length), `${owners} owner account${owners === 1 ? "" : "s"}.`),
      statCard("Service accounts", String(serviceAccounts.length), "Scoped machine identities for SDKs, CI, and agents."),
      statCard("Authority", "core", "Users and clients share the same grants and endpoint enforcement."));

  const platformServiceAccountNodes: HTMLElement[] = [];
  if (!projectId) {
    const status = node("p", { class: "muted", role: "status" });
    const token = node("div", { class: "k-notice", hidden: "" });
    const nameField = field("name", "Key name", "text", "", true);
    const projectField = field("projectId", "Project ID for a Project client's scoped grants (optional)", "text", "", false);
    const presetField = node("label", {}, node("span", {}, "What it can do"), dropdown({ name: "preset", label: "What it can do" }, API_KEY_PRESETS.map(preset => ({ value: preset.id, label: `${preset.title}: ${preset.detail}` }))));
    const daysField = field("days", "Valid for (days)", "number", "90", true);
    const keyForm = node("form", { class: "k-inline" }, nameField, presetField, daysField, projectField, node("button", { type: "submit", class: "primary" }, "Create API key"));
    const showToken = (issued: Record<string, unknown>) => {
      token.hidden = false;
      token.replaceChildren(
        node("p", { class: "k-row-label" }, "One-time API key"),
        node("input", { readonly: "", value: label(issued.token, ""), "aria-label": "Issued API key" }),
        node("p", { class: "k-row-detail" }, `Use it as a bearer token: zelavis debug processes --url ${location.origin}${context.config.api.basePath.replace(/\/api\/v1$/, "")} --token <key>`),
      );
      status.textContent = "Key issued. Copy it now; Zelavis will not show it again.";
    };
    keyForm.addEventListener("submit", event => {
      event.preventDefault();
      const data = new FormData(keyForm);
      const name = String(data.get("name") ?? "").trim();
      const targetProjectId = String(data.get("projectId") ?? "").trim();
      const preset = API_KEY_PRESETS.find(candidate => candidate.id === data.get("preset")) ?? API_KEY_PRESETS[0];
      const days = Math.max(1, Math.min(3650, Number(data.get("days")) || 90));
      const grants = preset.id === "client" && targetProjectId
        ? ["project.view", "project.runtime.manage", "project.settings.manage", "project.users.manage"].map(permission => ({ permission, scope: { type: "project", projectId: targetProjectId } }))
        : [];
      context.run(request(`${api}/service-accounts`, "POST", { name, permissions: [...preset.permissions], grants, expiresInDays: days }), result => showToken(object(result)));
    });
    platformServiceAccountNodes.push(
      card("API keys", keyForm, token, status),
      rowsCard("Keys", ...serviceAccounts.map(account => dataRow(
        label(account.displayName ?? account.id),
        `${label(account.id)} · ${array(account.permissions).length} permissions · ${array(account.grants).length} scoped grants`,
        node("span", {},
          button("Rotate", () => context.run(request(`${api}/service-accounts/${encodeURIComponent(label(account.id, ""))}/token`, "POST", { expiresInDays: 90 }), result => showToken(object(result)))),
          button("Revoke", () => context.run(request(`${api}/service-accounts/${encodeURIComponent(label(account.id, ""))}`, "DELETE"), () => context.refresh()), { class: "danger" })),
      ))),
      resourceNotice("Use API keys for software", "Scripts, CI, agents and debugging sessions should use a revocable key with only what they need. They should never reuse an owner's browser session or an app user's credentials. Rotating a key revokes the old token at once."),
    );
  }

  return page(
    editor ?? flashNotice("Account access"),
    yield* accountSessionsCard(context, api, accounts),
    stats,
    searchForm,
    rowsCard(projectId ? "Users" : "Platform users", ...(userRows.length ? userRows : [dataRow("No users found", "")])),
    accountPageControls(context, accountPage),
    invitations,
    createAccountCard(context, api),
    ...platformServiceAccountNodes,
  );
});
