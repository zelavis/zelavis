import { readFile, writeFile } from "node:fs/promises";
import { Effect } from "effect";
import type { EngineName } from "../db/storage-engine.js";
import { integration, integrationValue, present } from "../core/runtime/effect-boundary.js";
import { decodeSetRegistrationSettingsInput } from "../auth/registration/policy.js";
import { decodeSetAccountAccessInput } from "../auth/access/access.js";
import { decodeRoleDefinitionInput } from "../auth/roles/catalogue.js";
import { decodeEmailSettingsInput } from "../app/email/contracts.js";
import { normalizeProjectUpdatePolicy, type ZelavisProjectRecord } from "../project.js";
import { normalizeFirecrackerMigrationPolicy } from "../isolation/firecracker/migration-policy.js";
import { createZelavisClient, type CreateInvitationInput, type ZelavisTenantBackup, type ZelavisTenantRestoreMode } from "../sdk/fetch.js";

const usage =
  "zelavis projects <list|recipes|versions|setup|setup-audit|registration-settings|set-registration-settings|auth-method-settings|set-auth-method-settings|passkey-settings|set-passkey-settings|oauth-connections|configure-oauth-connection|remove-oauth-connection|mfa-policy|set-mfa-policy|rotate-auth-keys|email-settings|set-email-settings|send-test-email|email-deliveries|invitations|invite|resend-invitation|revoke-invitation|set-account-access|roles|create-role|update-role|delete-role|domains|hosted-zones|add-domain|verify-domain|remove-domain|assign-default-domain|auto-publish-domain-challenge|dns-providers|dns-connect|dns-disconnect|dns-provider-zones|dns-zones|dns-adopt-zone|dns-release-zone|dns-records|dns-create-record|dns-update-record|dns-delete-record|get|create|clone|prune-previews|rename|start|stop|restart|upgrade|switch-version|retained-data|remove-retained-data|logs|remove|tenants|system-views|create-tenant|delete-tenant|branch-tenant|merge-branch|recovery-window|workflows|backup-schedules|create-backup-schedule|delete-backup-schedule|run-backup|backup-runs|verify-backup|restore-backup|drill-backup|storage|export-tenant|export-stream|images|create-image|delete-image|verify-image|prune-images|restore-tenant|firecracker-migration|set-firecracker-migration> [id|name] [new-name] [--id ID] [--recipe NAME] [--engine-version EXACT] [--method ID] [--software-version V] [--branch NAME] [--ttl-ms N] [--expires-at ISO] [--mask JSON] [--no-media] [--no-pause-workloads] [--no-start] [--restart] [--async] [--reveal] [--install-host-packages] [--tenant ID] [--table NAME] [--confirm ID] [--to ID] [--view NAME] [--limit N] [--after CURSOR] [--cursor C] [--output FILE] [--file BACKUP.json] [--into empty|purge|merge] [--outbox leave|copy] [--as-of CURSOR|--as-of-time ISO] [--dry-run] [--resolve JSON] [--data JSON] [--recovery-key KEY] [--schedule NAME] [--durability crash|power] [--until-consistent] [--storage sqlite|rocksdb] [--keep N] [--tls external|managed] [--dns manual|automatic] [--revision N] [--url URL] [--token TOKEN] [--json]";

/**
 * A backup file read back, checked only for being one.
 *
 * The restore checks the format, the Tenant and every identifier itself; this
 * is so that a wrong file fails here with its name rather than as a request.
 */
const readBackup = (text: string, file: string): ZelavisTenantBackup => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(`${file} is not JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  const candidate = parsed as { readonly tenantId?: unknown; readonly events?: unknown; readonly parts?: unknown } | null;
  if (typeof candidate !== "object" || candidate === null || Array.isArray(candidate)
    || typeof candidate.tenantId !== "string" || (!Array.isArray(candidate.events) && !Array.isArray(candidate.parts))) {
    throw new Error(`${file} is not a Tenant backup.`);
  }
  return candidate as ZelavisTenantBackup;
};

/**
 * `zelavis projects` — the Project routes through the JS SDK client.
 *
 * Commands call `client.projects.*` rather than their own requests, so the CLI
 * cannot drift from the SDK's contract. `--json` prints the SDK result as-is;
 * failures are reported by `runCli` with the HTTP status and body.
 */
const projectsCommand = Effect.fn("ProjectsCLI.command")(function* (args: readonly string[]) {
  const positional: string[] = [];
  let url = "http://localhost:3000/zelavis";
  let token: string | undefined;
  let id: string | undefined;
  let recipe: string | undefined;
  let engineVersion: string | undefined;
  let method: string | undefined;
  let softwareVersion: string | undefined;
  let start = true;
  let installHostPackages = false;
  let restart = false;
  let asyncMode = false;
  let reveal = false;
  let tenant: string | undefined;
  let table: string | undefined;
  let confirm: string | undefined;
  let view: string | undefined;
  let limit: number | undefined;
  let after: string | undefined;
  let cursor: string | undefined;
  let output: string | undefined;
  let file: string | undefined;
  let into: string | undefined;
  let to: string | undefined;
  let outbox: string | undefined;
  let storage: string | undefined;
  let keep: number | undefined;
  let asOf: string | undefined;
  let dryRun = false;
  let durability: string | undefined;
  let data: string | undefined;
  let recoveryKey: string | undefined;
  let scheduleFilter: string | undefined;
  let resolve: string | undefined;
  let asOfTime: string | undefined;
  let untilConsistent = false;
  let tls: string | undefined;
  let dnsMode: "manual" | "automatic" | undefined;
  let revision: number | undefined;
  let branch: string | undefined;
  let ttlMs: number | undefined;
  let expiresAt: string | undefined;
  let maskJson: string | undefined;
  let includeMedia: boolean | undefined;
  let pauseWorkloads: boolean | undefined;
  let json = false;

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index]!;
    if (arg === "--json") { json = true; continue; }
    if (arg === "--install-host-packages") { installHostPackages = true; continue; }
    if (arg === "--no-start") { start = false; continue; }
    if (arg === "--no-media") { includeMedia = false; continue; }
    if (arg === "--no-pause-workloads") { pauseWorkloads = false; continue; }
    if (arg === "--restart") { restart = true; continue; }
    if (arg === "--async") { asyncMode = true; continue; }
    if (arg === "--reveal") { reveal = true; continue; }
    if (arg === "--until-consistent") { untilConsistent = true; continue; }
    if (arg === "--dry-run") { dryRun = true; continue; }
    if (arg === "--help" || arg === "-h") {
      console.log(usage);
      return;
    }
    if (!arg.startsWith("-")) { positional.push(arg); continue; }
    const separator = arg.indexOf("=");
    const flag = separator === -1 ? arg : arg.slice(0, separator);
    if (!["--url", "--token", "--id", "--recipe", "--engine-version", "--method", "--software-version", "--branch", "--ttl-ms", "--expires-at", "--mask", "--tenant", "--table", "--confirm", "--view", "--limit", "--after", "--cursor", "--output", "--file", "--into", "--to", "--outbox", "--storage", "--keep", "--as-of", "--as-of-time", "--resolve", "--data", "--recovery-key", "--schedule", "--durability", "--tls", "--dns", "--revision"].includes(flag)) {
      throw new Error(`Unknown projects option "${arg}".`);
    }
    const value = separator === -1 ? args[++index] : arg.slice(separator + 1);
    if (!value) throw new Error(`${flag} requires a value.`);
    if (flag === "--branch") branch = value;
    if (flag === "--expires-at") expiresAt = value;
    if (flag === "--mask") maskJson = value;
    if (flag === "--ttl-ms") {
      ttlMs = Number(value);
      if (!Number.isSafeInteger(ttlMs) || ttlMs < 1_000) throw new Error("--ttl-ms requires an integer >= 1000.");
    }
    if (flag === "--tls") tls = value;
    if (flag === "--dns") {
      if (value !== "manual" && value !== "automatic") throw new Error("--dns requires manual or automatic.");
      dnsMode = value;
    }
    if (flag === "--revision") {
      revision = /^\d{1,16}$/.test(value) ? Number(value) : NaN;
      if (!Number.isSafeInteger(revision)) throw new Error("--revision requires a nonnegative safe integer.");
    }
    if (flag === "--url") url = value;
    if (flag === "--token") token = value;
    if (flag === "--id") id = value;
    if (flag === "--recipe") recipe = value;
    if (flag === "--engine-version") engineVersion = value;
    if (flag === "--method") method = value;
    if (flag === "--software-version") softwareVersion = value;
    if (flag === "--tenant") tenant = value;
    if (flag === "--table") table = value;
    if (flag === "--confirm") confirm = value;
    if (flag === "--view") view = value;
    if (flag === "--after") after = value;
    if (flag === "--cursor") cursor = value;
    if (flag === "--limit") {
      limit = Number(value);
      if (!Number.isSafeInteger(limit) || limit < 1) throw new Error("--limit requires a positive integer.");
    }
    if (flag === "--output") output = value;
    if (flag === "--file") file = value;
    if (flag === "--into") into = value;
    if (flag === "--to") to = value;
    if (flag === "--outbox") outbox = value;
    if (flag === "--storage") storage = value;
    if (flag === "--as-of") asOf = value;
    if (flag === "--resolve") resolve = value;
    if (flag === "--data") data = value;
    if (flag === "--durability") durability = value;
    if (flag === "--recovery-key") recoveryKey = value;
    if (flag === "--schedule") scheduleFilter = value;
    if (flag === "--as-of-time") asOfTime = value;
    if (flag === "--keep") {
      keep = Number(value);
      if (!Number.isSafeInteger(keep) || keep < 1) throw new Error("--keep requires a positive integer.");
    }
  }

  const [action, target, ...rest] = positional;
  if (!action) {
    console.log(usage);
    return;
  }
  const extra = ["verify-backup", "restore-backup", "drill-backup", "dns-update-record", "dns-delete-record"].includes(action) ? 2
    : ["clone", "rename", "resend-invitation", "revoke-invitation", "set-account-access", "update-role", "delete-role", "send-test-email", "create-image", "delete-image", "verify-image", "delete-backup-schedule", "run-backup", "remove-retained-data", "add-domain", "verify-domain", "remove-domain", "auto-publish-domain-challenge", "dns-connect", "dns-disconnect", "dns-provider-zones", "dns-adopt-zone", "dns-release-zone", "dns-records", "dns-create-record"].includes(action) ? 1 : 0;
  if (rest.length > extra) throw new Error(`Unexpected argument "${rest[extra]}". ${usage}`);
  if (tls !== undefined && action !== "add-domain") throw new Error("--tls is only supported by projects add-domain.");
  if (dnsMode !== undefined && action !== "add-domain") throw new Error("--dns is only supported by projects add-domain.");
  if (revision !== undefined && action !== "verify-domain" && action !== "remove-domain" && action !== "delete-role") {
    throw new Error("--revision is only supported by projects verify-domain, remove-domain and delete-role.");
  }
  if (storage !== undefined && action !== "create-image") throw new Error("--storage is only supported by projects create-image.");
  if (reveal && action !== "setup") throw new Error("--reveal is only supported by projects setup.");
  if (restart && action !== "upgrade") throw new Error("--restart is only supported by projects upgrade.");
  if (asyncMode && action !== "upgrade") throw new Error("--async is only supported by projects upgrade.");
  if (installHostPackages && action !== "create") throw new Error("--install-host-packages is only supported by projects create.");
  if ((method || softwareVersion) && action !== "create") throw new Error("--method and --software-version are only supported by projects create.");
  if (engineVersion && !["create", "upgrade", "switch-version"].includes(action)) throw new Error("--engine-version is only supported by create, upgrade and switch-version.");
  if (tenant && !["create-tenant", "delete-tenant", "branch-tenant", "merge-branch", "recovery-window", "export-tenant", "export-stream", "restore-tenant", "system-views"].includes(action)) throw new Error("--tenant is only supported by projects create-tenant, delete-tenant, branch-tenant, merge-branch, recovery-window, export-tenant, export-stream, restore-tenant and system-views.");
  if (untilConsistent && action !== "export-stream") throw new Error("--until-consistent is only supported by projects export-stream.");
  if (action === "export-stream" && !tenant) throw new Error("projects export-stream requires --tenant <id>.");
  if (to !== undefined && action !== "branch-tenant" && action !== "merge-branch") throw new Error("--to is only supported by projects branch-tenant and merge-branch.");
  if (outbox !== undefined && action !== "branch-tenant") throw new Error("--outbox is only supported by projects branch-tenant.");
  if (outbox !== undefined && outbox !== "leave" && outbox !== "copy") throw new Error("--outbox is leave or copy.");
  if (view !== undefined && action !== "system-views") throw new Error("--view is only supported by projects system-views.");
  if ((limit !== undefined || after !== undefined) && !["system-views", "export-stream", "workflows", "email-deliveries", "invitations"].includes(action)) throw new Error("--limit and --after are only supported by projects system-views, export-stream, workflows, email-deliveries and invitations.");
  if ((limit !== undefined || after !== undefined) && action === "system-views" && view === undefined) throw new Error("--limit and --after page one view; name it with --view.");
  if (after !== undefined && untilConsistent) throw new Error("--until-consistent starts an export; it takes no --after.");
  if (confirm !== undefined && !["delete-tenant", "delete-image", "delete-backup-schedule"].includes(action)) throw new Error("--confirm is only supported by projects delete-tenant, delete-image and delete-backup-schedule.");
  if (durability !== undefined && action !== "storage") throw new Error("--durability is only supported by projects storage.");
  const dataActions = ["create-backup-schedule", "set-registration-settings", "set-auth-method-settings", "set-passkey-settings", "configure-oauth-connection", "set-mfa-policy", "set-email-settings", "set-account-access", "invite", "create-role", "update-role", "set-update-policy", "set-firecracker-migration", "dns-connect", "dns-adopt-zone", "dns-create-record", "dns-update-record"];
  if (data !== undefined && !dataActions.includes(action)) throw new Error(`--data is only supported by projects ${dataActions.join(", ")}.`);
  if (cursor !== undefined && !["dns-provider-zones", "dns-records"].includes(action)) throw new Error("--cursor is only supported by projects dns-provider-zones and dns-records.");
  if (recoveryKey !== undefined && action !== "restore-backup") throw new Error("--recovery-key is only supported by projects restore-backup.");
  if (scheduleFilter !== undefined && action !== "backup-runs") throw new Error("--schedule is only supported by projects backup-runs.");
  if (keep !== undefined && action !== "prune-images") throw new Error("--keep is only supported by projects prune-images.");
  if ((dryRun || resolve !== undefined) && action !== "merge-branch") throw new Error("--dry-run and --resolve are only supported by projects merge-branch.");
  if ((asOf !== undefined || asOfTime !== undefined) && action !== "branch-tenant") throw new Error("--as-of and --as-of-time are only supported by projects branch-tenant.");
  if (table && action !== "create-tenant") throw new Error("--table is only supported by projects create-tenant.");
  if (output && !["export-tenant", "export-stream"].includes(action)) throw new Error("--output is only supported by projects export-tenant and export-stream.");
  if ((file || into) && action !== "restore-tenant") throw new Error("--file and --into are only supported by projects restore-tenant.");
  const base = new URL(url);
  const client = createZelavisClient({
    baseUrl: base.origin,
    rootPath: base.pathname,
    headers: token ? { authorization: `Bearer ${token}` } : undefined,
  });
  const requireTarget = (label: string) => {
    if (!target) throw new Error(`projects ${action} requires a Project ${label}.`);
    return target;
  };
  const print = (value: unknown, text: () => string) =>
    console.log(json ? JSON.stringify(value, null, 2) : text());
  const line = (project: ZelavisProjectRecord) =>
    `${project.id}\t${project.kind === "zelavis" ? project.engineVersion : "managed"}\t${project.runtime.status}\t${project.recipe ? `${project.recipe.name}@${project.recipe.version}` : "zelavis"}\t${project.isolationMode ?? "unassigned"}` +
    (project.recipeStatus?.state === "upgradeAvailable"
      ? `\tupgrade available: ${project.recipeStatus.version}`
      : project.recipeStatus?.state === "unavailable"
        ? "\trecipe not shipped: upgrade with --recipe"
        : "") +
    (project.isolation && project.isolation.shortfalls.length > 0
      ? `\tisolation: ${project.isolation.shortfalls.map((item) => `${item.requirement}(${item.enforcement})`).join(",")}`
      : "") +
    (project.standby
      ? `\tstandby: ${project.standby.nodeId} (${project.standby.status}${project.standby.error ? `: ${project.standby.error}` : ""})`
      : "");

  switch (action) {
    case "invitations": {
      const result = yield* integration(() => client.projects.invitations(requireTarget("id"), {
        ...(limit === undefined ? {} : { limit }), ...(after === undefined ? {} : { after }),
      }));
      print(result, () => [
        ...result.invitations.map(invitation => `${invitation.id}\t${invitation.email}\t${invitation.status}`),
        ...(result.next === undefined ? [] : [`Continue with --after ${result.next}.`]),
      ].join("\n") || "No invitations.");
      return;
    }
    case "invite": {
      const projectId = requireTarget("id");
      if (data === undefined) throw new Error("projects invite requires --data JSON.");
      const input: CreateInvitationInput = JSON.parse(data);
      const result = yield* integration(() => client.projects.invite(projectId, input));
      print(result, () => `Invitation sent to ${result.email} (${result.id}).`);
      return;
    }
    case "resend-invitation":
    case "revoke-invitation": {
      const projectId = requireTarget("id");
      const [id] = rest;
      if (!id) throw new Error(`projects ${action} requires an invitation id.`);
      const result = yield* integration(() => action === "resend-invitation"
        ? client.projects.resendInvitation(projectId, id)
        : client.projects.revokeInvitation(projectId, id));
      print(result, () => action === "resend-invitation" ? `Invitation resent to ${result.email}.` : `Invitation ${result.id} revoked.`);
      return;
    }
    case "set-account-access": {
      const projectId = requireTarget("id");
      const [accountId] = rest;
      if (!accountId || data === undefined) throw new Error("projects set-account-access requires an account id and --data JSON.");
      const input = decodeSetAccountAccessInput(JSON.parse(data));
      const result = yield* integration(() => client.projects.setAccountAccess(projectId, accountId, input));
      print(result, () => `Account ${result.accountId} access revision ${result.accessRevision}.`);
      return;
    }
    case "roles":
    case "create-role":
    case "update-role":
    case "delete-role": {
      const projectId = requireTarget("id");
      const [roleId] = rest;
      if (action !== "roles" && action !== "create-role" && !roleId) throw new Error(`projects ${action} requires a role id.`);
      if ((action === "create-role" || action === "update-role") && data === undefined) throw new Error(`projects ${action} requires --data JSON.`);
      if (action === "delete-role" && revision === undefined) throw new Error("projects delete-role requires --revision N.");
      const input = data === undefined ? undefined : decodeRoleDefinitionInput(JSON.parse(data));
      const result = yield* integration(() => action === "roles" ? client.projects.roles(projectId)
        : action === "create-role" ? client.projects.createRole(projectId, input!)
        : action === "update-role" ? client.projects.updateRole(projectId, roleId!, input!)
        : client.projects.deleteRole(projectId, roleId!, revision!));
      print(result, () => [
        ...result.roles.map(role => `${role.id}\t${role.title}`),
        `Catalogue revision ${result.revision}.`,
      ].join("\n"));
      return;
    }
    case "domains": {
      const result = yield* integration(() => client.projects.domains(requireTarget("id")));
      print(result, () => result.domains.map(domain => `${domain.hostname} ${domain.state} (revision ${domain.revision})`).join("\n") || "No domains.");
      return;
    }
    case "hosted-zones": {
      const result = yield* integration(() => client.projects.hostedZones(requireTarget("id")));
      print(result, () => result.zones.map(zone => zone.apex).join("\n") || "No hosted zones.");
      return;
    }
    case "add-domain": {
      const [hostname] = rest;
      if (!hostname || (tls !== "external" && tls !== "managed")) throw new Error("projects add-domain requires HOSTNAME and --tls external|managed.");
      const tlsMode = tls;
      const result = yield* integration(() => client.projects.addDomain(requireTarget("id"), { hostname, tlsMode, ...(dnsMode ? { dns: dnsMode } : {}) }));
      print(result, () => result.challenge
        ? `Add TXT ${result.challenge.name} = ${result.challenge.value} (revision ${result.revision}).`
        : `${result.hostname} ${result.state} (revision ${result.revision}).`);
      return;
    }
    case "verify-domain":
    case "remove-domain": {
      const [hostname] = rest;
      if (!hostname || revision === undefined) throw new Error(`projects ${action} requires HOSTNAME and --revision NUMBER.`);
      const expectedRevision = revision;
      const projectId = requireTarget("id");
      if (action === "verify-domain") {
        const result = yield* integration(() => client.projects.verifyDomain(projectId, hostname, { expectedRevision }));
        print(result, () => result.publicUrl ?? `${result.hostname} ${result.state} (revision ${result.revision}).`);
      } else {
        const result = yield* integration(() => client.projects.removeDomain(projectId, hostname, expectedRevision));
        print(result, () => result.pending ? "Domain withdrawal is pending." : result.removed ? "Domain removed." : "Domain already absent.");
      }
      return;
    }
    case "assign-default-domain": {
      const result = yield* integration(() => client.projects.assignDefaultDomain(requireTarget("id")));
      print(result, () => result.domain
        ? `${result.domain.hostname} ${result.domain.state} (revision ${result.domain.revision}).`
        : "No default hosted zone is configured.");
      return;
    }
    case "auto-publish-domain-challenge": {
      const [hostname] = rest;
      if (!hostname) throw new Error("projects auto-publish-domain-challenge requires <projectId> <hostname>.");
      const result = yield* integration(() => client.projects.autoPublishDomainChallenge(requireTarget("id"), hostname));
      print(result, () => result.published
        ? `Published TXT challenge in ${result.apex ?? "zone"} via ${result.provider ?? "provider"}.`
        : "No matching linked Project DNS zone found.");
      return;
    }
    case "dns-providers": {
      const result = yield* integration(() => client.projects.dnsProviders(requireTarget("id")));
      print(result, () => result.providers.map(provider => `${provider.name}\t${provider.connected ? "connected" : "available"}\t${provider.title}`).join("\n") || "No DNS providers.");
      return;
    }
    case "dns-connect": {
      const [provider] = rest;
      if (!provider || data === undefined) throw new Error("projects dns-connect requires <projectId> <provider> --data JSON.");
      const result = yield* integration(() => client.projects.connectDnsProvider(requireTarget("id"), provider, JSON.parse(data)));
      print(result, () => `Connected ${result.provider} (revision ${result.revision}).`);
      return;
    }
    case "dns-disconnect": {
      const [provider] = rest;
      if (!provider) throw new Error("projects dns-disconnect requires <projectId> <provider>.");
      yield* integration(() => client.projects.disconnectDnsProvider(requireTarget("id"), provider));
      print({ provider, disconnected: true }, () => `Disconnected ${provider}.`);
      return;
    }
    case "dns-provider-zones": {
      const [provider] = rest;
      if (!provider) throw new Error("projects dns-provider-zones requires <projectId> <provider>.");
      const result = yield* integration(() => client.projects.dnsProviderZones(requireTarget("id"), provider, cursor));
      print(result, () => result.zones.map(zone => `${zone.apex}\t${zone.id}`).join("\n") || "No zones.");
      return;
    }
    case "dns-zones": {
      const result = yield* integration(() => client.projects.dnsZones(requireTarget("id")));
      print(result, () => result.zones.map(zone => `${zone.apex}\t${zone.provider}\t${zone.zoneId}`).join("\n") || "No linked DNS zones.");
      return;
    }
    case "dns-adopt-zone": {
      const [apex] = rest;
      if (!apex || data === undefined) throw new Error("projects dns-adopt-zone requires <projectId> <apex> --data JSON.");
      const result = yield* integration(() => client.projects.adoptDnsZone(requireTarget("id"), apex, JSON.parse(data)));
      print(result, () => `Linked ${result.apex} via ${result.provider} (revision ${result.revision}).`);
      return;
    }
    case "dns-release-zone": {
      const [apex] = rest;
      if (!apex) throw new Error("projects dns-release-zone requires <projectId> <apex>.");
      yield* integration(() => client.projects.releaseDnsZone(requireTarget("id"), apex));
      print({ apex, released: true }, () => `Released ${apex}.`);
      return;
    }
    case "dns-records": {
      const [apex] = rest;
      if (!apex) throw new Error("projects dns-records requires <projectId> <apex>.");
      const result = yield* integration(() => client.projects.dnsRecords(requireTarget("id"), apex, cursor === undefined ? undefined : { cursor }));
      print(result, () => result.records.map(record => `${record.id}\t${record.type}\t${record.name}\t${record.content}\t${record.ttl}`).join("\n") || "No DNS records.");
      return;
    }
    case "dns-create-record": {
      const [apex] = rest;
      if (!apex || data === undefined) throw new Error("projects dns-create-record requires <projectId> <apex> --data JSON.");
      const result = yield* integration(() => client.projects.createDnsRecord(requireTarget("id"), apex, JSON.parse(data)));
      print(result, () => `Created ${result.record.type} ${result.record.name} -> ${result.record.content} (${result.record.id}).`);
      return;
    }
    case "dns-update-record": {
      const [apex, recordId] = rest;
      if (!apex || !recordId || data === undefined) throw new Error("projects dns-update-record requires <projectId> <apex> <recordId> --data JSON.");
      const result = yield* integration(() => client.projects.updateDnsRecord(requireTarget("id"), apex, recordId, JSON.parse(data)));
      print(result, () => `Updated ${result.record.type} ${result.record.name} -> ${result.record.content} (${result.record.id}).`);
      return;
    }
    case "dns-delete-record": {
      const [apex, recordId] = rest;
      if (!apex || !recordId) throw new Error("projects dns-delete-record requires <projectId> <apex> <recordId>.");
      yield* integration(() => client.projects.deleteDnsRecord(requireTarget("id"), apex, recordId));
      print({ apex, recordId, deleted: true }, () => `Deleted record ${recordId} from ${apex}.`);
      return;
    }
    case "registration-settings":
    case "set-registration-settings": {
      const projectId = requireTarget("id");
      const settings = action === "registration-settings"
        ? yield* integration(() => client.projects.registrationSettings(projectId))
        : yield* Effect.gen(function* () {
          if (data === undefined) throw new Error("projects set-registration-settings requires --data JSON.");
          const input = decodeSetRegistrationSettingsInput(JSON.parse(data));
          return yield* integration(() => client.projects.setRegistrationSettings(projectId, input));
        });
      print(settings, () => `Registration ${settings.enabled ? "enabled" : "disabled"} (revision ${settings.revision}).`);
      return;
    }
    case "auth-method-settings":
    case "set-auth-method-settings":
    case "passkey-settings":
    case "set-passkey-settings":
    case "oauth-connections":
    case "configure-oauth-connection":
    case "remove-oauth-connection":
    case "mfa-policy":
    case "set-mfa-policy":
    case "rotate-auth-keys": {
      const projectId = requireTarget("id");
      const body = () => {
        if (data === undefined) throw new Error(`projects ${action} requires --data JSON.`);
        const parsed: unknown = JSON.parse(data);
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error(`projects ${action} requires --data with a JSON object.`);
        return parsed as Record<string, unknown>;
      };
      const provider = () => {
        const name = rest[0];
        if (!name) throw new Error(`projects ${action} requires a Project id and a provider.`);
        return name;
      };
      const result: unknown = yield* integration(() => {
        switch (action) {
          case "auth-method-settings": return client.projects.authMethodSettings(projectId);
          case "set-auth-method-settings": return client.projects.setAuthMethodSettings(projectId, body() as never);
          case "passkey-settings": return client.projects.passkeySettings(projectId);
          case "set-passkey-settings": return client.projects.setPasskeySettings(projectId, body());
          case "oauth-connections": return client.projects.oauthConnections(projectId);
          case "configure-oauth-connection": return client.projects.configureOAuthConnection(projectId, provider(), body());
          case "remove-oauth-connection": return client.projects.removeOAuthConnection(projectId, provider()).then(() => ({ removed: true }));
          case "mfa-policy": return client.projects.mfaPolicy(projectId);
          case "set-mfa-policy": return client.projects.setMfaPolicy(projectId, body());
          default: return client.projects.rotateAuthKeys(projectId);
        }
      });
      print(result, () => JSON.stringify(result, null, 2));
      return;
    }
    case "email-settings":
    case "set-email-settings": {
      const projectId = requireTarget("id");
      const settings = action === "email-settings"
        ? yield* integration(() => client.projects.emailSettings(projectId))
        : yield* Effect.gen(function* () {
          if (data === undefined) throw new Error("projects set-email-settings requires --data JSON.");
          const input = decodeEmailSettingsInput(JSON.parse(data));
          return yield* integration(() => client.projects.setEmailSettings(projectId, input));
        });
      print(settings, () => `Email ${settings.mode === "smtp" ? `sent through ${settings.smtp?.host}:${settings.smtp?.port}` : "disabled"} (revision ${settings.revision}).`);
      return;
    }
    case "send-test-email": {
      const projectId = requireTarget("id");
      const address = rest[0];
      if (!address) throw new Error("projects send-test-email requires a Project id and an address.");
      const queued = yield* integration(() => client.projects.sendTestEmail(projectId, address));
      print(queued, () => `Test email queued (${queued.id}).`);
      return;
    }
    case "email-deliveries": {
      const page = yield* integration(() => client.projects.emailDeliveries(requireTarget("id"), {
        ...(limit === undefined ? {} : { limit }), ...(after === undefined ? {} : { after }),
      }));
      print(page, () => [...page.deliveries.map((delivery) =>
        `${delivery.id}\t${delivery.state}\t${delivery.to}\t${delivery.attempts}${delivery.lastError ? `\t${delivery.lastError}` : ""}`),
        ...(page.next ? [`next: ${page.next}`] : [])].join("\n") || "No deliveries.");
      return;
    }
    case "list": {
      const result = yield* integration(() => client.projects.list());
      print(result, () => result.projects.map(line).join("\n") || "No Projects.");
      return;
    }
    case "recipes": {
      const recipes = yield* integration(() => client.projects.recipes());
      print({ projectRecipes: recipes }, () =>
        recipes.map((entry) => `${entry.name}\t${entry.runtimeKinds.join(",")}\t${entry.title}` +
          (entry.install ? `\tmethods ${entry.install.methods.map((method) => method.id).join(",")}\tsoftware ${entry.install.software.map((software) => software.version).join(",")}` : "")).join("\n"));
      return;
    }
    case "versions": {
      const result = yield* integration(() => client.projects.versions(target));
      print(result, () => result.selectable ? result.versions.map(entry => `${entry.version}\t${entry.status}${entry.version === result.current ? "\tselected" : ""}${entry.error ? `\t${entry.error}` : ""}`).join("\n") : result.reason ?? "Independent engine versions are unavailable.");
      return;
    }
    case "setup": {
      const values = yield* integration(() => reveal ? client.projects.revealSetup(requireTarget("id")) : client.projects.setup(requireTarget("id")));
      print({ values }, () => values.map(value => `${value.label}\t${value.secret && value.value === undefined ? "(secret: use --reveal)" : value.value}`).join("\n") || "This Project has no setup values.");
      return;
    }
    case "setup-audit": {
      const reveals = yield* integration(() => client.projects.setupReveals(requireTarget("id")));
      print({ reveals }, () => reveals.map(entry => `${new Date(entry.at).toISOString()}\t${entry.principalType}:${entry.principalId}\t${entry.revealed.join(",")}`).join("\n") || "No reveals.");
      return;
    }
    case "retained-data": {
      const retained = yield* integration(() => client.projects.retainedData(requireTarget("id")));
      print({ retained }, () => retained.map(entry => `${entry.name}\t${entry.kind}\t${entry.bytes} bytes`).join("\n") || "No retained data.");
      return;
    }
    case "remove-retained-data": {
      const name = rest[0];
      if (!name) throw new Error("projects remove-retained-data requires <id> <name>.");
      if (confirm !== name) throw new Error(`Removing retained data cannot be undone. Repeat the name with --confirm ${name}.`);
      yield* integration(() => client.projects.removeRetainedData(requireTarget("id"), name));
      print({ removed: name }, () => `Removed ${name}`);
      return;
    }
    case "switch-version": {
      if (!engineVersion) throw new Error("projects switch-version requires --engine-version <exact version>.");
      const project = yield* integration(() => client.projects.switchVersion(requireTarget("id"), engineVersion!));
      print({ project }, () => `Selected ${line(project)}`);
      return;
    }
    case "update-policy":
    case "set-update-policy": {
      const projectId = requireTarget("id");
      const policy = action === "update-policy"
        ? yield* integration(() => client.projects.updatePolicy(projectId))
        : yield* Effect.gen(function* () {
          if (data === undefined) throw new Error("projects set-update-policy requires --data JSON.");
          const input = normalizeProjectUpdatePolicy(JSON.parse(data));
          return yield* integration(() => client.projects.setUpdatePolicy(projectId, input));
        });
      print(policy, () => policy.mode === "manual"
        ? "Update policy: manual"
        : `Update policy: auto (${policy.channel ?? "patch"})${policy.window ? ` window ${policy.window.startHourUtc}:00-${policy.window.endHourUtc}:00 UTC` : ""}`);
      return;
    }
    case "firecracker-migration": {
      const state = yield* integration(() => client.projects.firecrackerMigration(requireTarget("id")));
      print(state, () => state.migration ? `Firecracker migration ${state.migration.status}${state.migration.error ? `\n${state.migration.error}` : ""}` : "Firecracker migration has no policy.");
      return;
    }
    case "set-firecracker-migration": {
      if (data === undefined) throw new Error("projects set-firecracker-migration requires --data JSON.");
      const policy = normalizeFirecrackerMigrationPolicy(JSON.parse(data));
      const state = yield* integration(() => client.projects.setFirecrackerMigration(requireTarget("id"), policy));
      print(state, () => state.policy.enabled ? "Firecracker migration enabled." : "Firecracker migration disabled.");
      return;
    }
    case "get":
    case "start":
    case "stop":
    case "restart": {
      const projectId = requireTarget("id");
      const project = yield* integration(() => client.projects[action](projectId));
      print({ project }, () => line(project));
      return;
    }
    case "create": {
      if (recipe && engineVersion) throw new Error("projects create cannot combine --recipe with --engine-version.");
      if (!recipe && (method || softwareVersion || installHostPackages)) {
        throw new Error("--method, --software-version and --install-host-packages require --recipe.");
      }
      const createInput = recipe
        ? {
            name: requireTarget("name"),
            ...(id ? { id } : {}),
            recipeName: recipe,
            ...(method ? { method } : {}),
            ...(softwareVersion ? { softwareVersion } : {}),
            start,
            ...(installHostPackages ? { installHostPackages: true } : {}),
          }
        : {
            name: requireTarget("name"),
            ...(id ? { id } : {}),
            ...(engineVersion ? { engineVersion } : {}),
            start,
          };
      const project = yield* integration(() => client.projects.create(createInput));
      print({ project }, () => `Created ${line(project)}`);
      return;
    }
    case "upgrade": {
      const project = yield* integration(() => client.projects.upgrade(requireTarget("id"), {
        ...(restart ? { restart: true } : {}),
        ...(asyncMode ? { async: true } : {}),
        ...(recipe ? { recipeName: recipe } : {}),
        ...(engineVersion ? { engineVersion } : {}),
      }));
      print({ project }, () => project.upgrade?.state === "running"
        ? `Started upgrading ${line(project)}`
        : `Upgraded ${line(project)}`);
      return;
    }
    case "rename": {
      const name = rest[0];
      if (!name) throw new Error("projects rename requires a new Project name.");
      const project = yield* integration(() => client.projects.update(requireTarget("id"), {
        name,
      }));
      print({ project }, () => `Renamed ${line(project)}`);
      return;
    }
    case "logs": {
      const logs = yield* integration(() => client.projects.logs(requireTarget("id")));
      print({ logs }, () => logs.map((entry) => `${entry.timestamp} ${entry.stream} ${entry.message}`).join("\n"));
      return;
    }
    case "remove": {
      const result = yield* integration(() => client.projects.remove(requireTarget("id")));
      print(result, () => `Removed ${target}.`);
      return;
    }
    case "tenants": {
      const tenants = yield* integration(() => client.projects.tenants(requireTarget("id")));
      const counts = (entry: { readonly tables: number; readonly documents: number; readonly records: number; readonly bytes: number }) =>
        `${entry.tables} tables\t${entry.documents} documents\t${entry.records} stored records\t${entry.bytes} bytes`;
      // A divided Tenant is one line of totals, then one indented line per part with its own shard and counts.
      const lines = (entry: (typeof tenants)[number]) => [
        `${entry.tenantId}\t${entry.shard ?? `divided into ${entry.parts?.length ?? 0} parts`}\t${counts(entry)}`,
        ...(entry.parts ?? []).map((part) => `  ${entry.tenantId}#${part.part}\t${part.shard}\t${counts(part)}`),
      ];
      print({ tenants }, () => tenants.length === 0 ? "No Tenants hold data." : tenants.flatMap(lines).join("\n"));
      return;
    }
    case "system-views": {
      const options = tenant ? { tenantId: tenant } : undefined;
      if (view === undefined) {
        const views = yield* integration(() => client.projects.systemViews(requireTarget("id"), options));
        print(views, () => JSON.stringify(views, null, 2));
        return;
      }
      const rows = yield* integration(() => client.projects.systemView(requireTarget("id"), view, { ...options, ...(limit === undefined ? {} : { limit }), ...(after === undefined ? {} : { after }) }));
      print(rows, () => JSON.stringify(rows, null, 2));
      return;
    }
    case "create-tenant": {
      if (!tenant || !table) throw new Error("projects create-tenant requires --tenant <id> and --table <name>.");
      const created = yield* integration(() => client.projects.createTenant(requireTarget("id"), { tenantId: tenant, table }));
      print({ tenantId: tenant, table: created.name }, () => `Created Tenant ${tenant} with table ${created.name}.`);
      return;
    }
    case "delete-tenant": {
      if (!tenant) throw new Error("projects delete-tenant requires --tenant <id>.");
      // Irreversible, so the ID is typed a second time, as the dashboard and the HTTP route also ask.
      if (confirm !== tenant) throw new Error(`projects delete-tenant removes Tenant ${tenant} and its history for good; repeat it with --confirm ${tenant}.`);
      const removed = yield* integration(() => client.projects.deleteTenant(requireTarget("id"), { tenantId: tenant, confirm }));
      print(removed, () => `Removed Tenant ${removed.tenant} (${removed.records} records) from ${removed.shard}.`);
      return;
    }
    case "branch-tenant": {
      if (!tenant || !to) throw new Error("projects branch-tenant requires --tenant <id> and --to <new id>.");
      const branched = yield* integration(() => client.projects.branchTenant(requireTarget("id"), {
        tenantId: tenant, into: to, ...(outbox === undefined ? {} : { outbox: outbox as "leave" | "copy" }),
        ...(asOf === undefined ? {} : { asOf }), ...(asOfTime === undefined ? {} : { asOfTime }),
      }));
      const where = branched.parts === undefined
        ? `on ${branched.shard}`
        : `in ${branched.parts.length} ${branched.parts.length === 1 ? "part" : "parts"} (${branched.parts.map((entry) => `${entry.part} on ${entry.shard}`).join(", ")})`;
      print(branched, () => `Branched Tenant ${branched.tenant} into ${branched.into} ${where}: ${branched.records} records, ${branched.events} events.`);
      return;
    }
    case "merge-branch": {
      if (!tenant) throw new Error("projects merge-branch requires --tenant <branch id>.");
      let resolutions: unknown;
      if (resolve !== undefined) {
        try { resolutions = JSON.parse(resolve); } catch { throw new Error("--resolve requires JSON: [{ \"collection\": …, \"id\": …, \"keep\": \"source\" | \"branch\" }]."); }
      }
      const merge = yield* integration(() => client.projects.mergeTenantBranch(requireTarget("id"), {
        tenantId: tenant, ...(to === undefined ? {} : { into: to }), ...(dryRun ? { dryRun } : {}),
        ...(resolutions === undefined ? {} : { resolve: resolutions as never }),
      }));
      print(merge, () => [
        `${merge.merged ? "Merged" : merge.dryRun ? "Would merge" : "Did not merge"} ${merge.branch} into ${merge.into}: ${merge.writes} writes, ${merge.deletes} deletes, ${merge.conflictCount} conflicts.`,
        ...merge.partitions.flatMap((entry) => entry.conflicts.map((conflict) => `conflict\t${entry.part ?? ""}\t${conflict.kind}\t${conflict.collection}${conflict.id === undefined ? "" : `/${conflict.id}`}`)),
        ...merge.partitions.flatMap((entry) => entry.unmerged.length === 0 ? [] : [`not merged${entry.part === undefined ? "" : ` (${entry.part})`}: ${entry.unmerged.join(", ")}`]),
      ].join("\n"));
      return;
    }
    case "backup-schedules": {
      const schedules = yield* integration(() => client.projects.backupSchedules(requireTarget("id")));
      print({ schedules }, () => schedules.length === 0 ? "No backup schedules." : schedules.map((entry) => `${entry.name}\t${entry.cron}\tkeep ${entry.keep}\t${entry.target.kind} ${entry.target.location}\tkey ${entry.keyFingerprint}${entry.nextRunAt === undefined ? "" : `\tnext ${entry.nextRunAt}`}`).join("\n"));
      return;
    }
    case "create-backup-schedule": {
      if (data === undefined) throw new Error("projects create-backup-schedule requires --data '{ \"name\": …, \"cron\": …, \"keep\": …, \"target\": … }'.");
      let input: unknown;
      try { input = JSON.parse(data); } catch { throw new Error("--data requires JSON."); }
      const schedule = yield* integration(() => client.projects.createBackupSchedule(requireTarget("id"), input as never));
      print({ schedule }, () => `Created backup schedule ${schedule.name}. Recovery key (shown once; keep it off this host): ${schedule.recoveryKey}`);
      return;
    }
    case "delete-backup-schedule": {
      const name = rest[0];
      if (!name) throw new Error("projects delete-backup-schedule requires a schedule name.");
      if (confirm !== name) throw new Error(`projects delete-backup-schedule stops schedule ${name}; repeat it with --confirm ${name}.`);
      const removed = yield* integration(() => client.projects.deleteBackupSchedule(requireTarget("id"), { name, confirm }));
      print({ removed }, () => `Deleted backup schedule ${removed.name}; its runs stay at the target.`);
      return;
    }
    case "run-backup": {
      const name = rest[0];
      if (!name) throw new Error("projects run-backup requires a schedule name.");
      const run = yield* integration(() => client.projects.runBackup(requireTarget("id"), name));
      print({ run }, () => run.status === "ok" ? `Backed up ${run.bytes} bytes in ${run.parts} parts as run ${run.runId}.` : `Backup run ${run.runId} failed: ${run.error}`);
      if (run.status !== "ok") process.exitCode = 1;
      return;
    }
    case "backup-runs": {
      const runs = yield* integration(() => client.projects.backupRuns(requireTarget("id"), scheduleFilter === undefined ? undefined : { schedule: scheduleFilter }));
      print({ runs }, () => runs.length === 0 ? "No backup runs." : runs.map((entry) => `${entry.schedule}\t${entry.runId}\t${entry.status}${entry.bytes === undefined ? "" : `\t${entry.bytes} bytes`}${entry.verified === undefined ? "" : `\tverified ${entry.verified}`}${entry.restoredTo === undefined ? "" : `\trestored to ${entry.restoredTo}`}${entry.restoredApp === undefined ? "" : `\trestored app (${entry.restoredApp.restored.join(", ")})`}`).join("\n"));
      return;
    }
    case "verify-backup": {
      const [schedule, runId] = rest;
      if (!schedule || !runId) throw new Error("projects verify-backup requires a schedule name and a run id.");
      const run = yield* integration(() => client.projects.verifyBackup(requireTarget("id"), { schedule, runId }));
      print({ run }, () => `Run ${runId} of ${schedule} ${run.verified ? "decrypts and matches its manifest" : "does NOT verify"}.`);
      if (!run.verified) process.exitCode = 1;
      return;
    }
    case "restore-backup": {
      const [schedule, runId] = rest;
      if (!schedule || !runId) throw new Error("projects restore-backup requires a schedule name and a run id.");
      const projectId = requireTarget("id");
      const run = yield* integration(() => client.projects.restoreBackup(projectId, { schedule, runId, ...(recoveryKey === undefined ? {} : { recoveryKey }) }));
      print({ run }, () => run.restoredApp
        ? `Restored run ${runId} of ${schedule} into ${projectId} (${run.restoredApp.recipe}: ${run.restoredApp.restored.join(", ") || "no directories"}).`
        : `Restored run ${runId} of ${schedule} to ${run.restoredTo}; open it as a database, or swap it in with the Project stopped.`);
      return;
    }
    case "storage": {
      const projectId = requireTarget("id");
      const choice = durability === undefined
        ? yield* integration(() => client.projects.databaseStorage(projectId))
        : yield* integration(() => client.projects.setDatabaseStorage(projectId, { durability: durability as "crash" | "power" }));
      print({ storage: choice }, () => `${choice.engine}, durability ${choice.durability}${choice.pending ? ` (${choice.pending} from the Project's next start)` : ""}.`);
      return;
    }
    case "drill-backup": {
      const [schedule, runId] = rest;
      if (!schedule) throw new Error("projects drill-backup requires a schedule name.");
      const run = yield* integration(() => client.projects.drillBackup(requireTarget("id"), { schedule, ...(runId === undefined ? {} : { runId }) }));
      const drill = run.drill;
      print({ run }, () => drill?.ok
        ? `Drill of run ${run.runId}: restored and opened in ${drill.rtoMs} ms (RTO); its data was ${Math.round(drill.rpoMs / 1000)} s old (RPO); ${drill.tenants ?? 0} Tenants, ${drill.records ?? 0} records.`
        : `Drill of run ${run.runId} failed: ${drill?.error}`);
      if (!drill?.ok) process.exitCode = 1;
      return;
    }
    case "workflows": {
      const executions = yield* integration(() => client.projects.workflowExecutions(requireTarget("id"), limit === undefined ? undefined : { limit }));
      print({ executions }, () => executions.length === 0 ? "No workflow executions." : executions.map((entry) =>
        `${entry.workflow}\t${entry.executionId}\t${entry.complete ? "complete" : "unfinished"}\t${entry.activities} activities${entry.parent === undefined ? "" : `\tparent ${entry.parent}`}`).join("\n"));
      return;
    }
    case "recovery-window": {
      if (!tenant) throw new Error("projects recovery-window requires --tenant <id>.");
      const window = yield* integration(() => client.projects.tenantRecoveryWindow(requireTarget("id"), tenant));
      print({ window }, () => window.partitions.map((entry) => `${entry.part ?? window.tenant}\tpositions ${entry.earliest}–${entry.latest}${entry.earliestAt === undefined ? "" : `\t${new Date(entry.earliestAt).toISOString()} – ${new Date(entry.latestAt ?? entry.earliestAt).toISOString()}`}${entry.compactedTo > 0 ? `\tcompacted to ${entry.compactedTo}` : ""}`).join("\n"));
      return;
    }
    case "export-tenant": {
      const backup = yield* integration(() => client.projects.exportTenant(requireTarget("id"), tenant ? { tenantId: tenant } : undefined));
      if (!output) {
        // The backup is the output, whatever the format flag says: redirect it
        // to a file, or hand it to restore-tenant.
        console.log(JSON.stringify(backup, null, 2));
        return;
      }
      // Created owner-only: a backup holds every record of the Tenant.
      const destination = output;
      yield* integration(() => writeFile(destination, `${JSON.stringify(backup)}\n`, { mode: 0o600 }));
      const events = "parts" in backup ? backup.parts.reduce((sum, entry) => sum + entry.backup.events.length, 0) : backup.events.length;
      const parts = "parts" in backup ? ` across ${backup.parts.length} parts` : "";
      print(
        { tenantId: backup.tenantId, events, ...("parts" in backup ? { parts: backup.parts.map((entry) => entry.part) } : {}), file: destination },
        () => `Exported ${events} events of Tenant ${backup.tenantId}${parts} to ${destination}.`,
      );
      return;
    }
    case "images": {
      const images = yield* integration(() => client.projects.databaseImages(requireTarget("id")));
      print({ images }, () => images.length === 0 ? "No database images." : images.map((entry) => `${entry.name}\t${entry.engine}\t${entry.createdAt}\t${entry.shards.length} shards\t${entry.keys} keys\t${entry.bytes} bytes`).join("\n"));
      return;
    }
    case "create-image": {
      const name = rest[0];
      if (!name) throw new Error("projects create-image requires an image name.");
      const engine = storage as EngineName | undefined;
      const image = yield* integration(() => client.projects.createDatabaseImage(requireTarget("id"), { name, ...(engine === undefined ? {} : { engine }) }));
      print({ image }, () => `Imaged ${image.shards.length} shards (${image.keys} keys, ${image.bytes} bytes) as "${image.name}" in ${image.engine}.`);
      return;
    }
    case "delete-image": {
      const name = rest[0];
      if (!name) throw new Error("projects delete-image requires an image name.");
      if (confirm !== name) throw new Error(`projects delete-image removes image ${name} for good; repeat it with --confirm ${name}.`);
      const removed = yield* integration(() => client.projects.deleteDatabaseImage(requireTarget("id"), { name, confirm }));
      print({ removed }, () => `Removed image "${removed.name}" (${removed.bytes} bytes).`);
      return;
    }
    case "verify-image": {
      const name = rest[0];
      if (!name) throw new Error("projects verify-image requires an image name.");
      const verification = yield* integration(() => client.projects.verifyDatabaseImage(requireTarget("id"), name));
      print({ verification }, () => [`Image "${verification.name}" ${verification.ok ? "holds exactly what was written" : "does NOT hold what was written"}.`,
        ...verification.shards.map((shard) => `${shard.shard}\t${shard.ok ? "ok" : `failed: ${shard.problem}`}\t${shard.keys} keys`)].join("\n"));
      if (!verification.ok) process.exitCode = 1;
      return;
    }
    case "prune-images": {
      if (keep === undefined) throw new Error("projects prune-images requires --keep <N>, the newest images to keep.");
      const pruned = yield* integration(() => client.projects.pruneDatabaseImages(requireTarget("id"), { keep }));
      print({ pruned }, () => pruned.removed.length === 0 ? `Nothing removed; kept ${pruned.kept.length}.` : `Removed ${pruned.removed.join(", ")}; kept ${pruned.kept.length}.`);
      return;
    }
    case "export-stream": {
      // One page, or with --until-consistent every page up to the first consistent one, whose entries applied by
      // version are the Tenant as of one position per part (the same entries `export-tenant` carries).
      const projectId = requireTarget("id");
      const tenantId = tenant!;
      let page = yield* integration(() => client.projects.exportTenantPage(projectId, { tenantId, ...(after === undefined ? {} : { cursor: after }), ...(limit === undefined ? {} : { limit }) }));
      let result = page;
      let pages = 1;
      if (untilConsistent) {
        const entries = [...page.entries];
        while (!page.consistent) {
          const cursor = page.cursor;
          page = yield* integration(() => client.projects.exportTenantPage(projectId, { tenantId, cursor, ...(limit === undefined ? {} : { limit }) }));
          entries.push(...page.entries);
          pages += 1;
        }
        result = { ...page, entries };
      }
      if (output) {
        const destination = output;
        yield* integration(() => writeFile(destination, `${JSON.stringify(result)}\n`, { mode: 0o600 }));
        print({ tenantId, entries: result.entries.length, consistent: result.consistent, cursor: result.cursor, pages, file: destination },
          () => `Wrote ${result.entries.length} entries of Tenant ${tenantId} to ${destination} (${result.consistent ? "consistent" : "not yet consistent"}; continue with --after ${result.cursor}).`);
        return;
      }
      console.log(JSON.stringify(result, null, 2));
      return;
    }
    case "clone": {
      const sourceId = requireTarget("source project id");
      const mask = maskJson !== undefined ? JSON.parse(maskJson) : undefined;
      const project = yield* integration(() => client.projects.clone(sourceId, {
        ...(id ? { id } : {}),
        ...(rest[0] ? { name: rest[0] } : {}),
        ...(branch ? { branch } : {}),
        ...(ttlMs !== undefined ? { ttlMs } : {}),
        ...(expiresAt ? { expiresAt } : {}),
        ...(mask !== undefined ? { mask } : {}),
        ...(includeMedia !== undefined ? { includeMedia } : {}),
        ...(pauseWorkloads !== undefined ? { pauseWorkloads } : {}),
        start,
      }));
      print({ project }, () => `Cloned ${sourceId} -> ${project.id} (${project.name})${project.clone?.expiresAt ? ` (expires ${project.clone.expiresAt})` : ""}.`);
      return;
    }
    case "prune-previews": {
      const result = yield* integration(() => client.projects.pruneExpiredPreviews({ dryRun }));
      print(result, () =>
        result.dryRun
          ? `${result.expired.length} expired preview(s) eligible for removal.`
          : `Pruned ${result.removed.length} of ${result.expired.length} expired preview(s)${result.failed.length > 0 ? ` (${result.failed.length} failed)` : ""}.`);
      return;
    }
    case "restore-tenant": {
      if (!file) throw new Error("projects restore-tenant requires --file <backup.json>.");
      const backup = readBackup(yield* integrationValue(readFile(file, "utf8")), file);
      // The mode is passed as given: the restore refuses one it does not have,
      // with the same answer the SDK and HTTP get.
      const result = yield* integration(() => client.projects.restoreTenant(requireTarget("id"), backup, {
        ...(into ? { into: into as ZelavisTenantRestoreMode } : {}),
        ...(tenant ? { tenantId: tenant } : {}),
      }));
      print(result, () =>
        `Restored ${result.events} events into Tenant ${result.tenantId}${result.parts ? ` across ${result.parts.length} parts` : ""}` +
        (result.removed > 0 ? `, removing ${result.removed} records first` : "") +
        (result.superseded > 0 ? `, writing over ${result.superseded}` : "") + ".");
      return;
    }
    default:
      throw new Error(`Unknown projects command "${action}". ${usage}`);
  }
});

export function runProjectsCommand(args: readonly string[]): Promise<void> { return present(projectsCommand(args)); }
