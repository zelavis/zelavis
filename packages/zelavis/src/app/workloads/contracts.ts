import * as JsonSchema from "effect/JsonSchema";
import * as Schema from "effect/Schema";
import * as SchemaRepresentation from "effect/SchemaRepresentation";
import { isJsonObject, isRecord, isString } from "../../core/json-validation.js";

/** Serializable message contract shared by workload registration and App discovery. */
export interface WorkloadMessageContract {
  readonly description?: string;
  readonly inputSchema: Record<string, unknown>;
}

export interface WorkloadSourceContract {
  readonly description?: string;
  readonly inputSchema?: Record<string, unknown>;
  readonly outputSchema?: Record<string, unknown>;
  readonly messages?: Readonly<Record<string, WorkloadMessageContract>>;
}

const EXPORT_PREFIX = "export const workloadContract = ";
const MAX_CONTRACT_CHARS = 128 * 1024;
const MAX_MESSAGE_TAGS = 64;

export function readMessageContracts(value: unknown): WorkloadSourceContract["messages"] {
  if (value === undefined) return undefined;
  if (!isRecord(value) || Object.keys(value).length > MAX_MESSAGE_TAGS) {
    throw new TypeError("Workload messages must be an object with at most 64 message contracts.");
  }
  return Object.fromEntries(Object.entries(value).map(([tag, candidate]) => {
    if (!/^[A-Za-z0-9_][A-Za-z0-9_.-]{0,63}$/u.test(tag) || tag === "then" ||
        !isRecord(candidate) || !isJsonObject(candidate.inputSchema) ||
        (candidate.description !== undefined && !isString(candidate.description))) {
      throw new TypeError("Each workload message needs a valid tag and JSON input schema.");
    }
    return [tag, {
      inputSchema: candidate.inputSchema,
      ...(candidate.description === undefined ? {} : { description: candidate.description }),
    }];
  }));
}

/** The first line is a declarative JSON export, independent of the executable module. */
export function readWorkloadSourceContract(code: string): WorkloadSourceContract {
  if (!code.startsWith(EXPORT_PREFIX)) return {};
  const ending = code.indexOf("\n");
  const declaration = code.slice(EXPORT_PREFIX.length, ending < 0 ? undefined : ending).trimEnd();
  if (declaration.length > MAX_CONTRACT_CHARS || !declaration.endsWith(";")) {
    throw new TypeError("The workloadContract export must be one JSON declaration of at most 128 KiB.");
  }
  let value: unknown;
  try { value = JSON.parse(declaration.slice(0, -1)); }
  catch { throw new TypeError("The workloadContract export must contain a JSON object."); }
  if (!isJsonObject(value) ||
      (value.description !== undefined && !isString(value.description)) ||
      (value.inputSchema !== undefined && !isJsonObject(value.inputSchema)) ||
      (value.outputSchema !== undefined && !isJsonObject(value.outputSchema))) {
    throw new TypeError("Invalid workloadContract export.");
  }
  return {
    description: value.description,
    inputSchema: value.inputSchema,
    outputSchema: value.outputSchema,
    messages: readMessageContracts(value.messages),
  };
}

export function writeWorkloadSourceContract(contract: WorkloadSourceContract): string {
  const source = `${EXPORT_PREFIX}${JSON.stringify(contract)};\n`;
  readWorkloadSourceContract(source);
  return source;
}


export function messagePayloadValidator(contract: WorkloadMessageContract): (payload: unknown) => boolean {
  const document = JsonSchema.fromSchemaDraft2020_12(contract.inputSchema as JsonSchema.JsonSchema);
  return Schema.is(SchemaRepresentation.fromJsonSchemaDocument(document));
}

export function validateWorkloadMessageContracts(messages: WorkloadSourceContract["messages"]): void {
  for (const [tag, contract] of Object.entries(messages ?? {})) {
    try { messagePayloadValidator(contract); }
    catch {
      throw new TypeError(`Message tag "${tag}" has an unsupported JSON input schema.`);
    }
  }
}
