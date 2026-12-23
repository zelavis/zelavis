import * as Effect from "effect/Effect";
import * as JsonSchema from "effect/JsonSchema";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as SchemaAST from "effect/SchemaAST";
import * as SchemaRepresentation from "effect/SchemaRepresentation";
import { evaluate, IntegrationFailure, present, integrationValue, unwrapFailure } from "./effect-boundary.js";
import type {
  ZelavisAccessRequirement,
  ZelavisHttpMethod,
  ZelavisRouteContext,
  ZelavisRouteMcpMetadata,
  ZelavisRouteParamSchema,
  ZelavisRouteResponse,
  ZelavisRouteSpec,
  ZelavisServerRoute,
} from "./contracts.js";
import { extractFunctionDocstring, mergeDocstrings, parseDocstring, type ParsedDocstring } from "./docstring.js";

/**
 * Effect Schema-first operation metadata compiler and validator.
 *
 * Bridges Effect v4 `Schema` (including `Schema.annotate({ title, description,
 * examples, default })` on structs and fields) and JSDoc docstrings directly
 * into `ZelavisRouteSpec` so HTTP validation, OpenAPI 3.1, SDK discovery, CLI
 * commands, and MCP Tools share a single source of truth.
 */

export interface ZelavisOperationSchemas<
  TParams extends Schema.Top = Schema.Top,
  TQuery extends Schema.Top = Schema.Top,
  TBody extends Schema.Top = Schema.Top,
  TOutput extends Schema.Top = Schema.Top,
> {
  readonly params?: TParams;
  readonly query?: TQuery;
  readonly body?: TBody;
  readonly output?: TOutput;
}

export interface CompiledSchemaDocument {
  readonly jsonSchema: Record<string, unknown>;
  readonly title?: string;
  readonly description?: string;
}

function normalizePropertyJsonSchema(
  rawProp: Record<string, unknown>,
  isRequired: boolean,
): Record<string, unknown> {
  const anyOf = rawProp.anyOf;
  if (!Array.isArray(anyOf)) return rawProp;

  // Effect's Type representation of `Schema.Number` emits `anyOf: [{ type: "number" }, { enum: ["NaN", ...] }]`.
  // Collapse finite JSON numbers to `{ type: "number" | "integer" }` while preserving outer annotations.
  if (anyOf.length === 2) {
    const [first, second] = anyOf as [Record<string, unknown> | undefined, Record<string, unknown> | undefined];
    if (
      first &&
      second &&
      (first.type === "number" || first.type === "integer") &&
      second.type === "string" &&
      Array.isArray(second.enum) &&
      second.enum.includes("NaN")
    ) {
      const rest = { ...rawProp };
      delete rest.anyOf;
      return { ...first, ...rest };
    }
    // Effect's `Schema.optional(S)` on a non-required property emits `anyOf: [inner, { type: "null" }]`.
    if (!isRequired && first && second && second.type === "null" && Object.keys(second).length === 1) {
      const rest = { ...rawProp };
      delete rest.anyOf;
      return normalizePropertyJsonSchema({ ...first, ...rest }, isRequired);
    }
  }
  return rawProp;
}

function normalizeObjectProperties(root: Record<string, unknown>): Record<string, unknown> {
  const props = root.properties;
  if (!props || typeof props !== "object" || Array.isArray(props)) return root;
  const requiredSet = new Set<string>(
    Array.isArray(root.required)
      ? root.required.filter((k): k is string => typeof k === "string")
      : [],
  );
  const normalizedProps: Record<string, Record<string, unknown>> = {};
  for (const [key, value] of Object.entries(props as Record<string, unknown>)) {
    if (value && typeof value === "object" && !Array.isArray(value)) {
      normalizedProps[key] = normalizePropertyJsonSchema(
        value as Record<string, unknown>,
        requiredSet.has(key),
      );
    }
  }
  return {
    ...root,
    properties: normalizedProps,
  };
}

/**
 * Compiles an Effect v4 `Schema` to a self-contained JSON Schema 2020-12 object,
 * inlining any top-level `$ref` while keeping `$defs` so MCP `inputSchema` and
 * OpenAPI `schema` consumers always see the root type and annotations directly.
 */
export function schemaToJsonSchema(
  schema: Schema.Top,
  options?: Schema.ToJsonSchemaOptions,
): CompiledSchemaDocument {
  const constraint = schema as unknown as Schema.Constraint;
  const doc = SchemaRepresentation.toJsonSchemaDocument(
    Schema.toRepresentation(Schema.toType(constraint), options),
    options,
  );
  let root: JsonSchema.JsonSchema = doc.schema;
  if (typeof root.$ref === "string" && root.$ref.startsWith("#/$defs/")) {
    const key = root.$ref.slice("#/$defs/".length).replace(/~1/g, "/").replace(/~0/g, "~");
    if (Object.hasOwn(doc.definitions, key)) {
      root = doc.definitions[key]!;
    }
  }
  const hasDefs = Object.keys(doc.definitions).length > 0;
  const title = SchemaAST.resolveTitle(constraint.ast) ?? (typeof root.title === "string" ? root.title : undefined);
  const description = SchemaAST.resolveDescription(constraint.ast) ?? (typeof root.description === "string" ? root.description : undefined);
  const merged = normalizeObjectProperties({
    ...root,
    ...(title && root.title === undefined ? { title } : {}),
    ...(description && root.description === undefined ? { description } : {}),
    ...(hasDefs ? { $defs: doc.definitions } : {}),
  });
  return {
    jsonSchema: merged,
    ...(title ? { title } : {}),
    ...(description ? { description } : {}),
  };
}

function objectSchemaToParamSpecs(
  compiled: Record<string, unknown>,
  forceRequired: boolean,
): Record<string, ZelavisRouteParamSchema> | undefined {
  const properties = compiled.properties;
  if (!properties || typeof properties !== "object" || Array.isArray(properties)) {
    return undefined;
  }
  const requiredSet = new Set<string>(
    Array.isArray(compiled.required)
      ? compiled.required.filter((item): item is string => typeof item === "string")
      : [],
  );
  const result: Record<string, ZelavisRouteParamSchema> = {};
  for (const [name, rawProp] of Object.entries(properties as Record<string, unknown>)) {
    if (!rawProp || typeof rawProp !== "object" || Array.isArray(rawProp)) continue;
    const prop = rawProp as Record<string, unknown>;
    const rawType = prop.type;
    const paramType: ZelavisRouteParamSchema["type"] =
      rawType === "number" || rawType === "integer" || rawType === "boolean"
        ? rawType
        : "string";
    const enumValues = Array.isArray(prop.enum) && prop.enum.every((v): v is string => typeof v === "string")
      ? prop.enum
      : undefined;
    const description = typeof prop.description === "string"
      ? prop.description
      : typeof prop.title === "string"
        ? prop.title
        : undefined;
    result[name] = {
      type: paramType,
      ...((forceRequired || requiredSet.has(name)) ? { required: true } : {}),
      ...(description ? { description } : {}),
      ...(enumValues ? { enum: enumValues } : {}),
      ...(prop.default !== undefined ? { default: prop.default } : {}),
      ...(Array.isArray(prop.examples) ? { examples: prop.examples } : {}),
    };
  }
  return Object.keys(result).length > 0 ? result : undefined;
}

/** Enriches a JSON Schema object with `@param` JSDoc descriptions and types when missing. */
export function applyDocstringToInputJsonSchema(
  baseSchema: Record<string, unknown> | undefined,
  doc: ParsedDocstring | undefined,
  excludeNames: ReadonlySet<string> = new Set(),
): Record<string, unknown> | undefined {
  const paramEntries = doc
    ? Object.values(doc.params).filter((param) => !excludeNames.has(param.name))
    : [];
  if (!baseSchema && paramEntries.length === 0) return undefined;

  const existingProps =
    baseSchema && typeof baseSchema.properties === "object" && baseSchema.properties !== null && !Array.isArray(baseSchema.properties)
      ? { ...(baseSchema.properties as Record<string, Record<string, unknown>>) }
      : {};
  const requiredSet = new Set<string>(
    baseSchema && Array.isArray(baseSchema.required)
      ? baseSchema.required.filter((item): item is string => typeof item === "string")
      : [],
  );

  for (const param of paramEntries) {
    const current = existingProps[param.name];
    if (current) {
      existingProps[param.name] = {
        ...current,
        ...(current.description === undefined && param.description ? { description: param.description } : {}),
        ...(current.enum === undefined && param.enumValues ? { enum: param.enumValues } : {}),
      };
    } else {
      existingProps[param.name] = {
        type: param.jsonType ?? "string",
        ...(param.description ? { description: param.description } : {}),
        ...(param.enumValues ? { enum: param.enumValues } : {}),
      };
      if (!param.optional) {
        requiredSet.add(param.name);
      }
    }
  }

  return {
    ...(baseSchema ?? { type: "object" }),
    type: baseSchema?.type ?? "object",
    ...(Object.keys(existingProps).length > 0 ? { properties: existingProps } : {}),
    ...(requiredSet.size > 0 ? { required: [...requiredSet] } : {}),
  };
}

export interface CompileOperationSpecInput {
  readonly id: string;
  readonly operationId?: string;
  readonly method: ZelavisHttpMethod;
  readonly path: string;
  readonly summary?: string;
  readonly description?: string;
  readonly docstring?: string | ParsedDocstring;
  readonly tags?: readonly string[];
  readonly schemas?: ZelavisOperationSchemas;
  readonly mcp?: ZelavisRouteMcpMetadata;
  readonly baseSpec?: Partial<ZelavisRouteSpec>;
}

/**
 * Compiles Effect `Schema` annotations, JSDoc docstrings, and explicit spec fields
 * into a complete `ZelavisRouteSpec`.
 */
export function compileOperationSpec(input: CompileOperationSpecInput): ZelavisRouteSpec {
  const parsedDoc = typeof input.docstring === "string"
    ? parseDocstring(input.docstring)
    : input.docstring;

  const paramsDoc = input.schemas?.params ? schemaToJsonSchema(input.schemas.params) : undefined;
  const queryDoc = input.schemas?.query ? schemaToJsonSchema(input.schemas.query) : undefined;
  const bodyDoc = input.schemas?.body ? schemaToJsonSchema(input.schemas.body) : undefined;
  const outputDoc = input.schemas?.output ? schemaToJsonSchema(input.schemas.output) : undefined;

  const pathParamNames = new Set(
    (input.path.match(/[:*]([a-zA-Z0-9_]+)/g) ?? []).map((token) => token.slice(1)),
  );

  // Merge path parameter schemas from route pattern, baseSpec, Effect params schema, and @param docs.
  const schemaPathParams = paramsDoc ? objectSchemaToParamSpecs(paramsDoc.jsonSchema, true) : undefined;
  const pathParams: Record<string, ZelavisRouteParamSchema> = {
    ...(input.baseSpec?.pathParams ?? {}),
    ...(schemaPathParams ?? {}),
  };
  for (const paramName of pathParamNames) {
    const docParam = parsedDoc?.params[paramName];
    const existing = pathParams[paramName];
    pathParams[paramName] = {
      type: existing?.type ?? (docParam?.jsonType === "number" || docParam?.jsonType === "integer" || docParam?.jsonType === "boolean" ? docParam.jsonType : "string"),
      required: true,
      ...(existing?.description ?? docParam?.description ? { description: existing?.description ?? docParam?.description } : {}),
      ...(existing?.enum ?? docParam?.enumValues ? { enum: existing?.enum ?? docParam?.enumValues } : {}),
    };
  }

  // Merge query parameter schemas (including @param docs on GET/DELETE operations without a body).
  const schemaQueryParams = queryDoc ? objectSchemaToParamSpecs(queryDoc.jsonSchema, false) : undefined;
  const queryParams: Record<string, ZelavisRouteParamSchema> = {
    ...(input.baseSpec?.queryParams ?? {}),
    ...(schemaQueryParams ?? {}),
  };
  if ((input.method === "GET" || input.method === "DELETE") && !bodyDoc && !input.baseSpec?.requestBody && parsedDoc) {
    for (const param of Object.values(parsedDoc.params)) {
      if (pathParamNames.has(param.name) || queryParams[param.name]) continue;
      queryParams[param.name] = {
        type: param.jsonType === "number" || param.jsonType === "integer" || param.jsonType === "boolean" ? param.jsonType : "string",
        ...(!param.optional ? { required: true } : {}),
        ...(param.description ? { description: param.description } : {}),
        ...(param.enumValues ? { enum: param.enumValues } : {}),
      };
    }
  }

  // Build requestBody schema for body-carrying methods or explicit body schemas.
  const excludedFromBody = new Set<string>([...pathParamNames, ...Object.keys(queryParams)]);
  const rawBodySchema = bodyDoc?.jsonSchema ?? input.baseSpec?.requestBody?.schema;
  const enrichedBodySchema = (input.method === "POST" || input.method === "PUT" || input.method === "PATCH" || rawBodySchema !== undefined)
    ? applyDocstringToInputJsonSchema(rawBodySchema, parsedDoc, excludedFromBody)
    : undefined;

  const summary =
    input.summary ??
    input.baseSpec?.summary ??
    parsedDoc?.summary ??
    bodyDoc?.title ??
    outputDoc?.title;

  const descriptionParts = [
    input.description ?? input.baseSpec?.description ?? parsedDoc?.description ?? bodyDoc?.description,
    parsedDoc?.deprecated
      ? (typeof parsedDoc.deprecated === "string" ? `Deprecated: ${parsedDoc.deprecated}` : "Deprecated.")
      : undefined,
  ].filter((part): part is string => Boolean(part && part.trim()));
  const description = descriptionParts.length > 0 ? descriptionParts.join("\n\n") : undefined;

  const responses: Record<number, { description: string; schema?: Record<string, unknown> }> = {
    ...(input.baseSpec?.responses ?? {}),
  };
  if (outputDoc || !Object.hasOwn(responses, 200)) {
    responses[200] = {
      description:
        responses[200]?.description ??
        parsedDoc?.returns ??
        outputDoc?.description ??
        outputDoc?.title ??
        "Successful response",
      ...(outputDoc ? { schema: outputDoc.jsonSchema } : responses[200]?.schema ? { schema: responses[200].schema } : {}),
    };
  }

  return {
    operationId: input.operationId ?? input.baseSpec?.operationId ?? input.id,
    ...(summary ? { summary } : {}),
    ...(description ? { description } : {}),
    ...(input.tags ?? input.baseSpec?.tags ? { tags: input.tags ?? input.baseSpec?.tags } : {}),
    ...(Object.keys(pathParams).length > 0 ? { pathParams } : {}),
    ...(Object.keys(queryParams).length > 0 ? { queryParams } : {}),
    ...(enrichedBodySchema
      ? {
          requestBody: {
            required:
              input.baseSpec?.requestBody?.required ??
              (bodyDoc !== undefined ||
                (Array.isArray(enrichedBodySchema.required) && enrichedBodySchema.required.length > 0)),
            ...(bodyDoc?.description ?? input.baseSpec?.requestBody?.description
              ? { description: bodyDoc?.description ?? input.baseSpec?.requestBody?.description }
              : {}),
            schema: enrichedBodySchema,
          },
        }
      : {}),
    responses,
    ...(input.mcp ?? input.baseSpec?.mcp ? { mcp: { ...input.baseSpec?.mcp, ...input.mcp } } : {}),
  };
}

export class ZelavisSchemaValidationError extends Error {
  readonly status = 400;
  readonly code = "invalid_input";
  readonly target: "params" | "query" | "body";
  constructor(target: "params" | "query" | "body", message: string) {
    super(`Invalid ${target}: ${message}`);
    this.name = "ZelavisSchemaValidationError";
    this.target = target;
  }
}

function decodeWithSchema<S extends Schema.Top>(
  target: "params" | "query" | "body",
  schema: S,
  raw: unknown,
): S["Type"] {
  const codec = Schema.toCodecJson(schema as unknown as Schema.Codec<unknown, unknown>);
  const decoded = Schema.decodeUnknownResult(codec)(raw);
  if (Result.isFailure(decoded)) {
    throw new ZelavisSchemaValidationError(target, decoded.failure.message);
  }
  return decoded.success as S["Type"];
}

function coerceQueryRecord(
  query: URLSearchParams,
  querySpec: Record<string, ZelavisRouteParamSchema> | undefined,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [key, value] of query.entries()) {
    const spec = querySpec?.[key];
    if (spec?.type === "number" || spec?.type === "integer") {
      const num = Number(value);
      out[key] = Number.isFinite(num) ? num : value;
    } else if (spec?.type === "boolean") {
      out[key] = value === "true" ? true : value === "false" ? false : value;
    } else {
      out[key] = value;
    }
  }
  return out;
}

export interface DefineOperationOptions<
  TService = unknown,
  TParams extends Schema.Top = Schema.Top,
  TQuery extends Schema.Top = Schema.Top,
  TBody extends Schema.Top = Schema.Top,
  TOutput extends Schema.Top = Schema.Top,
> {
  readonly id?: string;
  readonly operationId?: string;
  readonly method: ZelavisHttpMethod;
  readonly path: string;
  readonly summary?: string;
  readonly description?: string;
  readonly docstring?: string;
  readonly tags?: readonly string[];
  readonly access?: ZelavisAccessRequirement | readonly ZelavisAccessRequirement[];
  readonly schemas?: ZelavisOperationSchemas<TParams, TQuery, TBody, TOutput>;
  readonly mcp?: ZelavisRouteMcpMetadata;
  readonly maxRequestBodyBytes?: number;
  readonly meta?: Record<string, unknown>;
  readonly handler: (
    input: {
      readonly params: TParams["Type"];
      readonly query: TQuery["Type"];
      readonly body: TBody["Type"];
      readonly context: ZelavisRouteContext<TService>;
    },
  ) => Effect.Effect<TOutput["Type"], unknown> | Promise<TOutput["Type"]> | TOutput["Type"];
}

/**
 * Defines a typed Zelavis operation once with Effect `Schema` validation and
 * annotations, automatically producing a `ZelavisServerRoute` with complete
 * OpenAPI and MCP tool metadata.
 */
export function defineOperation<
  TService = unknown,
  TParams extends Schema.Top = Schema.Schema<Record<string, string>>,
  TQuery extends Schema.Top = Schema.Schema<Record<string, unknown>>,
  TBody extends Schema.Top = Schema.Schema<unknown>,
  TOutput extends Schema.Top = Schema.Schema<unknown>,
>(
  options: DefineOperationOptions<TService, TParams, TQuery, TBody, TOutput>,
): ZelavisServerRoute<TService> {
  const resolvedId = options.id ?? options.operationId ?? `${options.method.toLowerCase()}:${options.path}`;
  const fnDoc = extractFunctionDocstring(options.handler);
  const explicitDoc = options.docstring ? parseDocstring(options.docstring) : undefined;
  const mergedDoc = mergeDocstrings(explicitDoc, fnDoc);
  const spec = compileOperationSpec({
    id: resolvedId,
    operationId: options.operationId ?? resolvedId,
    method: options.method,
    path: options.path,
    summary: options.summary,
    description: options.description,
    docstring: mergedDoc,
    tags: options.tags,
    schemas: options.schemas,
    mcp: options.mcp,
  });

  return {
    id: resolvedId,
    method: options.method,
    path: options.path,
    ...(options.access ? { access: options.access } : {}),
    ...(options.maxRequestBodyBytes !== undefined ? { maxRequestBodyBytes: options.maxRequestBodyBytes } : {}),
    ...(options.meta ? { meta: options.meta } : {}),
    spec,
    handler: (context: ZelavisRouteContext<TService>): Promise<ZelavisRouteResponse> =>
      present(Effect.gen(function* () {
        const decodedInputs = yield* Effect.result(
          evaluate(() => ({
            params: options.schemas?.params
              ? decodeWithSchema("params", options.schemas.params, context.params)
              : (context.params as unknown),
            query: options.schemas?.query
              ? decodeWithSchema("query", options.schemas.query, coerceQueryRecord(context.query, spec.queryParams))
              : (coerceQueryRecord(context.query, spec.queryParams) as unknown),
            body: options.schemas?.body
              ? decodeWithSchema("body", options.schemas.body, context.body ?? {})
              : (context.body as unknown),
          })),
        );
        if (decodedInputs._tag === "Failure") {
          const error = unwrapFailure(decodedInputs.failure);
          if (error instanceof ZelavisSchemaValidationError) {
            return {
              status: error.status,
              body: { error: error.message, code: error.code, target: error.target },
            };
          }
          return yield* decodedInputs.failure;
        }
        const { params, query, body } = decodedInputs.success;
        const rawResult = options.handler({
          params: params as TParams["Type"],
          query: query as TQuery["Type"],
          body: body as TBody["Type"],
          context,
        });
        const value = Effect.isEffect(rawResult)
          ? yield* (rawResult as Effect.Effect<unknown, unknown>).pipe(
              Effect.mapError((err) => new IntegrationFailure(err)),
            )
          : yield* integrationValue(rawResult);
        return {
          status: 200,
          headers: { "content-type": "application/json" },
          body: value,
        };
      })),
  };
}
