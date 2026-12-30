import { Schema } from "effect";

export const DomainSchema = Schema.Struct({
  hostname: Schema.String,
  tlsMode: Schema.Literals(["external", "managed"]),
  dns: Schema.Literals(["manual", "automatic"]),
  state: Schema.Literals(["pending_dns", "verified", "publishing", "active", "removing"]),
  revision: Schema.Natural,
  defaultSubdomain: Schema.optionalKey(Schema.Boolean),
  publicUrl: Schema.optionalKey(Schema.String),
  challenge: Schema.optionalKey(Schema.Struct({ name: Schema.String, value: Schema.String, expiresAt: Schema.String })),
  issue: Schema.optionalKey(Schema.Literals(["dns_pending", "dns_unavailable", "edge_unavailable", "certificate_pending", "publication_pending"])),
});

export type ProjectDomain = typeof DomainSchema.Type;

export const DOMAIN_LABELS = {
  pending_dns: "Awaiting DNS proof",
  verified: "DNS verified",
  publishing: "Publishing",
  active: "Active",
  removing: "Withdrawing",
} as const;

export const DOMAIN_ISSUES = {
  dns_pending: "Create the TXT record, then verify.",
  dns_unavailable: "DNS verification is temporarily unavailable.",
  edge_unavailable: "Ingress for this TLS mode is unavailable. Ask the server operator to configure it.",
  certificate_pending: "HTTPS issuance is pending. Check that DNS points at the ingress before retrying.",
  publication_pending: "Waiting for ingress to confirm the change.",
} as const;

export function activeProjectDomainUrl(domain: ProjectDomain): string | undefined {
  return domain.state === "active" && domain.publicUrl === `https://${domain.hostname}/` ? domain.publicUrl : undefined;
}
