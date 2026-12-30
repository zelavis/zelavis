import { Effect, Schema } from "effect";
import { getRouter } from "fuzor/runtime";
import { request } from "./api.ts";
import { message } from "./dom.ts";
import { dropdown, setDropdownOptions, type DropdownElement } from "./dropdown.ts";
import { DOMAIN_LABELS, DomainSchema } from "./project-domains-model.ts";
import { mountProjectDnsPanel } from "./project-dns-panel.ts";
import type { DomainCardRow } from "./project-domains-reads.ts";

const decodeDomain = Schema.decodeUnknownEffect(DomainSchema);
const decodeRemoval = Schema.decodeUnknownEffect(Schema.Struct({ removed: Schema.Boolean, pending: Schema.Boolean }));

interface WorkspaceState {
  readonly projectId?: string;
  readonly apiPath?: string;
  readonly allowed?: boolean;
  readonly manage?: boolean;
  readonly missing?: boolean;
  readonly signin?: boolean;
  readonly error?: string;
  readonly hostedZones?: readonly string[];
  readonly defaultZoneApex?: string;
  readonly domains?: readonly DomainCardRow[];
  readonly navigation?: unknown;
}

interface Controller {
  state: WorkspaceState;
  busy: boolean;
  readonly mode: DropdownElement;
  readonly tls: DropdownElement;
  readonly dispose: () => void;
  readonly sync: (next: WorkspaceState) => void;
}

const controllers = new WeakMap<HTMLElement, Controller>();

function createController(host: HTMLElement): Controller {
  const doc = host.ownerDocument;
  const router = getRouter(doc);
  const lifetime = new AbortController();
  let disposed = false;
  let state: WorkspaceState = {};
  let busy = false;

  const connectCard = host.querySelector<HTMLElement>("[data-domains-connect]")!;
  const heading = host.querySelector<HTMLElement>("[data-domains-heading]")!;
  const externalNote = host.querySelector<HTMLElement>("[data-domains-external-note]")!;
  const hostedNote = host.querySelector<HTMLElement>("[data-domains-hosted-note]")!;
  const deniedBox = host.querySelector<HTMLElement>("[data-domains-denied]")!;
  const missingBox = host.querySelector<HTMLElement>("[data-domains-missing]")!;
  const errorBox = host.querySelector<HTMLElement>("[data-domains-error]")!;
  const inventory = host.querySelector<HTMLElement>("[data-project-domains]")!;
  const form = host.querySelector<HTMLFormElement>("[data-domains-form]")!;
  const modeField = host.querySelector<HTMLElement>("[data-domains-mode-field]")!;
  const modeSlot = host.querySelector<HTMLElement>("[data-domains-mode-slot]")!;
  const tlsField = host.querySelector<HTMLElement>("[data-domains-tls-field]")!;
  const tlsSlot = host.querySelector<HTMLElement>("[data-domains-tls-slot]")!;
  const hostnameLabel = host.querySelector<HTMLElement>("[data-domains-hostname-label]")!;
  const hostname = host.querySelector<HTMLInputElement>("#domain-hostname")!;
  const suffix = host.querySelector<HTMLElement>("[data-hosted-suffix]")!;
  const add = host.querySelector<HTMLButtonElement>("[data-domains-add]")!;
  const assignDefaultBtn = host.querySelector<HTMLButtonElement>("[data-domains-assign-default]");
  const dnsPanelHost = host.querySelector<HTMLElement>("[data-project-dns-panel]");
  const feedback = host.querySelector<HTMLElement>("[data-domains-feedback]")!;
  let mountedDnsKey = "";

  const mode = dropdown({ label: "Domain", value: "own" }, [{ value: "own", label: "My own domain" }], doc);
  const tls = dropdown({ label: "TLS mode", value: "external" }, [
    { value: "external", label: "External TLS" },
    { value: "managed", label: "Zelavis-managed HTTPS" },
  ], doc);
  modeSlot.replaceChildren(mode);
  tlsSlot.replaceChildren(tls);

  const syncMode = () => {
    const hosted = mode.value && mode.value !== "own" ? mode.value : undefined;
    const text = hosted ? "Subdomain" : "Hostname";
    hostnameLabel.textContent = text;
    hostname.setAttribute("aria-label", text);
    hostname.placeholder = hosted ? "shop" : "app.example.com";
    suffix.textContent = hosted ? `.${hosted}` : "";
    tlsField.hidden = Boolean(hosted);
  };
  mode.addEventListener("change", syncMode);

  const setBusy = (next: boolean) => {
    busy = next;
    add.disabled = next;
    if (assignDefaultBtn) assignDefaultBtn.disabled = next;
    for (const control of inventory.querySelectorAll<HTMLButtonElement>("button")) control.disabled = next;
  };

  const revalidate = () => router
    ? Effect.tryPromise({ try: () => router.navigate(router.url(), { focus: "preserve", scroll: "preserve" }), catch: error => error instanceof Error ? error : new Error(String(error)) })
    : Effect.void;

  const mutate = <A>(operation: Effect.Effect<A, Error>, notice: (value: A) => string) => {
    if (busy || disposed) return;
    setBusy(true);
    feedback.replaceChildren(message("Updating domain…"));
    Effect.runFork(Effect.gen(function* () {
      const result = yield* Effect.result(operation);
      const refreshed = yield* Effect.result(revalidate());
      if (disposed) return;
      setBusy(false);
      if (result._tag === "Failure") feedback.replaceChildren(message(result.failure.message, true));
      else if (refreshed._tag === "Failure") feedback.replaceChildren(message(refreshed.failure.message, true));
      else feedback.replaceChildren(message(notice(result.success)));
    }), { signal: lifetime.signal });
  };

  const onSubmit = (event: SubmitEvent) => {
    event.preventDefault();
    if (!state.apiPath) return;
    const hosted = mode.value && mode.value !== "own" ? mode.value : undefined;
    const body = hosted
      ? { hostname: `${hostname.value.trim().toLowerCase()}.${hosted}`, tlsMode: "managed", dns: "automatic" }
      : { hostname: hostname.value.trim(), tlsMode: tls.value || "external" };
    mutate(request(state.apiPath, "POST", body).pipe(Effect.flatMap(decodeDomain)), next => {
      hostname.value = "";
      return next.challenge ? "TXT challenge created." : DOMAIN_LABELS[next.state];
    });
  };
  form.addEventListener("submit", onSubmit);

  const onAssignDefault = () => {
    if (!state.apiPath) return;
    mutate(
      request(`${state.apiPath}/default`, "POST"),
      () => "Default subdomain assigned.",
    );
  };
  assignDefaultBtn?.addEventListener("click", onAssignDefault);

  const onClick = (event: MouseEvent) => {
    const button = (event.target as Element | null)?.closest<HTMLButtonElement>("button[data-domain-action]");
    if (!button || !host.contains(button) || !state.apiPath) return;
    const action = button.dataset.domainAction;
    if (action === "copy") {
      const title = button.dataset.copyTitle ?? "Value";
      const value = button.dataset.copyValue ?? "";
      const input = button.closest(".project-domain-dns")?.querySelector<HTMLInputElement>("input");
      Effect.runFork(Effect.result(Effect.tryPromise({
        try: () => navigator.clipboard.writeText(value),
        catch: cause => new Error("Clipboard unavailable", { cause }),
      })).pipe(Effect.tap(result => Effect.sync(() => {
        if (disposed) return;
        if (result._tag === "Failure") { input?.focus(); input?.select(); }
        feedback.replaceChildren(message(result._tag === "Success" ? `${title} copied.` : "Copy the selected text."));
      }))), { signal: lifetime.signal });
      return;
    }
    const domainName = button.closest<HTMLElement>("[data-domain]")?.dataset.domain;
    const domain = state.domains?.find(entry => entry.hostname === domainName);
    if (!domain) return;
    const domainPath = `${state.apiPath}/${encodeURIComponent(domain.hostname)}`;
    if (action === "verify") {
      const operation = domain.challengeExpired
        ? request(state.apiPath, "POST", { hostname: domain.hostname, tlsMode: domain.tlsMode, dns: domain.dns })
        : request(`${domainPath}/verify`, "POST", { expectedRevision: domain.revision });
      mutate(operation.pipe(Effect.flatMap(decodeDomain)), next => DOMAIN_LABELS[next.state]);
    } else if (action === "auto-publish") {
      mutate(
        request(`${domainPath}/auto-publish-challenge`, "POST"),
        () => "TXT challenge published via your Project DNS provider. Click Verify DNS once propagated.",
      );
    } else if (action === "remove") {
      if (domain.state !== "removing" && !window.confirm(`Remove ${domain.hostname} from this Project?`)) return;
      mutate(request(`${domainPath}?revision=${domain.revision}`, "DELETE").pipe(Effect.flatMap(decodeRemoval)),
        result => result.pending ? "Withdrawal is still pending." : "Domain removed.");
    }
  };
  host.addEventListener("click", onClick);

  let zonesKey = "";
  const sync = (next: WorkspaceState) => {
    state = next;
    controller.state = next;
    if (next.signin) host.dataset.requiresLogin = "true";
    else delete host.dataset.requiresLogin;
    if (next.navigation) host.dataset.projectContext = JSON.stringify(next.navigation);
    else delete host.dataset.projectContext;

    const hasError = Boolean(next.error && !next.signin);
    const missing = Boolean(next.missing);
    const denied = !missing && !hasError && !next.signin && next.allowed === false;
    const ready = !missing && !hasError && !next.signin && next.allowed === true;
    const manage = ready && Boolean(next.manage);
    const zones = next.hostedZones ?? [];

    connectCard.hidden = !ready;
    inventory.hidden = !ready;
    deniedBox.hidden = !denied;
    missingBox.hidden = !missing;
    errorBox.hidden = !hasError;
    if (hasError) errorBox.replaceChildren(message(next.error!, true));

    heading.hidden = !manage;
    externalNote.hidden = !manage;
    hostedNote.hidden = !manage || zones.length === 0;
    form.hidden = !manage;
    modeField.hidden = !manage || zones.length === 0;
    if (assignDefaultBtn) {
      const defaultApex = next.defaultZoneApex;
      const alreadyHasDefault = Boolean(defaultApex && (next.domains ?? []).some(d => d.hostname.endsWith(`.${defaultApex}`)));
      assignDefaultBtn.hidden = !manage || !defaultApex || alreadyHasDefault;
      if (defaultApex && next.projectId) {
        assignDefaultBtn.textContent = `Assign ${next.projectId}.${defaultApex}`;
      }
    }
    if (dnsPanelHost) {
      const nextDnsKey = ready && next.apiPath ? `${next.apiPath}:${manage ? "1" : "0"}` : "";
      if (nextDnsKey !== mountedDnsKey) {
        mountedDnsKey = nextDnsKey;
        if (nextDnsKey && next.apiPath) {
          mountProjectDnsPanel(dnsPanelHost, { apiPath: next.apiPath, manage, signal: lifetime.signal });
        } else {
          dnsPanelHost.replaceChildren();
        }
      }
    }

    const nextZonesKey = JSON.stringify(zones);
    if (nextZonesKey !== zonesKey) {
      zonesKey = nextZonesKey;
      setDropdownOptions(mode, [
        { value: "own", label: "My own domain" },
        ...zones.map(apex => ({ value: apex, label: `Use ${apex}` })),
      ], zones.includes(mode.value) ? mode.value : "own");
    }
    syncMode();

    // Stamp validated external HTTPS links on active domain cards (native range href is root-relative only).
    const byName = new Map((next.domains ?? []).map(entry => [entry.hostname, entry]));
    for (const card of inventory.querySelectorAll<HTMLElement>("[data-domain]")) {
      const entry = byName.get(card.dataset.domain ?? "");
      const anchor = card.querySelector<HTMLAnchorElement>("a[data-domain-open]");
      if (anchor && entry?.hasPublicUrl && entry.publicUrl === `https://${entry.hostname}/`) {
        anchor.href = entry.publicUrl;
      }
    }
    host.dispatchEvent(new CustomEvent("zelavis:domains-drawn", { bubbles: true }));
  };

  const controller: Controller = {
    state, busy, mode, tls, sync,
    dispose() {
      disposed = true;
      lifetime.abort();
      mode.removeEventListener("change", syncMode);
      form.removeEventListener("submit", onSubmit);
      assignDefaultBtn?.removeEventListener("click", onAssignDefault);
      host.removeEventListener("click", onClick);
      controllers.delete(host);
    },
  };
  return controller;
}

export function syncProjectDomainsWorkspace(host: HTMLElement, raw: string): void {
  if (!raw) return;
  let parsed: WorkspaceState;
  try { parsed = JSON.parse(raw) as WorkspaceState; } catch { return; }
  let controller = controllers.get(host);
  if (!controller) { controller = createController(host); controllers.set(host, controller); }
  controller.sync(parsed);
}

export function disposeProjectDomainsWorkspace(host: HTMLElement): void {
  controllers.get(host)?.dispose();
}
