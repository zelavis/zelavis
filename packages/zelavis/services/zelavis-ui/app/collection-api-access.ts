import { Effect } from "effect";
import type { StoredCollectionSchema } from "zelavis/db/schema";
import { ApiError, object, request } from "./api.ts";
import { node } from "./dom.ts";
import { nextSchemaVersion, schemaMetadata, schemaVersions } from "./schema-model.ts";

type Exposure = NonNullable<StoredCollectionSchema["interfaces"]>;

const interfaces = [
  ["rest", "REST"],
  ["rpc", "HTTP query and action routes"],
  ["graphql", "GraphQL (queries, mutations & subscriptions)"],
  ["soap", "SOAP 1.1 / 1.2 & WSDL"],
  ["jsonrpc", "JSON-RPC 2.0 & OpenRPC"],
  ["odata", "OData v4"],
  ["connect", "gRPC / Connect (.proto)"],
  ["mcp", "MCP tools"],
  ["openapi", "OpenAPI description"],
  ["typescript", "TypeScript declarations"],
] as const;

export function saveCollectionApiAccess(
  endpoint: string,
  tenant: string,
  source: StoredCollectionSchema,
  exposure: Exposure,
) {
  return Effect.gen(function* () {
    const query = new URLSearchParams({ tenantId: tenant });
    const result = object(yield* request(`${endpoint}?${query}`));
    const schemas = yield* Effect.try({
      try: () => schemaVersions(JSON.stringify(result.schemas)),
      catch: (cause) => new ApiError({ message: String(cause) }),
    });
    const active = schemas.find((schema) => schema.active);
    if (!active || active.version !== source.version) {
      return yield* new ApiError({ message: "The active schema changed. Refresh before saving API & Access." });
    }
    const version = nextSchemaVersion(schemas);
    yield* request(endpoint, "POST", {
      tenantId: tenant, version, activate: true, fields: active.fields,
      ...schemaMetadata(active), interfaces: exposure,
    });
    return version;
  });
}

/** Collection-wide access to generated App operations, saved through schema version activation. */
export function collectionApiAccess(options: {
  tenant: string;
  save(source: StoredCollectionSchema, exposure: Exposure): void;
}) {
  const section = node("section", { class: "k-card", "aria-label": "API & Access" });
  let activeVersion: number | undefined;
  let showPolicy: boolean | undefined;
  let fieldset: HTMLFieldSetElement | undefined;
  return {
    element: section,
    update(schema: StoredCollectionSchema | undefined, busy: boolean) {
      if (fieldset) fieldset.disabled = busy;
      if (activeVersion === schema?.version && showPolicy === Boolean(schema)) return;
      activeVersion = schema?.version;
      showPolicy = Boolean(schema);
      section.replaceChildren(node("h2", {}, "API & Access"));
      if (!schema) {
        fieldset = undefined;
        section.append(node("p", { class: "muted" }, "Activate a collection schema to configure its generated App interfaces."));
        return;
      }

      const exposure = schema.interfaces ?? {};
      const permissions = exposure.permissions?.length ? exposure.permissions.join(", ") : undefined;
      const otherTenant = options.tenant !== "zelavis-app";
      const check = (title: string, checked: boolean) => {
        const input = node("input", { type: "checkbox" });
        input.checked = checked;
        return { input, label: node("label", { class: "checkbox-field" }, input, title) };
      };
      const enabled = check("Generate App interfaces", exposure.enabled !== false);
      const limits = interfaces.map(([id, title]) => ({ id, ...check(title, exposure.lenses?.[id] !== false) }));
      const publicRead = check(
        otherTenant ? "Allow reads without a database permission" : "Allow public reads of all records and fields",
        exposure.publicRead === true,
      );
      const submit = node("button", { type: "submit", class: "primary" }, "Save API & Access");
      const form = node("form", { class: "form" });
      fieldset = node("fieldset", { class: "form" },
        node("legend", {}, "Generated App interfaces"),
        enabled.label, ...limits.map(({ label }) => label),
        node("p", { class: "muted" }, "The SDK and CLI call the generated HTTP routes. These controls affect App capabilities. Generic Database access keeps its own permissions."),
        node("h3", {}, "Data access"),
        node("p", {}, `Protected reads require ${permissions ?? "database.read"}. Writes require ${permissions ?? "database.write"}.`),
        ...(!otherTenant || exposure.publicRead === true ? [publicRead.label] : []),
        node("p", { class: "muted" }, "Access applies to the entire collection. Saving activates a new schema version."),
        submit,
      );
      fieldset.disabled = busy;
      form.append(fieldset);
      section.append(form);
      const synchronize = () => {
        for (const { input } of limits) input.disabled = !enabled.input.checked;
        publicRead.input.disabled = !enabled.input.checked || (otherTenant && !publicRead.input.checked);
        submit.disabled = enabled.input.checked === (exposure.enabled !== false) &&
          publicRead.input.checked === (exposure.publicRead === true) &&
          limits.every(({ id, input }) => input.checked === (exposure.lenses?.[id] !== false));
      };
      synchronize();
      form.addEventListener("change", synchronize);
      form.addEventListener("submit", (event) => {
        event.preventDefault();
        if (submit.disabled || fieldset?.disabled) return;
        if (enabled.input.checked && publicRead.input.checked) {
          const audience = otherTenant ? "callers in this Tenant without database read permission" : "anonymous readers";
          if (!window.confirm(`Allow ${audience} to see all records and fields through the enabled App interfaces?`)) return;
        }
        options.save(schema, {
          ...exposure,
          enabled: enabled.input.checked,
          publicRead: publicRead.input.checked,
          lenses: { ...exposure.lenses, ...Object.fromEntries(limits.map(({ id, input }) => [id, input.checked])) },
        });
      });
    },
  };
}
