import { Effect } from "effect";
import { array, label, object, request } from "./api.ts";
import { button, empty, message, node } from "./dom.ts";
import { dropdown } from "./dropdown.ts";
import { badge, card, dataRow } from "./page-kit.ts";
import { renderProviderGuide } from "./provider-guide.ts";

const RECORD_TYPES = ["A", "AAAA", "CNAME", "TXT", "MX", "SRV", "CAA", "NS"] as const;

/**
 * Mounts a Project-scoped BYO DNS Provider & Zone Record Editor inside `Project → Domains`.
 * Uses `/runtime/projects/:projectId/domains/dns/*` with credentials encrypted strictly per-Project.
 */
export function mountProjectDnsPanel(
  container: HTMLElement,
  options: { readonly apiPath: string; readonly manage: boolean; readonly signal: AbortSignal },
): void {
  const { apiPath, manage, signal } = options;
  const dnsApi = `${apiPath}/dns`;
  let selectedProvider = "";
  let connectProvider = "";
  let selectedZone = "";
  let editingRecordId: string | undefined;

  const run = <A>(effect: Effect.Effect<A, Error>, onDone: (result: ReturnType<typeof Effect.result<A, Error>> extends Effect.Effect<infer R> ? R : never) => void) => {
    Effect.runFork(Effect.result(effect).pipe(Effect.tap(res => Effect.sync(() => {
      if (!signal.aborted) onDone(res as never);
    }))), { signal });
  };

  const feedback = node("div", { "aria-live": "polite", "data-project-dns-feedback": "" });
  const body = node("div", { "data-project-dns-body": "" });
  container.replaceChildren(feedback, body);

  const render = () => {
    body.replaceChildren(message("Loading Project DNS providers…"));
    run(Effect.all([request(`${dnsApi}/providers`), request(`${dnsApi}/zones`)], { concurrency: 2 }), (res) => {
      if (res._tag === "Failure") {
        body.replaceChildren();
        return;
      }
      const provResp = object(res.success[0]);
      const zonesResp = object(res.success[1]);
      const enabled = provResp.enabled !== false;
      const providers = array(provResp.providers).map(object);
      const zones = array(zonesResp.zones).map(object);
      if (!enabled && zones.length === 0) {
        body.replaceChildren(card("Bring Your Own DNS",
          node("p", { class: "muted" }, "Project-level DNS provider connections are currently disabled by the server operator's Domain Policy.")));
        return;
      }

      const nodes: HTMLElement[] = [];

      const buildForm = (prov: Record<string, unknown>, connected: boolean) => {
        const name = label(prov.name);
        const title = label(prov.title);
        const fields = array(prov.credentials).map(object).map((field) => {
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
        const form = node("form", { class: "form", "data-project-dns-connect": name },
          ...fields.map((f) => f.element),
          node("div", { class: "actions" },
            node("button", { type: "submit", class: "primary" }, connected ? `Update ${title}` : `Connect ${title}`)));
        form.addEventListener("submit", (event) => {
          event.preventDefault();
          const credentials = Object.fromEntries(fields.map((f) => [f.name, f.input.value]));
          feedback.replaceChildren(message(`Connecting ${title}…`));
          run(request(`${dnsApi}/connections/${encodeURIComponent(name)}`, "PUT", {
            credentials,
            ...(typeof prov.revision === "number" ? { expectedRevision: prov.revision } : {}),
          }), (connRes) => {
            if (connRes._tag === "Failure") feedback.replaceChildren(message(connRes.failure.message, true));
            else { feedback.replaceChildren(message(`${title} connected for this Project.`)); selectedProvider = name; render(); }
          });
        });
        return form;
      };

      const connectedProvs = providers.filter((p) => p.connected === true);
      const unconnectedProvs = providers.filter((p) => p.connected !== true);

      for (const prov of connectedProvs) {
        const name = label(prov.name);
        const title = label(prov.title);
        nodes.push(card(`${title} (Project DNS)`,
          node("div", { class: "actions" }, badge("connected"),
            node("span", { class: "muted" }, prov.source === "plugin" ? `Plugin ${label(prov.plugin)}` : "Built in")),
          manage && enabled ? node("div", { class: "actions" },
            button(selectedProvider === name ? "Linking zone…" : "Link zone", () => { selectedProvider = selectedProvider === name ? "" : name; selectedZone = ""; render(); }, { class: "primary" }),
            button("Disconnect", () => {
              if (!window.confirm(`Disconnect ${title} from this Project? Unlink its zones first.`)) return;
              feedback.replaceChildren(message("Disconnecting…"));
              run(request(`${dnsApi}/connections/${encodeURIComponent(name)}`, "DELETE"), (delRes) => {
                if (delRes._tag === "Failure") feedback.replaceChildren(message(delRes.failure.message, true));
                else { feedback.replaceChildren(message(`${title} disconnected.`)); render(); }
              });
            }, { class: "danger" })) : undefined,
          manage && enabled ? node("details", { class: "provider-guide" },
            node("summary", {}, `Update ${title} credentials`),
            node("div", { class: "provider-guide-body" }, renderProviderGuide(prov), buildForm(prov, true))) : undefined));
      }

      // Link a zone from the selected connected provider (immediately below connected providers!)
      const activeProv = providers.find((p) => label(p.name) === selectedProvider && p.connected === true);
      if (manage && enabled && activeProv) {
        const adoptBox = card(`Link a ${label(activeProv.title)} zone`, message("Loading zones…"));
        nodes.push(adoptBox);
        run(request(`${dnsApi}/connections/${encodeURIComponent(selectedProvider)}/zones`), (zRes) => {
          if (zRes._tag === "Failure") {
            adoptBox.replaceChildren(node("h2", {}, `Link a ${label(activeProv.title)} zone`), message(zRes.failure.message, true));
            return;
          }
          const pZones = array(object(zRes.success).zones).map(object);
          if (!pZones.length) {
            adoptBox.replaceChildren(node("h2", {}, `Link a ${label(activeProv.title)} zone`), empty("No zones found", "Check that your token grants read/edit access to at least one zone."));
            return;
          }
          const sel = dropdown({ label: "Provider zone", value: label(pZones[0]!.id) },
            pZones.map((z) => ({ value: label(z.id), label: label(z.apex) })));
          const apexInput = node("input", { value: label(pZones[0]!.apex), required: "", spellcheck: "false", autocapitalize: "none" });
          sel.addEventListener("change", () => {
            const match = pZones.find((z) => label(z.id) === sel.value);
            if (match) apexInput.value = label(match.apex);
          });
          const form = node("form", { class: "form" },
            node("label", {}, node("span", {}, "Provider zone"), sel),
            node("label", {}, node("span", {}, "Zone apex"), apexInput),
            node("div", { class: "actions" },
              node("button", { type: "submit", class: "primary" }, "Link zone"),
              button("Cancel", () => { selectedProvider = ""; render(); })));
          form.addEventListener("submit", (event) => {
            event.preventDefault();
            const target = apexInput.value.trim().toLowerCase();
            feedback.replaceChildren(message(`Linking ${target}…`));
            run(request(`${dnsApi}/zones/${encodeURIComponent(target)}`, "PUT", { provider: selectedProvider, zoneId: sel.value }), (linkRes) => {
              if (linkRes._tag === "Failure") feedback.replaceChildren(message(linkRes.failure.message, true));
              else {
                feedback.replaceChildren(message(`Linked ${target} to this Project.`));
                selectedProvider = "";
                selectedZone = target;
                render();
              }
            });
          });
          adoptBox.replaceChildren(node("h2", {}, `Link a ${label(activeProv.title)} zone`), form);
        });
      }

      if (manage && enabled && unconnectedProvs.length > 0) {
        const picked = unconnectedProvs.find((p) => label(p.name) === connectProvider) ?? unconnectedProvs[0]!;
        const picker = dropdown(
          { label: "DNS provider", value: label(picked.name) },
          unconnectedProvs.map((p) => ({ value: label(p.name), label: label(p.title) })),
        );
        picker.addEventListener("change", () => { connectProvider = picker.value; render(); });
        nodes.push(card(connectedProvs.length > 0 ? "Connect another Project DNS provider" : "Bring Your Own DNS Provider",
          node("p", { class: "muted" }, "Connect your own DNS account strictly for this Project to edit records and auto-publish TXT verification challenges."),
          node("label", {}, node("span", {}, "Provider"), picker),
          node("p", { class: "muted" }, label(picked.tokenGuidance)),
          renderProviderGuide(picked),
          buildForm(picked, false)));
      }

      // Linked zones inventory + record editor
      if (zones.length) {
        nodes.push(card("Linked Project DNS Zones",
          ...zones.map((z) => {
            const apex = label(z.apex);
            return dataRow(apex, `${label(z.provider)} · zone ${label(z.zoneId)}`,
              node("div", { class: "actions" },
                button(selectedZone === apex ? "Editing records" : "Manage records", () => { selectedZone = apex; editingRecordId = undefined; render(); }),
                manage ? button("Unlink", () => {
                  if (!window.confirm(`Unlink ${apex} from this Project?`)) return;
                  run(request(`${dnsApi}/zones/${encodeURIComponent(apex)}`, "DELETE"), (delRes) => {
                    if (delRes._tag === "Failure") feedback.replaceChildren(message(delRes.failure.message, true));
                    else { if (selectedZone === apex) selectedZone = ""; feedback.replaceChildren(message(`${apex} unlinked.`)); render(); }
                  });
                }, { class: "danger" }) : undefined));
          })));
      }

      const activeZone = zones.find((z) => label(z.apex) === selectedZone);
      if (activeZone) {
        const apex = label(activeZone.apex);
        const listEl = node("div", { class: "k-list" }, message("Loading records…"));
        const typeSelect = dropdown({ label: "Type", value: "A" }, RECORD_TYPES.map((t) => ({ value: t, label: t })));
        const nameInput = node("input", { placeholder: "@ or app", required: "", spellcheck: "false", autocapitalize: "none" });
        const contentInput = node("input", { placeholder: "203.0.113.7", required: "", spellcheck: "false" });
        const ttlInput = node("input", { type: "number", min: "60", max: "86400", value: "300" });
        const prioInput = node("input", { type: "number", min: "0", max: "65535", placeholder: "Optional (MX/SRV)" });
        const submitBtn = node("button", { type: "submit", class: "primary" }, "Add record");
        const cancelBtn = button("Cancel edit", () => {
          editingRecordId = undefined;
          submitBtn.textContent = "Add record";
          cancelBtn.hidden = true;
          nameInput.value = "";
          contentInput.value = "";
          prioInput.value = "";
        });
        cancelBtn.hidden = true;

        const loadZoneRecords = () => {
          listEl.replaceChildren(message("Loading records…"));
          run(request(`${dnsApi}/zones/${encodeURIComponent(apex)}/records`), (rRes) => {
            if (rRes._tag === "Failure") { listEl.replaceChildren(message(rRes.failure.message, true)); return; }
            const rows = array(object(rRes.success).records).map(object);
            if (!rows.length) { listEl.replaceChildren(empty("No records", "Add your first DNS record below.")); return; }
            listEl.replaceChildren(...rows.map((r) => {
              const id = label(r.id);
              const prio = typeof r.priority === "number" ? ` · prio ${r.priority}` : "";
              return dataRow(label(r.name), `${label(r.type)} · ${label(r.content)} · TTL ${String(r.ttl ?? 300)}${prio}`,
                manage && enabled ? node("div", { class: "actions" },
                  button("Edit", () => {
                    editingRecordId = id;
                    typeSelect.value = label(r.type);
                    nameInput.value = label(r.name);
                    contentInput.value = label(r.content);
                    ttlInput.value = String(r.ttl ?? 300);
                    prioInput.value = typeof r.priority === "number" ? String(r.priority) : "";
                    submitBtn.textContent = "Save record";
                    cancelBtn.hidden = false;
                  }),
                  button("Delete", () => {
                    if (!window.confirm(`Delete ${label(r.type)} record ${label(r.name)}?`)) return;
                    run(request(`${dnsApi}/zones/${encodeURIComponent(apex)}/records/${encodeURIComponent(id)}`, "DELETE"), (delRes) => {
                      if (delRes._tag === "Failure") feedback.replaceChildren(message(delRes.failure.message, true));
                      else { feedback.replaceChildren(message("Record deleted.")); loadZoneRecords(); }
                    });
                  }, { class: "danger" })) : undefined);
            }));
          });
        };

        const recForm = node("form", { class: "form" },
          node("label", {}, node("span", {}, "Type"), typeSelect),
          node("label", {}, node("span", {}, "Name (@, subdomain, or FQDN)"), nameInput),
          node("label", {}, node("span", {}, "Content"), contentInput),
          node("label", {}, node("span", {}, "TTL (seconds)"), ttlInput),
          node("label", {}, node("span", {}, "Priority (MX/SRV)"), prioInput),
          node("div", { class: "actions" }, submitBtn, cancelBtn));
        recForm.addEventListener("submit", (event) => {
          event.preventDefault();
          const ttl = Number(ttlInput.value || "300");
          const prio = prioInput.value.trim();
          const payload = {
            name: nameInput.value.trim(),
            type: typeSelect.value,
            content: contentInput.value.trim(),
            ...(Number.isInteger(ttl) ? { ttl } : {}),
            ...(prio !== "" && Number.isInteger(Number(prio)) ? { priority: Number(prio) } : {}),
          };
          const url = editingRecordId
            ? `${dnsApi}/zones/${encodeURIComponent(apex)}/records/${encodeURIComponent(editingRecordId)}`
            : `${dnsApi}/zones/${encodeURIComponent(apex)}/records`;
          run(request(url, editingRecordId ? "PUT" : "POST", payload), (saveRes) => {
            if (saveRes._tag === "Failure") feedback.replaceChildren(message(saveRes.failure.message, true));
            else {
              feedback.replaceChildren(message(editingRecordId ? "Record updated." : "Record created."));
              editingRecordId = undefined;
              submitBtn.textContent = "Add record";
              cancelBtn.hidden = true;
              nameInput.value = "";
              contentInput.value = "";
              prioInput.value = "";
              loadZoneRecords();
            }
          });
        });
        nodes.push(card(`DNS Records · ${apex}`, listEl, manage && enabled ? recForm : undefined));
        loadZoneRecords();
      }

      body.replaceChildren(...nodes);
    });
  };

  render();
}
