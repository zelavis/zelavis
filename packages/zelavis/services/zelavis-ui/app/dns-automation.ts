import { Effect } from "effect";
import { array, label, object, request } from "./api.ts";
import { button, empty, message, node } from "./dom.ts";
import { dropdown } from "./dropdown.ts";
import { canAccess } from "./navigation-menu.ts";
import { badge, card, dataRow, flashNotice, rowsCard, setFlash } from "./page-kit.ts";
import { renderProviderGuide } from "./provider-guide.ts";
import type { ScreenContext } from "./screens.ts";

const RECORD_TYPES = ["A", "AAAA", "CNAME", "TXT", "MX", "SRV", "CAA", "NS"] as const;

/**
 * Server → Domains, DNS automation:
 * - Connected providers shown first with immediate inline "Adopt a zone" drawer (auto-fills zone apex)
 * - Unconnected providers selectable via one compact "Connect a DNS provider" dropdown + verified setup guide
 * - Adopted zones with default auto-subdomain toggle, wildcard TLS, and full DNS Zone Record Editor
 * - Platform Domain & Hosting Policy
 */
export const dnsAutomationCards = Effect.fn("ui.dnsAutomation")(function* (context: ScreenContext) {
  const api = `${context.config.api.basePath}/runtime/edge/dns`;
  const manage = canAccess(context.config.access, { permissions: ["server.edge.manage"] });
  const optional = (path: string, key: string) => request(path).pipe(
    Effect.map(body => array(object(body)[key]).map(object)),
    Effect.catch(error => error.status === 404 || error.status === 503 ? Effect.succeed(undefined) : Effect.fail(error)));
  const providers = yield* optional(`${api}/providers`, "providers");
  if (!providers) return [];
  const zones = (yield* optional(`${api}/zones`, "zones")) ?? [];
  const certificates = (yield* optional(`${context.config.api.basePath}/runtime/edge/certificates`, "certificates")) ?? [];
  const policy = yield* request(`${api}/policy`).pipe(
    Effect.map(object),
    Effect.catch(() => Effect.succeed(undefined)),
  );
  const selectedZone = context.url.searchParams.get("zone") ?? "";
  const listedProvider = context.url.searchParams.get("provider") ?? "";
  const connectProviderParam = context.url.searchParams.get("dnsConnect") ?? "";
  const feedback = node("div", { "aria-live": "polite", "data-dns-feedback": "" }, flashNotice("DNS automation", "dns"));

  const act = (operation: Effect.Effect<unknown, Error>, notice: string, search?: Record<string, string | undefined>) => {
    feedback.replaceChildren(message("Working…"));
    context.run(Effect.result(operation), result => {
      if (result._tag === "Failure") { feedback.replaceChildren(message(result.failure.message, true)); return; }
      setFlash(notice, "dns");
      if (search) context.setSearch(search);
      else context.refresh();
    });
  };

  const buildConnectForm = (provider: Record<string, unknown>, connected: boolean) => {
    const name = label(provider.name);
    const title = label(provider.title);
    const fields = array(provider.credentials).map(object).map(field => {
      const input = node("input", {
        name: label(field.name),
        type: field.secret === true ? "password" : "text",
        autocomplete: "off",
        required: "",
        maxlength: "1024",
        spellcheck: "false",
      });
      return { name: label(field.name), input, element: node("label", {}, node("span", {}, label(field.label)), input) };
    });
    const form = node("form", { class: "form", "data-dns-connect": name },
      ...fields.map(field => field.element),
      node("div", { class: "actions" }, node("button", { type: "submit", class: "primary" }, connected ? "Replace credentials" : `Connect ${title}`)));
    form.addEventListener("submit", event => {
      event.preventDefault();
      const credentials = Object.fromEntries(fields.map(field => [field.name, field.input.value]));
      act(request(`${api}/connections/${encodeURIComponent(name)}`, "PUT", {
        credentials, ...(typeof provider.revision === "number" ? { expectedRevision: provider.revision } : {}),
      }), `${title} connected.`, { provider: name, dnsConnect: undefined });
    });
    return form;
  };

  // Build inline adoption card if a connected provider was clicked via "Choose a zone".
  let adoption: HTMLElement | undefined;
  const chosen = providers.find(provider => provider.name === listedProvider && provider.connected === true);
  if (manage && chosen) {
    const page = object(yield* request(`${api}/connections/${encodeURIComponent(listedProvider)}/zones${
      context.url.searchParams.get("cursor") ? `?cursor=${encodeURIComponent(context.url.searchParams.get("cursor")!)}` : ""}`));
    const options = array(page.zones).map(object).map(z => ({ value: label(z.id), label: label(z.apex) }));
    const initialApex = options[0]?.label ?? "";
    const zone = dropdown({ label: "Provider zone", value: options[0]?.value ?? "" }, options);
    const apex = node("input", {
      name: "apex",
      id: "dns-zone-apex",
      value: initialApex,
      maxlength: "253",
      placeholder: "apps.example.com",
      required: "",
      autocapitalize: "none",
      spellcheck: "false",
    });
    let lastAutoApex = initialApex;
    zone.addEventListener("change", () => {
      const picked = options.find(opt => opt.value === zone.value)?.label ?? "";
      if (!apex.value.trim() || apex.value.trim().toLowerCase() === lastAutoApex.toLowerCase()) {
        apex.value = picked;
      }
      lastAutoApex = picked;
    });
    const hosted = node("input", { type: "checkbox", name: "hostedSubdomains", checked: "" });
    const defaultForProjects = node("input", { type: "checkbox", name: "defaultForProjects" });
    const a = node("input", { name: "a", placeholder: "138.199.147.126", spellcheck: "false" });
    const aaaa = node("input", { name: "aaaa", placeholder: "2001:db8::7 (optional)", spellcheck: "false" });
    const cname = node("input", { name: "cname", placeholder: "ingress.example.net (optional)", spellcheck: "false" });
    const list = (input: HTMLInputElement) => input.value.split(",").map(value => value.trim()).filter(Boolean);
    const form = node("form", { class: "form", "data-dns-adopt": "" },
      node("label", {}, node("span", {}, "Provider zone"), zone),
      node("label", {}, node("span", {}, "Zone apex Zelavis manages"), apex),
      node("label", { class: "checkbox" }, hosted, node("span", {}, "Let Projects take a subdomain one label below it")),
      node("label", { class: "checkbox" }, defaultForProjects, node("span", {}, "Auto-assign <project>.<apex> to every new Project (Vercel-style)")),
      node("label", {}, node("span", {}, "IPv4 addresses (comma separated)"), a),
      node("label", {}, node("span", {}, "IPv6 addresses (comma separated)"), aaaa),
      node("label", {}, node("span", {}, "Or one CNAME target"), cname),
      node("div", { class: "actions" }, node("button", { type: "submit", class: "primary" }, "Adopt zone"),
        typeof page.next === "string" ? button("More zones", () => context.setSearch({ cursor: String(page.next) })) : undefined,
        button("Cancel", () => context.setSearch({ provider: undefined, cursor: undefined }))));
    form.addEventListener("submit", event => {
      event.preventDefault();
      const target = apex.value.trim().toLowerCase();
      const existing = zones.find(entry => entry.apex === target);
      act(request(`${api}/zones/${encodeURIComponent(target)}`, "PUT", {
        provider: listedProvider, zoneId: zone.value, hostedSubdomains: hosted.checked,
        defaultForProjects: hosted.checked && defaultForProjects.checked,
        targets: { a: list(a), aaaa: list(aaaa), ...(cname.value.trim() ? { cname: cname.value.trim().toLowerCase() } : {}) },
        ...(existing ? { expectedRevision: existing.revision } : {}),
      }), `${target} adopted.`, { provider: undefined, cursor: undefined, zone: target });
    });
    adoption = card(`Adopt a ${label(chosen.title)} zone`,
      options.length ? form : empty("No zones", "This connection lists no zones. Check what the token can reach."));
    requestAnimationFrame(() => adoption?.scrollIntoView?.({ behavior: "smooth", block: "nearest" }));
  }

  // Connected DNS providers appear first, with the adoption card right underneath the chosen provider!
  const connectedProviders = providers.filter(p => p.connected === true);
  const unconnectedProviders = providers.filter(p => p.connected !== true);
  const connectedCards: HTMLElement[] = [];
  for (const provider of connectedProviders) {
    const name = label(provider.name);
    const title = label(provider.title);
    const isPicking = listedProvider === name;
    const replaceBlock = manage ? node("details", { class: "provider-guide" },
      node("summary", {}, `Replace ${title} credentials`),
      node("div", { class: "provider-guide-body" },
        node("p", {}, label(provider.tokenGuidance)),
        renderProviderGuide(provider),
        buildConnectForm(provider, true))) : undefined;
    connectedCards.push(card(title,
      node("div", { class: "actions" }, badge("connected"),
        node("span", { class: "muted" }, provider.source === "plugin" ? `From ${label(provider.plugin)}` : "Built in")),
      manage ? node("div", { class: "actions" },
        button(isPicking ? "Choosing zone…" : "Choose a zone", () => context.setSearch({ provider: isPicking ? undefined : name, zone: undefined }), { class: "primary" }),
        button("Disconnect", () => {
          if (!window.confirm(`Disconnect ${title}? Zones adopted through it must be released first.`)) return;
          act(request(`${api}/connections/${encodeURIComponent(name)}`, "DELETE"), "Disconnected.", listedProvider === name ? { provider: undefined, cursor: undefined } : undefined);
        }, { class: "danger" })) : undefined,
      replaceBlock));
    if (isPicking && adoption) connectedCards.push(adoption);
  }

  // One compact card to connect any additional DNS provider (keeps the page clean and short!).
  let connectNewCard: HTMLElement | undefined;
  const connectChoices = unconnectedProviders.length > 0 ? unconnectedProviders : [];
  if (manage && connectChoices.length > 0) {
    const activeConnect = connectChoices.find(p => label(p.name) === connectProviderParam) ?? connectChoices[0]!;
    const picker = dropdown(
      { label: "DNS provider", value: label(activeConnect.name) },
      connectChoices.map(p => ({ value: label(p.name), label: label(p.title) })),
    );
    picker.addEventListener("change", () => context.setSearch({ dnsConnect: picker.value }));
    connectNewCard = card(
      connectedProviders.length > 0 ? "Connect another DNS provider" : "Connect a DNS provider",
      node("label", {}, node("span", {}, "Provider"), picker),
      node("div", { class: "actions" },
        badge("not connected"),
        node("span", { class: "muted" }, activeConnect.source === "plugin" ? `From ${label(activeConnect.plugin)}` : "Built in")),
      node("p", {}, label(activeConnect.tokenGuidance)),
      renderProviderGuide(activeConnect),
      node("p", { class: "muted" }, "Credentials are stored encrypted and never shown again."),
      buildConnectForm(activeConnect, false),
    );
  }

  const wildcardStatus = (zone: Record<string, unknown>) => {
    const ref = typeof zone.wildcardCertificateRef === "string" ? zone.wildcardCertificateRef : undefined;
    const certificate = ref ? certificates.find(entry => entry.ref === ref) : undefined;
    if (!certificate) return "No wildcard certificate yet";
    return `Wildcard ${label(certificate.hostname)} · ${label(certificate.status)} · expires ${new Date(label(certificate.expiresAt)).toLocaleDateString()}`;
  };
  const targetsText = (zone: Record<string, unknown>) => {
    const targets = object(zone.targets);
    const cname = typeof targets.cname === "string" ? targets.cname : undefined;
    return cname ? `CNAME ${cname}` : [...array(targets.a).map(String), ...array(targets.aaaa).map(String)].join(", ") || "No address targets";
  };
  const zoneRows = zones.map(zone => dataRow(label(zone.apex),
    [
      label(zone.provider),
      zone.defaultForProjects === true ? "Default project zone (auto-subdomains)" : zone.hostedSubdomains === true ? "Hosted subdomains on" : "Hosted subdomains off",
      wildcardStatus(zone),
    ].join(" · "),
    button(selectedZone === zone.apex ? "Selected" : "Open", () => context.setSearch({ zone: label(zone.apex), provider: undefined }))));

  const selected = zones.find(zone => zone.apex === selectedZone);
  let zoneDetail: HTMLElement | undefined;
  let zoneRecordsCard: HTMLElement | undefined;
  if (selected) {
    const apex = label(selected.apex);
    const isDefault = selected.defaultForProjects === true;
    const canBeDefault = selected.hostedSubdomains === true;
    zoneDetail = card(apex,
      node("div", { class: "actions" },
        badge(label(selected.provider)),
        isDefault ? badge("default project zone") : undefined),
      node("p", {}, `Records go to ${label(selected.provider)} zone ${label(selected.zoneId)}. Hosted subdomains point at ${targetsText(selected)}.`),
      node("p", { class: "muted", "data-dns-wildcard": apex }, wildcardStatus(selected)),
      node("p", { class: "muted" }, "The wildcard's private key stays on this Platform; nothing copies it to other servers."),
      manage ? node("div", { class: "actions" },
        canBeDefault ? button(isDefault ? "Unset default project zone" : "Set as default project zone", () => {
          const targets = object(selected.targets);
          act(request(`${api}/zones/${encodeURIComponent(apex)}`, "PUT", {
            provider: label(selected.provider),
            zoneId: label(selected.zoneId),
            hostedSubdomains: true,
            defaultForProjects: !isDefault,
            targets: {
              a: array(targets.a).map(String),
              aaaa: array(targets.aaaa).map(String),
              ...(typeof targets.cname === "string" && targets.cname ? { cname: targets.cname } : {}),
            },
            expectedRevision: selected.revision,
          }), !isDefault ? `${apex} is now the default auto-subdomain zone for new Projects.` : `${apex} is no longer the default project zone.`);
        }) : undefined,
        button(selected.wildcardCertificateRef ? "Renew wildcard certificate" : "Order wildcard certificate", () =>
          act(request(`${api}/zones/${encodeURIComponent(apex)}/wildcard-certificate`, "POST"), "Wildcard certificate issued."), { class: "primary" }),
        button("Release zone", () => {
          if (!window.confirm(`Release ${apex}? Zelavis stops managing records in it.`)) return;
          act(request(`${api}/zones/${encodeURIComponent(apex)}`, "DELETE"), "Zone released.", { zone: undefined });
        }, { class: "danger" })) : undefined);

    // Interactive DNS Zone Record Editor
    const recordsList = node("div", { class: "k-list", "data-dns-records": apex }, message("Loading DNS records…"));
    const recordFeedback = node("div", { "aria-live": "polite" });
    const filterType = dropdown({ label: "Filter type", value: "" }, [
      { value: "", label: "All types" },
      ...RECORD_TYPES.map(t => ({ value: t, label: t })),
    ]);
    const filterName = node("input", { placeholder: `Filter name (e.g. play.${apex})`, spellcheck: "false", autocapitalize: "none" });
    let editingId: string | undefined;
    const typeSelect = dropdown({ label: "Type", value: "A" }, RECORD_TYPES.map(t => ({ value: t, label: t })));
    const recName = node("input", { name: "name", placeholder: `@ or play`, required: "", spellcheck: "false", autocapitalize: "none" });
    const recContent = node("input", { name: "content", placeholder: "138.199.147.126", required: "", spellcheck: "false" });
    const recTtl = node("input", { name: "ttl", type: "number", min: "60", max: "86400", value: "300" });
    const recPrio = node("input", { name: "priority", type: "number", min: "0", max: "65535", placeholder: "Optional (MX/SRV)" });
    const submitBtn = node("button", { type: "submit", class: "primary" }, "Add record");
    const cancelEditBtn = button("Cancel edit", () => {
      editingId = undefined;
      submitBtn.textContent = "Add record";
      cancelEditBtn.hidden = true;
      recName.value = "";
      recContent.value = "";
      recTtl.value = "300";
      recPrio.value = "";
    });
    cancelEditBtn.hidden = true;

    const loadRecords = () => {
      const qs = new URLSearchParams();
      if (filterType.value) qs.set("type", filterType.value);
      if (filterName.value.trim()) qs.set("name", filterName.value.trim());
      const url = `${api}/zones/${encodeURIComponent(apex)}/records${qs.toString() ? `?${qs}` : ""}`;
      recordsList.replaceChildren(message("Loading DNS records…"));
      context.run(Effect.result(request(url)), result => {
        if (result._tag === "Failure") {
          recordsList.replaceChildren(message(result.failure.message, true));
          return;
        }
        const rows = array(object(result.success).records).map(object);
        if (!rows.length) {
          recordsList.replaceChildren(empty("No DNS records", "No matching records were returned for this zone."));
          return;
        }
        recordsList.replaceChildren(...rows.map(rec => {
          const recId = label(rec.id);
          const prio = typeof rec.priority === "number" ? ` · prio ${rec.priority}` : "";
          const subtitle = `${label(rec.type)} · ${label(rec.content)} · TTL ${String(rec.ttl ?? 300)}${prio}`;
          const actions = manage ? node("div", { class: "actions" },
            button("Edit", () => {
              editingId = recId;
              typeSelect.value = label(rec.type);
              recName.value = label(rec.name);
              recContent.value = label(rec.content);
              recTtl.value = String(rec.ttl ?? 300);
              recPrio.value = typeof rec.priority === "number" ? String(rec.priority) : "";
              submitBtn.textContent = "Save record";
              cancelEditBtn.hidden = false;
              recContent.focus();
            }),
            button("Delete", () => {
              if (!window.confirm(`Delete ${label(rec.type)} record ${label(rec.name)}?`)) return;
              recordFeedback.replaceChildren(message("Deleting record…"));
              context.run(Effect.result(request(`${api}/zones/${encodeURIComponent(apex)}/records/${encodeURIComponent(recId)}`, "DELETE")), delRes => {
                if (delRes._tag === "Failure") recordFeedback.replaceChildren(message(delRes.failure.message, true));
                else {
                  recordFeedback.replaceChildren(message("Record deleted."));
                  loadRecords();
                }
              });
            }, { class: "danger" })) : undefined;
          return dataRow(label(rec.name), subtitle, actions);
        }));
      });
    };

    const filterRow = node("div", { class: "actions" }, filterType, filterName, button("Refresh records", loadRecords));
    filterType.addEventListener("change", loadRecords);

    const recordForm = node("form", { class: "form", "data-dns-record-form": apex },
      node("label", {}, node("span", {}, "Type"), typeSelect),
      node("label", {}, node("span", {}, "Name (@, subdomain, or FQDN)"), recName),
      node("label", {}, node("span", {}, "Content"), recContent),
      node("label", {}, node("span", {}, "TTL (seconds)"), recTtl),
      node("label", {}, node("span", {}, "Priority (MX/SRV)"), recPrio),
      node("div", { class: "actions" }, submitBtn, cancelEditBtn));
    recordForm.addEventListener("submit", event => {
      event.preventDefault();
      const ttl = Number(recTtl.value || "300");
      const prioRaw = recPrio.value.trim();
      const payload = {
        name: recName.value.trim(),
        type: typeSelect.value,
        content: recContent.value.trim(),
        ...(Number.isInteger(ttl) ? { ttl } : {}),
        ...(prioRaw !== "" && Number.isInteger(Number(prioRaw)) ? { priority: Number(prioRaw) } : {}),
      };
      const targetUrl = editingId
        ? `${api}/zones/${encodeURIComponent(apex)}/records/${encodeURIComponent(editingId)}`
        : `${api}/zones/${encodeURIComponent(apex)}/records`;
      const method = editingId ? "PUT" : "POST";
      recordFeedback.replaceChildren(message(editingId ? "Saving record…" : "Creating record…"));
      context.run(Effect.result(request(targetUrl, method, payload)), res => {
        if (res._tag === "Failure") {
          recordFeedback.replaceChildren(message(res.failure.message, true));
          return;
        }
        recordFeedback.replaceChildren(message(editingId ? "Record updated." : "Record created."));
        editingId = undefined;
        submitBtn.textContent = "Add record";
        cancelEditBtn.hidden = true;
        recName.value = "";
        recContent.value = "";
        recPrio.value = "";
        loadRecords();
      });
    });

    zoneRecordsCard = card(`DNS records · ${apex}`,
      node("p", { class: "muted" }, "Inspect, add, edit, and delete DNS records directly in your connected DNS provider."),
      filterRow,
      recordFeedback,
      recordsList,
      manage ? recordForm : undefined);
    loadRecords();
  }

  let policyCard: HTMLElement | undefined;
  if (policy) {
    const allowHosted = node("input", { type: "checkbox", name: "allowHostedSubdomains", ...(policy.allowHostedSubdomains !== false ? { checked: "" } : {}) });
    const autoAssign = node("input", { type: "checkbox", name: "autoAssignDefaultSubdomain", ...(policy.autoAssignDefaultSubdomain !== false ? { checked: "" } : {}) });
    const allowCustom = node("input", { type: "checkbox", name: "allowCustomDomains", ...(policy.allowCustomDomains !== false ? { checked: "" } : {}) });
    const allowByoDns = node("input", { type: "checkbox", name: "allowProjectDnsProviders", ...(policy.allowProjectDnsProviders !== false ? { checked: "" } : {}) });
    const allowReg = node("input", { type: "checkbox", name: "allowProjectRegistrar", ...(policy.allowProjectRegistrar === true ? { checked: "" } : {}) });
    const markup = node("input", { name: "resaleMarkupPercent", type: "number", min: "0", max: "200", step: "0.5", value: String(policy.resaleMarkupPercent ?? 0) });
    const form = node("form", { class: "form", "data-dns-policy": "" },
      node("label", { class: "checkbox" }, allowHosted, node("span", {}, "Allow Projects to claim hosted subdomains on adopted Platform zones")),
      node("label", { class: "checkbox" }, autoAssign, node("span", {}, "Auto-assign default <project>.<apex> subdomain when a Project is created")),
      node("label", { class: "checkbox" }, allowCustom, node("span", {}, "Allow Projects to connect their own custom external domains")),
      node("label", { class: "checkbox" }, allowByoDns, node("span", {}, "Allow Projects to connect their own DNS provider credentials (BYO DNS)")),
      node("label", { class: "checkbox" }, allowReg, node("span", {}, "Enable Project-level registrar requests (hosting / resale mode)")),
      node("label", {}, node("span", {}, "Registrar resale markup (%)"), markup),
      manage ? node("div", { class: "actions" }, node("button", { type: "submit", class: "primary" }, "Save domain policy")) : undefined);
    form.addEventListener("submit", event => {
      event.preventDefault();
      act(request(`${api}/policy`, "PUT", {
        allowHostedSubdomains: allowHosted.checked,
        autoAssignDefaultSubdomain: autoAssign.checked,
        allowCustomDomains: allowCustom.checked,
        allowProjectDnsProviders: allowByoDns.checked,
        allowProjectRegistrar: allowReg.checked,
        resaleMarkupPercent: Number(markup.value || "0"),
        ...(typeof policy.revision === "number" ? { expectedRevision: policy.revision } : {}),
      }), "Domain policy saved.");
    });
    policyCard = card("Domain & Hosting Policy",
      node("p", { class: "muted" }, "Control whether Projects receive automatic subdomains, bring custom domains, connect their own DNS providers, or use registrar resale."),
      form);
  }

  return [
    feedback,
    ...connectedCards,
    rowsCard("Adopted zones", ...(zoneRows.length ? zoneRows : [dataRow("No zones adopted", "Connect a provider, then choose a zone for automatic records and wildcard certificates.")])),
    zoneDetail,
    zoneRecordsCard,
    connectNewCard ?? (!providers.length ? card("DNS providers", empty("No DNS providers", "This installation has no DNS provider driver.")) : undefined),
    policyCard,
  ].filter((entry): entry is HTMLElement => entry !== undefined);
});
