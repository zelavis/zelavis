import { trimTrailing } from "../core/trim.js";
import { writeFile } from "node:fs/promises";
import * as Effect from "effect/Effect";
import { integrationValue, present, IntegrationFailure } from "../core/runtime/effect-boundary.js";
import { createZelavisClient, type ZelavisClient } from "../sdk/fetch.js";
import { withAuthSessionFile } from "./auth-session-file.js";

export const appUsage =
  "zelavis app <capabilities|openapi|graphql|graphql-schema|soap|wsdl|jsonrpc|openrpc|odata|odata-metadata|connect|proto|collections|workloads|collection|function|job|entity|schedule> [args...] [--project ID] [--tenant ID] [--data JSON] [--url URL] [--token TOKEN] [--session-file FILE] [--json]";

export const typesUsage =
  "zelavis types [--project ID] [--tenant ID] [--out FILE] [--url URL] [--token TOKEN] [--session-file FILE] [--json]";

interface ParsedAppFlags {
  readonly positional: readonly string[];
  readonly projectId?: string;
  readonly tenantId?: string;
  readonly dataJson?: string;
  readonly outFile?: string;
  readonly url: string;
  readonly token?: string;
  readonly sessionFile?: string;
  readonly jsonOutput: boolean;
  readonly help: boolean;
}

function parseSharedAppFlags(args: readonly string[], usage: string): ParsedAppFlags {
  const positional: string[] = [];
  let projectId: string | undefined;
  let tenantId: string | undefined;
  let dataJson: string | undefined;
  let outFile: string | undefined;
  let url = "http://localhost:3000/zelavis";
  let token: string | undefined;
  let sessionFile: string | undefined;
  let jsonOutput = false;
  let help = false;

  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i]!;
    if (arg === "--help" || arg === "-h") {
      help = true;
      continue;
    }
    if (arg === "--json") {
      jsonOutput = true;
      continue;
    }
    if (!arg.startsWith("-")) {
      positional.push(arg);
      continue;
    }
    const sep = arg.indexOf("=");
    const flag = sep === -1 ? arg : arg.slice(0, sep);
    if (!["--project", "--tenant", "--data", "--out", "--url", "--token", "--session-file"].includes(flag)) {
      throw new Error(`Unknown option "${arg}". ${usage}`);
    }
    const value = sep === -1 ? args[++i] : arg.slice(sep + 1);
    if (value === undefined || value === "") {
      throw new Error(`${flag} requires a value.`);
    }
    if (flag === "--project") projectId = value;
    else if (flag === "--tenant") tenantId = value;
    else if (flag === "--data") dataJson = value;
    else if (flag === "--out") outFile = value;
    else if (flag === "--url") url = value;
    else if (flag === "--token") token = value;
    else if (flag === "--session-file") sessionFile = value;
  }

  if (token && sessionFile) {
    throw new Error("Use either --session-file or --token.");
  }

  return {
    positional,
    ...(projectId ? { projectId } : {}),
    ...(tenantId ? { tenantId } : {}),
    ...(dataJson !== undefined ? { dataJson } : {}),
    ...(outFile ? { outFile } : {}),
    url,
    ...(token ? { token } : {}),
    ...(sessionFile ? { sessionFile } : {}),
    jsonOutput,
    help,
  };
}

function parseJsonObjectFlag(raw: string | undefined): Effect.Effect<Record<string, unknown>, IntegrationFailure> {
  if (raw === undefined) return Effect.succeed({});
  return Effect.try({
    try: (): Record<string, unknown> => {
      const decoded: unknown = JSON.parse(raw);
      if (!decoded || typeof decoded !== "object" || Array.isArray(decoded)) {
        throw new Error("--data requires a JSON object.");
      }
      return decoded as Record<string, unknown>;
    },
    catch: (error) =>
      new IntegrationFailure(
        error instanceof SyntaxError ? new Error("--data requires valid JSON.") : error,
      ),
  });
}

function runWithConfiguredClient(
  flags: ParsedAppFlags,
  execute: (client: ZelavisClient) => Promise<void>,
): Promise<void> {
  const base = new URL(flags.url);
  const rootPath = base.pathname === "/" ? "" : trimTrailing(base.pathname, "/");
  const baseOptions = {
    baseUrl: base.origin,
    rootPath: rootPath || "/zelavis",
    headers: flags.token ? { authorization: `Bearer ${flags.token}` } : undefined,
  };
  if (flags.sessionFile) {
    return withAuthSessionFile(flags.sessionFile, (storage) =>
      execute(createZelavisClient({ ...baseOptions, authSession: { storage } })),
    );
  }
  return execute(createZelavisClient(baseOptions));
}

export function runAppCommand(args: readonly string[]): Promise<void> {
  return present(
    Effect.gen(function* (): Effect.fn.Return<void, IntegrationFailure> {
      const flags = parseSharedAppFlags(args, appUsage);
      if (flags.positional.length === 0) {
        console.log(appUsage);
        return;
      }

      yield* integrationValue(
        runWithConfiguredClient(flags, (client) =>
          present(
            Effect.gen(function* () {
              const app = client.app(
                flags.projectId,
                flags.tenantId ? { tenantId: flags.tenantId } : undefined,
              );
              const subcommand = flags.positional[0]!;
              if (flags.help) {
                const manifest = yield* integrationValue(app.capabilities());
                const [kind, name] = flags.positional;
                const resource = kind === "collection" ? name : kind;
                const capabilities = manifest.capabilities.filter((capability) => {
                  if (capability.origin.kind === "collection") return capability.origin.collection === resource;
                  if (capability.origin.kind === "workload") {
                    return capability.origin.workloadType === kind && (name === undefined || capability.origin.workloadName === name);
                  }
                  return false;
                });
                if (capabilities.length === 0 && !flags.jsonOutput) console.log(appUsage);
                else console.log(JSON.stringify({ capabilities }, null, 2));
                return;
              }
              const payload = yield* parseJsonObjectFlag(flags.dataJson);

              if (subcommand === "capabilities") {
                const manifest = yield* integrationValue(app.capabilities());
                console.log(JSON.stringify(manifest, null, 2));
                return;
              }
              if (subcommand === "openapi") {
                const doc = yield* integrationValue(app.openApi());
                console.log(JSON.stringify(doc, null, 2));
                return;
              }
              if (subcommand === "graphql-schema") {
                const schema = yield* integrationValue(app.graphqlSchema());
                if (flags.jsonOutput) {
                  console.log(JSON.stringify(schema, null, 2));
                } else {
                  process.stdout.write(schema.sdl);
                }
                return;
              }
              if (subcommand === "graphql") {
                const queryStr = flags.positional[1];
                if (!queryStr) {
                  throw new Error(`app graphql requires a GraphQL query string. ${appUsage}`);
                }
                const res = yield* integrationValue(
                  app.graphql(
                    queryStr,
                    Object.keys(payload).length > 0 ? payload : undefined,
                    flags.positional[2],
                  ),
                );
                console.log(JSON.stringify(res, null, 2));
                if (res.errors && res.errors.length > 0) {
                  process.exitCode = 1;
                }
                return;
              }
              if (subcommand === "wsdl") {
                const wsdlDoc = yield* integrationValue(app.wsdl());
                if (flags.jsonOutput) {
                  console.log(JSON.stringify(wsdlDoc, null, 2));
                } else {
                  process.stdout.write(wsdlDoc.wsdl);
                }
                return;
              }
              if (subcommand === "soap") {
                const operation = flags.positional[1];
                if (!operation) {
                  throw new Error(`app soap requires a SOAP operation name. ${appUsage}`);
                }
                const res = yield* integrationValue(app.soap(operation, payload));
                console.log(JSON.stringify({ status: res.status, version: res.version, result: res.result, fault: res.fault }, null, 2));
                if (res.fault) {
                  process.exitCode = 1;
                }
                return;
              }
              if (subcommand === "openrpc") {
                const doc = yield* integrationValue(app.openRpc());
                console.log(JSON.stringify(doc, null, 2));
                return;
              }
              if (subcommand === "jsonrpc") {
                const method = flags.positional[1];
                if (!method) {
                  throw new Error(`app jsonrpc requires a JSON-RPC method name. ${appUsage}`);
                }
                const res = yield* integrationValue(app.jsonRpc(method, payload));
                console.log(JSON.stringify(res, null, 2));
                if (res.error) {
                  process.exitCode = 1;
                }
                return;
              }
              if (subcommand === "odata-metadata") {
                const meta = yield* integrationValue(app.odataMetadata());
                if (flags.jsonOutput) {
                  console.log(JSON.stringify(meta, null, 2));
                } else {
                  process.stdout.write(meta.xml);
                }
                return;
              }
              if (subcommand === "odata") {
                const entitySet = flags.positional[1];
                if (!entitySet) {
                  const service = yield* integrationValue(app.odataService());
                  console.log(JSON.stringify(service, null, 2));
                  return;
                }
                const queryParams: Record<string, string | number | boolean> = {};
                for (const [k, v] of Object.entries(payload)) {
                  if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") {
                    queryParams[k] = v;
                  }
                }
                const res = yield* integrationValue(app.odataQuery(entitySet, queryParams));
                console.log(JSON.stringify(res, null, 2));
                return;
              }
              if (subcommand === "proto") {
                const protoDoc = yield* integrationValue(app.protoSchema());
                if (flags.jsonOutput) {
                  console.log(JSON.stringify(protoDoc, null, 2));
                } else {
                  process.stdout.write(protoDoc.proto);
                }
                return;
              }
              if (subcommand === "connect") {
                const method = flags.positional[1];
                if (!method) {
                  throw new Error(`app connect requires a Connect RPC method name. ${appUsage}`);
                }
                const res = yield* integrationValue(app.connectCall(method, payload));
                console.log(JSON.stringify(res, null, 2));
                return;
              }
              if (subcommand === "collections") {
                const manifest = yield* integrationValue(app.capabilities());
                const collections = manifest.resources.filter((r) => r.kind === "collection");
                if (flags.jsonOutput) {
                  console.log(JSON.stringify({ collections }, null, 2));
                } else {
                  for (const col of collections) {
                    console.log(`${col.name} (v${String(col.version ?? 1)})${col.description ? ` — ${col.description}` : ""}`);
                  }
                }
                return;
              }
              if (subcommand === "workloads") {
                const manifest = yield* integrationValue(app.capabilities());
                const workloads = manifest.resources.filter((r) => r.kind === "workload");
                if (flags.jsonOutput) {
                  console.log(JSON.stringify({ workloads }, null, 2));
                } else {
                  for (const w of workloads) {
                    console.log(`${w.name} (${w.surface ?? "workload"})${w.description ? ` — ${w.description}` : ""}`);
                  }
                }
                return;
              }

              if (subcommand === "function") {
                const fnName = flags.positional[1];
                if (!fnName) throw new Error(`app function requires a workload name. ${appUsage}`);
                const res = yield* integrationValue(app.workloads.functions[fnName]!(payload));
                console.log(JSON.stringify(res, null, 2));
                return;
              }
              if (subcommand === "job") {
                const jobName = flags.positional[1];
                if (!jobName) throw new Error(`app job requires a workload name. ${appUsage}`);
                const res = yield* integrationValue(app.workloads.jobs[jobName]!(payload));
                console.log(JSON.stringify(res, null, 2));
                return;
              }
              if (subcommand === "entity") {
                const entityName = flags.positional[1];
                const entityId = flags.positional[2];
                const entityAction = flags.positional[3] ?? "state";
                if (!entityName || !entityId) {
                  throw new Error(`app entity requires <name> <entityId> [send|state|message TAG]. ${appUsage}`);
                }
                const handle = app.workloads.entities[entityName]!(entityId);
                let res: unknown;
                if (entityAction === "message") {
                  const tag = flags.positional[4];
                  const send = tag && handle.messages[tag];
                  if (!send) throw new Error("app entity message requires a tag.");
                  const body = payload.payload;
                  if (body === null || typeof body !== "object" || Array.isArray(body)) {
                    throw new Error("app entity message requires --data with a payload object.");
                  }
                  res = yield* integrationValue(send({
                    payload: body as Record<string, unknown>,
                    ...(typeof payload.primaryKey === "string" ? { primaryKey: payload.primaryKey } : {}),
                    ...(typeof payload.deliverAt === "string" ? { deliverAt: payload.deliverAt } : {}),
                  }));
                } else if (entityAction === "send") res = yield* integrationValue(handle.send(payload));
                else if (entityAction === "state") res = yield* integrationValue(handle.state());
                else throw new Error(`Unknown entity action "${entityAction}".`);
                console.log(JSON.stringify(res, null, 2));
                return;
              }
              if (subcommand === "schedule") {
                const schedName = flags.positional[1];
                if (!schedName) throw new Error(`app schedule requires a workload name. ${appUsage}`);
                const res = yield* integrationValue(app.workloads.schedules[schedName]!.trigger());
                console.log(JSON.stringify(res, null, 2));
                return;
              }

              // `zelavis app [collection] <collectionName> <action> [id]`
              const offset = subcommand === "collection" ? 1 : 0;
              const colName = flags.positional[offset];
              const action = flags.positional[offset + 1];
              const maybeId = flags.positional[offset + 2];
              if (!colName || !action) {
                throw new Error(`Unknown app subcommand "${subcommand}". ${appUsage}`);
              }
              const col = app.collections[colName]!;
              let result: unknown;
              if (action === "list") result = yield* integrationValue(col.list(payload as never));
              else if (action === "query") result = yield* integrationValue(col.query(payload as never));
              else if (action === "get") {
                const id = maybeId ?? (typeof payload.id === "string" ? payload.id : "");
                if (!id) throw new Error(`app ${colName} get requires a document id.`);
                result = yield* integrationValue(col.get(id));
              } else if (action === "create") {
                result = yield* integrationValue(col.create(payload));
              } else if (action === "update") {
                const id = maybeId ?? (typeof payload.id === "string" ? payload.id : "");
                if (!id) throw new Error(`app ${colName} update requires a document id.`);
                result = yield* integrationValue(col.update(id, payload));
              } else if (action === "delete") {
                const id = maybeId ?? (typeof payload.id === "string" ? payload.id : "");
                if (!id) throw new Error(`app ${colName} delete requires a document id.`);
                result = yield* integrationValue(col.delete(id));
              } else if (action === "search") {
                result = yield* integrationValue(col.search(payload as never));
              } else if (action === "aggregate") {
                result = yield* integrationValue(col.aggregate(payload as never));
              } else if (action === "related") {
                result = yield* integrationValue(col.related(payload as never));
              } else if (action === "spatial") {
                result = yield* integrationValue(col.spatial(payload as never));
              } else if (action === "similar") {
                result = yield* integrationValue(col.similar(payload as never));
              } else {
                throw new Error(`Unknown collection action "${action}" on "${colName}".`);
              }
              console.log(JSON.stringify(result, null, 2));
            }),
          ),
        ),
      );
    }),
  );
}

export function runTypesCommand(args: readonly string[]): Promise<void> {
  return present(
    Effect.gen(function* (): Effect.fn.Return<void, IntegrationFailure> {
      const flags = parseSharedAppFlags(args, typesUsage);
      if (flags.help) {
        console.log(typesUsage);
        return;
      }

      yield* integrationValue(
        runWithConfiguredClient(flags, (client) =>
          present(
            Effect.gen(function* () {
              const app = client.app(
                flags.projectId,
                flags.tenantId ? { tenantId: flags.tenantId } : undefined,
              );
              const generated = yield* integrationValue(app.types());
              if (flags.outFile) {
                yield* integrationValue(writeFile(flags.outFile, generated.source, "utf8"));
                if (flags.jsonOutput) {
                  console.log(
                    JSON.stringify(
                      { written: flags.outFile, filename: generated.filename, revision: generated.revision },
                      null,
                      2,
                    ),
                  );
                } else {
                  console.log(`Wrote ${flags.outFile} (revision ${generated.revision}).`);
                }
                return;
              }
              if (flags.jsonOutput) {
                console.log(JSON.stringify(generated, null, 2));
              } else {
                process.stdout.write(generated.source);
              }
            }),
          ),
        ),
      );
    }),
  );
}
