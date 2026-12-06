import * as Effect from "effect/Effect";
import { evaluate, integration, present } from "../runtime/effect-boundary.js";
import type { ZelavisInterfaceLens } from "./registry.js";
import type {
  ZelavisCapabilityDescriptor,
  ZelavisCapabilityGraph,
  ZelavisInterfaceLensId,
} from "./types.js";

/**
 * Built-in SOAP (1.1 & 1.2) + WSDL 1.1 Interface Lens.
 *
 * Projects a canonical `ZelavisCapabilityGraph` into a WS-I Basic Profile
 * document/literal wrapped WSDL 1.1 contract with embedded XSD 1.0 schemas,
 * and executes SOAP 1.1 / 1.2 XML envelopes against the same capability
 * dispatch and authorization boundary used by REST, RPC, GraphQL, and MCP.
 *
 * Security & runtime invariants:
 * - Zero external dependencies; browser- and edge-safe.
 * - Strict XML input bounds (bytes, nesting depth, total nodes).
 * - DTD (`<!DOCTYPE`) and entity declarations (`<!ENTITY`) are unconditionally
 *   rejected to eliminate XXE and billion-laughs attacks.
 * - All async orchestration uses Effect v4 (`Effect.gen`, `present`, `integration`).
 */

export const SOAP_1_1_ENVELOPE_NS = "http://schemas.xmlsoap.org/soap/envelope/";
export const SOAP_1_2_ENVELOPE_NS = "http://www.w3.org/2003/05/soap-envelope";
export const WSDL_1_1_NS = "http://schemas.xmlsoap.org/wsdl/";
export const WSDL_SOAP_1_1_NS = "http://schemas.xmlsoap.org/wsdl/soap/";
export const XSD_NS = "http://www.w3.org/2001/XMLSchema";
export const XSI_NS = "http://www.w3.org/2001/XMLSchema-instance";
export const DEFAULT_SOAP_TARGET_NAMESPACE = "urn:zelavis:app:soap";

export const MAX_SOAP_BODY_BYTES = 256 * 1024;
export const MAX_XML_DEPTH = 24;
export const MAX_XML_NODES = 4096;

export type SoapProtocolVersion = "1.1" | "1.2";

export interface SoapOperationBinding {
  readonly operationName: string;
  readonly soapAction: string;
  readonly requestElementName: string;
  readonly responseElementName: string;
  readonly capability: ZelavisCapabilityDescriptor;
}

export interface SoapProjectionOptions {
  readonly targetNamespace?: string;
  readonly serviceName?: string;
  readonly portTypeName?: string;
  readonly bindingName?: string;
  readonly endpointUrl?: string;
}

export interface SoapProjection {
  readonly revision: string;
  readonly targetNamespace: string;
  readonly serviceName: string;
  readonly endpointUrl: string;
  readonly wsdl: string;
  readonly operations: ReadonlyMap<string, SoapOperationBinding>;
  readonly operationsByAction: ReadonlyMap<string, SoapOperationBinding>;
}

export interface SoapFaultDetail {
  readonly code: string;
  readonly message: string;
  readonly status?: number;
  readonly details?: unknown;
}

export interface SoapExecutionResponse {
  readonly status: number;
  readonly version: SoapProtocolVersion;
  readonly contentType: string;
  readonly xml: string;
  readonly fault?: SoapFaultDetail;
}

export interface SoapCapabilityInvokeResult {
  readonly status: number;
  readonly body: unknown;
}

export interface SoapExecutionContext {
  readonly projection: SoapProjection;
  readonly xmlBody: string;
  readonly soapActionHeader?: string | null;
  readonly contentTypeHeader?: string | null;
  readonly invokeCapability: (
    capability: ZelavisCapabilityDescriptor,
    args: Record<string, unknown>,
  ) => Promise<SoapCapabilityInvokeResult>;
}

interface XmlElementNode {
  readonly rawName: string;
  readonly prefix: string | undefined;
  readonly localName: string;
  readonly namespaceUri: string | undefined;
  readonly attributes: Readonly<Record<string, string>>;
  readonly children: readonly XmlElementNode[];
  readonly text: string;
}

class SoapFaultError extends Error {
  readonly code: "Client" | "Server";
  readonly httpStatus: number;
  readonly details?: unknown;

  constructor(
    code: "Client" | "Server",
    message: string,
    httpStatus?: number,
    details?: unknown,
  ) {
    super(message);
    this.name = "SoapFaultError";
    this.code = code;
    this.httpStatus = httpStatus ?? (code === "Client" ? 400 : 500);
    this.details = details;
  }
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isCapabilityVisibleOnLens(
  capability: ZelavisCapabilityDescriptor,
  lensId: ZelavisInterfaceLensId,
): boolean {
  const exposure = capability.exposure;
  if (!exposure) return true;
  if (exposure.enabled === false) return false;
  const lenses = exposure.lenses;
  if (!lenses) return true;
  if (lenses[lensId] === false) return false;
  return true;
}

function toPascalCase(input: string): string {
  const parts = input
    .replace(/[^a-zA-Z0-9]+/g, " ")
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  if (parts.length === 0) return "Operation";
  const joined = parts
    .map((part) => part[0]!.toUpperCase() + part.slice(1))
    .join("");
  return /^[A-Za-z_]/.test(joined) ? joined : `Op${joined}`;
}

function sanitizeXmlElementName(name: string): string {
  const cleaned = name.replace(/[^A-Za-z0-9._-]/g, "_");
  if (!cleaned) return "item";
  if (/^[A-Za-z_]/.test(cleaned) && !/^xml/i.test(cleaned)) {
    return cleaned;
  }
  return `_${cleaned}`;
}

export function escapeXmlText(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function deriveOperationBaseName(capability: ZelavisCapabilityDescriptor): string {
  if (capability.origin.kind === "collection") {
    const col = toPascalCase(capability.origin.collection);
    const action = toPascalCase(capability.action ?? capability.id);
    return `${action}${col}`;
  }
  if (capability.origin.kind === "workload") {
    const wName = toPascalCase(capability.origin.workloadName);
    if (capability.origin.workloadType === "function") return `Invoke${wName}`;
    if (capability.origin.workloadType === "job") return `Enqueue${wName}`;
    if (capability.origin.workloadType === "schedule") return `Trigger${wName}`;
    if (capability.origin.workloadType === "entity") {
      if (capability.action === "state") return `Get${wName}State`;
      if (capability.origin.messageTag) {
        return `Send${wName}${toPascalCase(capability.origin.messageTag)}`;
      }
      return `Send${wName}`;
    }
  }
  return toPascalCase(capability.id);
}

// ---------------------------------------------------------------------------
// Bounded, XXE-Safe XML Parser
// ---------------------------------------------------------------------------

function decodeXmlEntities(raw: string): string {
  return raw.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);/g, (_match, entity: string) => {
    if (entity === "amp") return "&";
    if (entity === "lt") return "<";
    if (entity === "gt") return ">";
    if (entity === "quot") return '"';
    if (entity === "apos") return "'";
    if (entity.startsWith("#x")) {
      const cp = Number.parseInt(entity.slice(2), 16);
      if (!Number.isFinite(cp) || cp <= 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) {
        throw new SoapFaultError("Client", `Invalid XML numeric character reference "&${entity};".`, 400);
      }
      return String.fromCodePoint(cp);
    }
    if (entity.startsWith("#")) {
      const cp = Number.parseInt(entity.slice(1), 10);
      if (!Number.isFinite(cp) || cp <= 0 || cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) {
        throw new SoapFaultError("Client", `Invalid XML numeric character reference "&${entity};".`, 400);
      }
      return String.fromCodePoint(cp);
    }
    throw new SoapFaultError("Client", `Unsupported XML entity "&${entity};".`, 400);
  });
}

function splitQualifiedName(rawName: string): { prefix: string | undefined; localName: string } {
  const colon = rawName.indexOf(":");
  if (colon === -1) return { prefix: undefined, localName: rawName };
  return {
    prefix: rawName.slice(0, colon),
    localName: rawName.slice(colon + 1),
  };
}

function isXmlWhitespace(ch: string): boolean {
  return ch === " " || ch === "\t" || ch === "\r" || ch === "\n";
}

function isXmlNameChar(ch: string): boolean {
  return /[A-Za-z0-9_.:-]/.test(ch);
}

/**
 * Parses a bounded XML document into an element tree.
 * Rejects `<!DOCTYPE` and `<!ENTITY` declarations unconditionally.
 */
export function parseXmlDocument(xml: string): XmlElementNode {
  const byteLength = new TextEncoder().encode(xml).byteLength;
  if (byteLength > MAX_SOAP_BODY_BYTES) {
    throw new SoapFaultError(
      "Client",
      `SOAP XML payload exceeds maximum allowed size of ${MAX_SOAP_BODY_BYTES} bytes.`,
      413,
    );
  }
  if (/<!\s*(DOCTYPE|ENTITY)\b/i.test(xml)) {
    throw new SoapFaultError(
      "Client",
      "XML DTD and ENTITY declarations are forbidden for security.",
      400,
    );
  }

  let pos = 0;
  const len = xml.length;
  let nodeCount = 0;

  const skipWhitespace = (): void => {
    while (pos < len && isXmlWhitespace(xml[pos]!)) pos += 1;
  };

  const skipMisc = (): void => {
    while (pos < len) {
      skipWhitespace();
      if (xml.startsWith("<?", pos)) {
        const end = xml.indexOf("?>", pos + 2);
        if (end === -1) {
          throw new SoapFaultError("Client", "Unterminated XML processing instruction.", 400);
        }
        pos = end + 2;
        continue;
      }
      if (xml.startsWith("<!--", pos)) {
        const end = xml.indexOf("-->", pos + 4);
        if (end === -1) {
          throw new SoapFaultError("Client", "Unterminated XML comment.", 400);
        }
        pos = end + 3;
        continue;
      }
      break;
    }
  };

  const readName = (): string => {
    const start = pos;
    while (pos < len && isXmlNameChar(xml[pos]!)) pos += 1;
    if (pos === start) {
      throw new SoapFaultError("Client", `Expected XML name at offset ${pos}.`, 400);
    }
    return xml.slice(start, pos);
  };

  const parseElement = (
    depth: number,
    inheritedNamespaces: Readonly<Record<string, string>>,
  ): XmlElementNode => {
    if (depth > MAX_XML_DEPTH) {
      throw new SoapFaultError(
        "Client",
        `XML nesting depth exceeds maximum allowed depth of ${MAX_XML_DEPTH}.`,
        400,
      );
    }
    nodeCount += 1;
    if (nodeCount > MAX_XML_NODES) {
      throw new SoapFaultError(
        "Client",
        `XML document exceeds maximum allowed node count of ${MAX_XML_NODES}.`,
        400,
      );
    }

    if (xml[pos] !== "<") {
      throw new SoapFaultError("Client", `Expected '<' at offset ${pos}.`, 400);
    }
    pos += 1;
    const rawName = readName();
    const attributes: Record<string, string> = {};
    const namespaces: Record<string, string> = { ...inheritedNamespaces };

    while (pos < len) {
      skipWhitespace();
      if (xml.startsWith("/>", pos)) {
        pos += 2;
        const { prefix, localName } = splitQualifiedName(rawName);
        const namespaceUri = prefix !== undefined ? namespaces[prefix] : namespaces[""];
        return { rawName, prefix, localName, namespaceUri, attributes, children: [], text: "" };
      }
      if (xml[pos] === ">") {
        pos += 1;
        break;
      }
      const attrName = readName();
      skipWhitespace();
      if (xml[pos] !== "=") {
        throw new SoapFaultError("Client", `Expected '=' after attribute "${attrName}".`, 400);
      }
      pos += 1;
      skipWhitespace();
      const quote = xml[pos];
      if (quote !== '"' && quote !== "'") {
        throw new SoapFaultError("Client", `Expected quoted attribute value for "${attrName}".`, 400);
      }
      pos += 1;
      const valStart = pos;
      const valEnd = xml.indexOf(quote, valStart);
      if (valEnd === -1) {
        throw new SoapFaultError("Client", `Unterminated attribute value for "${attrName}".`, 400);
      }
      const rawValue = xml.slice(valStart, valEnd);
      pos = valEnd + 1;
      const decodedValue = decodeXmlEntities(rawValue);
      attributes[attrName] = decodedValue;
      if (attrName === "xmlns") {
        namespaces[""] = decodedValue;
      } else if (attrName.startsWith("xmlns:")) {
        namespaces[attrName.slice(6)] = decodedValue;
      }
    }

    const children: XmlElementNode[] = [];
    const textParts: string[] = [];

    while (pos < len) {
      if (xml.startsWith("</", pos)) {
        pos += 2;
        const closeName = readName();
        skipWhitespace();
        if (xml[pos] !== ">") {
          throw new SoapFaultError("Client", `Expected '>' closing tag "</${closeName}".`, 400);
        }
        pos += 1;
        if (closeName !== rawName) {
          throw new SoapFaultError(
            "Client",
            `Mismatched closing tag "</${closeName}>" for "<${rawName}>".`,
            400,
          );
        }
        const { prefix, localName } = splitQualifiedName(rawName);
        const namespaceUri = prefix !== undefined ? namespaces[prefix] : namespaces[""];
        return {
          rawName,
          prefix,
          localName,
          namespaceUri,
          attributes,
          children,
          text: textParts.join(""),
        };
      }
      if (xml.startsWith("<!--", pos)) {
        const end = xml.indexOf("-->", pos + 4);
        if (end === -1) {
          throw new SoapFaultError("Client", "Unterminated XML comment.", 400);
        }
        pos = end + 3;
        continue;
      }
      if (xml.startsWith("<![CDATA[", pos)) {
        const end = xml.indexOf("]]>", pos + 9);
        if (end === -1) {
          throw new SoapFaultError("Client", "Unterminated XML CDATA section.", 400);
        }
        textParts.push(xml.slice(pos + 9, end));
        pos = end + 3;
        continue;
      }
      if (xml[pos] === "<") {
        children.push(parseElement(depth + 1, namespaces));
        continue;
      }
      const nextTag = xml.indexOf("<", pos);
      if (nextTag === -1) {
        throw new SoapFaultError("Client", `Unexpected end of XML inside "<${rawName}>".`, 400);
      }
      const chunk = xml.slice(pos, nextTag);
      pos = nextTag;
      textParts.push(decodeXmlEntities(chunk));
    }

    throw new SoapFaultError("Client", `Unclosed XML element "<${rawName}>".`, 400);
  };

  skipMisc();
  if (pos >= len || xml[pos] !== "<") {
    throw new SoapFaultError("Client", "Empty or invalid XML document: missing root element.", 400);
  }
  const root = parseElement(1, { xml: "http://www.w3.org/XML/1998/namespace" });
  skipMisc();
  if (pos < len) {
    throw new SoapFaultError("Client", "Unexpected trailing content after root XML element.", 400);
  }
  return root;
}

// ---------------------------------------------------------------------------
// JSON Schema -> XSD 1.0 & WSDL 1.1 Projection
// ---------------------------------------------------------------------------

function xsdPrimitiveForSchema(schema: Record<string, unknown>): string | undefined {
  const type = schema.type;
  if (type === "string") return "xsd:string";
  if (type === "integer") return "xsd:integer";
  if (type === "number") return "xsd:double";
  if (type === "boolean") return "xsd:boolean";
  return undefined;
}

function renderXsdElement(
  name: string,
  schema: unknown,
  required: boolean,
  indent: string,
  depth = 0,
): string {
  const safeName = sanitizeXmlElementName(name);
  const minOccurs = required ? "1" : "0";
  if (!isPlainObject(schema) || depth > 8) {
    return `${indent}<xsd:element name="${escapeXmlText(safeName)}" type="xsd:anyType" minOccurs="${minOccurs}" nillable="true"/>`;
  }

  const primitive = xsdPrimitiveForSchema(schema);
  if (primitive) {
    return `${indent}<xsd:element name="${escapeXmlText(safeName)}" type="${primitive}" minOccurs="${minOccurs}" nillable="true"/>`;
  }

  if (schema.type === "array") {
    const itemSchema = schema.items;
    const itemPrim = isPlainObject(itemSchema) ? xsdPrimitiveForSchema(itemSchema) : undefined;
    if (itemPrim) {
      return `${indent}<xsd:element name="${escapeXmlText(safeName)}" type="${itemPrim}" minOccurs="${minOccurs}" maxOccurs="unbounded" nillable="true"/>`;
    }
    return [
      `${indent}<xsd:element name="${escapeXmlText(safeName)}" minOccurs="${minOccurs}" maxOccurs="unbounded" nillable="true">`,
      `${indent}  <xsd:complexType>`,
      `${indent}    <xsd:sequence>`,
      `${indent}      <xsd:any minOccurs="0" maxOccurs="unbounded" processContents="lax"/>`,
      `${indent}    </xsd:sequence>`,
      `${indent}  </xsd:complexType>`,
      `${indent}</xsd:element>`,
    ].join("\n");
  }

  if (schema.type === "object" && isPlainObject(schema.properties)) {
    const props = schema.properties;
    const reqSet = new Set(Array.isArray(schema.required) ? schema.required.filter((r): r is string => typeof r === "string") : []);
    const entries = Object.entries(props);
    if (entries.length === 0) {
      return `${indent}<xsd:element name="${escapeXmlText(safeName)}" type="xsd:anyType" minOccurs="${minOccurs}" nillable="true"/>`;
    }
    const inner = entries
      .map(([propName, propSchema]) =>
        renderXsdElement(propName, propSchema, reqSet.has(propName), `${indent}      `, depth + 1),
      )
      .join("\n");
    return [
      `${indent}<xsd:element name="${escapeXmlText(safeName)}" minOccurs="${minOccurs}" nillable="true">`,
      `${indent}  <xsd:complexType>`,
      `${indent}    <xsd:sequence>`,
      inner,
      `${indent}    </xsd:sequence>`,
      `${indent}  </xsd:complexType>`,
      `${indent}</xsd:element>`,
    ].join("\n");
  }

  return `${indent}<xsd:element name="${escapeXmlText(safeName)}" type="xsd:anyType" minOccurs="${minOccurs}" nillable="true"/>`;
}

function renderOperationRequestXsd(binding: SoapOperationBinding): string {
  const input = binding.capability.input.combinedJsonSchema;
  const props = isPlainObject(input) && isPlainObject(input.properties) ? input.properties : {};
  const reqSet = new Set(
    isPlainObject(input) && Array.isArray(input.required)
      ? input.required.filter((r): r is string => typeof r === "string")
      : [],
  );
  const entries = Object.entries(props);
  if (entries.length === 0) {
    return [
      `      <xsd:element name="${escapeXmlText(binding.requestElementName)}">`,
      `        <xsd:complexType/>`,
      `      </xsd:element>`,
    ].join("\n");
  }
  const fields = entries
    .map(([name, schema]) => renderXsdElement(name, schema, reqSet.has(name), "            ", 0))
    .join("\n");
  return [
    `      <xsd:element name="${escapeXmlText(binding.requestElementName)}">`,
    `        <xsd:complexType>`,
    `          <xsd:sequence>`,
    fields,
    `          </xsd:sequence>`,
    `        </xsd:complexType>`,
    `      </xsd:element>`,
  ].join("\n");
}

function renderOperationResponseXsd(binding: SoapOperationBinding): string {
  return [
    `      <xsd:element name="${escapeXmlText(binding.responseElementName)}">`,
    `        <xsd:complexType>`,
    `          <xsd:sequence>`,
    `            <xsd:element name="result" type="xsd:anyType" minOccurs="0" nillable="true"/>`,
    `          </xsd:sequence>`,
    `        </xsd:complexType>`,
    `      </xsd:element>`,
  ].join("\n");
}

export function projectGraphToSoap(
  graph: ZelavisCapabilityGraph,
  options?: SoapProjectionOptions,
): SoapProjection {
  const targetNamespace = options?.targetNamespace ?? DEFAULT_SOAP_TARGET_NAMESPACE;
  const serviceName = options?.serviceName ?? "ZelavisAppService";
  const portTypeName = options?.portTypeName ?? "ZelavisAppPortType";
  const bindingName = options?.bindingName ?? "ZelavisAppSoapBinding";
  const endpointUrl = options?.endpointUrl ?? "/zelavis/api/v1/app/soap";

  const operations = new Map<string, SoapOperationBinding>();
  const operationsByAction = new Map<string, SoapOperationBinding>();
  const usedNames = new Set<string>();

  for (const capability of graph.capabilities) {
    if (!isCapabilityVisibleOnLens(capability, "soap")) continue;
    const baseName = deriveOperationBaseName(capability);
    let opName = baseName;
    let suffix = 2;
    while (usedNames.has(opName)) {
      opName = `${baseName}${suffix}`;
      suffix += 1;
    }
    usedNames.add(opName);
    const soapAction = `${targetNamespace}#${opName}`;
    const binding: SoapOperationBinding = {
      operationName: opName,
      soapAction,
      requestElementName: opName,
      responseElementName: `${opName}Response`,
      capability,
    };
    operations.set(opName, binding);
    operationsByAction.set(soapAction, binding);
  }

  const ordered = [...operations.values()];
  const xsdElements = ordered
    .flatMap((binding) => [renderOperationRequestXsd(binding), renderOperationResponseXsd(binding)])
    .join("\n");

  const messages = ordered
    .flatMap((binding) => [
      `  <wsdl:message name="${escapeXmlText(binding.operationName)}Request">`,
      `    <wsdl:part name="parameters" element="tns:${escapeXmlText(binding.requestElementName)}"/>`,
      `  </wsdl:message>`,
      `  <wsdl:message name="${escapeXmlText(binding.operationName)}Response">`,
      `    <wsdl:part name="parameters" element="tns:${escapeXmlText(binding.responseElementName)}"/>`,
      `  </wsdl:message>`,
    ])
    .join("\n");

  const portTypeOps = ordered
    .map((binding) => {
      const docText = binding.capability.description ?? binding.capability.summary ?? "";
      return [
        `    <wsdl:operation name="${escapeXmlText(binding.operationName)}">`,
        ...(docText ? [`      <wsdl:documentation>${escapeXmlText(docText)}</wsdl:documentation>`] : []),
        `      <wsdl:input message="tns:${escapeXmlText(binding.operationName)}Request"/>`,
        `      <wsdl:output message="tns:${escapeXmlText(binding.operationName)}Response"/>`,
        `    </wsdl:operation>`,
      ].join("\n");
    })
    .join("\n");

  const bindingOps = ordered
    .map((binding) =>
      [
        `    <wsdl:operation name="${escapeXmlText(binding.operationName)}">`,
        `      <soap:operation soapAction="${escapeXmlText(binding.soapAction)}" style="document"/>`,
        `      <wsdl:input><soap:body use="literal"/></wsdl:input>`,
        `      <wsdl:output><soap:body use="literal"/></wsdl:output>`,
        `    </wsdl:operation>`,
      ].join("\n"),
    )
    .join("\n");

  const wsdl = [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<wsdl:definitions`,
    `  name="${escapeXmlText(serviceName)}"`,
    `  targetNamespace="${escapeXmlText(targetNamespace)}"`,
    `  xmlns:tns="${escapeXmlText(targetNamespace)}"`,
    `  xmlns:wsdl="${WSDL_1_1_NS}"`,
    `  xmlns:soap="${WSDL_SOAP_1_1_NS}"`,
    `  xmlns:xsd="${XSD_NS}">`,
    `  <wsdl:types>`,
    `    <xsd:schema targetNamespace="${escapeXmlText(targetNamespace)}" elementFormDefault="qualified">`,
    ...(xsdElements ? [xsdElements] : []),
    `    </xsd:schema>`,
    `  </wsdl:types>`,
    ...(messages ? [messages] : []),
    `  <wsdl:portType name="${escapeXmlText(portTypeName)}">`,
    ...(portTypeOps ? [portTypeOps] : []),
    `  </wsdl:portType>`,
    `  <wsdl:binding name="${escapeXmlText(bindingName)}" type="tns:${escapeXmlText(portTypeName)}">`,
    `    <soap:binding style="document" transport="http://schemas.xmlsoap.org/soap/http"/>`,
    ...(bindingOps ? [bindingOps] : []),
    `  </wsdl:binding>`,
    `  <wsdl:service name="${escapeXmlText(serviceName)}">`,
    `    <wsdl:port name="${escapeXmlText(serviceName)}Port" binding="tns:${escapeXmlText(bindingName)}">`,
    `      <soap:address location="${escapeXmlText(endpointUrl)}"/>`,
    `    </wsdl:port>`,
    `  </wsdl:service>`,
    `</wsdl:definitions>`,
    "",
  ].join("\n");

  return {
    revision: graph.revision,
    targetNamespace,
    serviceName,
    endpointUrl,
    wsdl,
    operations,
    operationsByAction,
  };
}

export const soapInterfaceLens: ZelavisInterfaceLens<SoapProjection, SoapProjectionOptions> = {
  id: "soap",
  description: "Projects the Capability Graph into a WSDL 1.1 / XSD 1.0 contract and SOAP 1.1 / 1.2 operation bindings.",
  project: projectGraphToSoap,
};

// ---------------------------------------------------------------------------
// XML <-> JSON Coercion & SOAP Envelope Builders
// ---------------------------------------------------------------------------

function isXsiNil(node: XmlElementNode): boolean {
  for (const [attr, val] of Object.entries(node.attributes)) {
    if ((attr === "xsi:nil" || attr.endsWith(":nil")) && (val === "true" || val === "1")) {
      return true;
    }
  }
  return false;
}

function decodeXmlValue(node: XmlElementNode, schema?: unknown): unknown {
  if (isXsiNil(node)) return null;
  const objSchema = isPlainObject(schema) ? schema : undefined;
  const schemaType = objSchema?.type;

  if (schemaType === "boolean") {
    const trimmed = node.text.trim().toLowerCase();
    if (trimmed === "true" || trimmed === "1") return true;
    if (trimmed === "false" || trimmed === "0") return false;
    throw new SoapFaultError("Client", `Invalid boolean value "${node.text.trim()}" for <${node.localName}>.`, 400);
  }
  if (schemaType === "integer" || schemaType === "number") {
    const trimmed = node.text.trim();
    const num = Number(trimmed);
    if (!trimmed || !Number.isFinite(num)) {
      throw new SoapFaultError("Client", `Invalid numeric value "${trimmed}" for <${node.localName}>.`, 400);
    }
    if (schemaType === "integer" && !Number.isInteger(num)) {
      throw new SoapFaultError("Client", `Invalid integer value "${trimmed}" for <${node.localName}>.`, 400);
    }
    return num;
  }
  if (schemaType === "string") {
    return node.text;
  }
  if (schemaType === "array") {
    const itemSchema = objSchema?.items;
    if (node.children.length > 0) {
      return node.children.map((child) => decodeXmlValue(child, itemSchema));
    }
    const trimmed = node.text.trim();
    if (!trimmed) return [];
    return [decodeXmlValue(node, itemSchema)];
  }
  if (schemaType === "object") {
    if (node.children.length === 0) {
      const trimmed = node.text.trim();
      if (!trimmed) return {};
      if (trimmed.startsWith("{")) {
        const parsed = decodeJsonSafely(trimmed);
        if (isPlainObject(parsed)) return parsed;
      }
      return {};
    }
    return decodeXmlChildrenToObject(node.children, objSchema);
  }

  // Schema-free / untyped decoding
  if (node.children.length > 0) {
    // If all children are <item>, decode as an array
    if (node.children.every((child) => child.localName === "item")) {
      return node.children.map((child) => decodeXmlValue(child));
    }
    return decodeXmlChildrenToObject(node.children);
  }

  const trimmed = node.text.trim();
  if (trimmed === "true") return true;
  if (trimmed === "false") return false;
  if (/^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/.test(trimmed)) {
    const num = Number(trimmed);
    if (Number.isFinite(num)) return num;
  }
  return node.text;
}

function decodeJsonSafely(text: string): unknown {
  const parsed = Effect.runSync(Effect.result(evaluate((): unknown => JSON.parse(text))));
  return parsed._tag === "Success" ? parsed.success : undefined;
}

function decodeXmlChildrenToObject(
  children: readonly XmlElementNode[],
  objectSchema?: Record<string, unknown>,
): Record<string, unknown> {
  const properties = isPlainObject(objectSchema?.properties) ? objectSchema.properties : undefined;
  const grouped = new Map<string, XmlElementNode[]>();
  for (const child of children) {
    const list = grouped.get(child.localName) ?? [];
    list.push(child);
    grouped.set(child.localName, list);
  }
  const result: Record<string, unknown> = {};
  for (const [key, nodes] of grouped.entries()) {
    const propSchema = properties?.[key];
    const propObj = isPlainObject(propSchema) ? propSchema : undefined;
    if (propObj?.type === "array") {
      if (nodes.length === 1 && nodes[0]!.children.length > 0 && nodes[0]!.children.every((c) => c.localName === "item")) {
        result[key] = nodes[0]!.children.map((c) => decodeXmlValue(c, propObj.items));
      } else {
        result[key] = nodes.map((n) => decodeXmlValue(n, propObj.items));
      }
    } else if (nodes.length === 1) {
      result[key] = decodeXmlValue(nodes[0]!, propSchema);
    } else {
      result[key] = nodes.map((n) => decodeXmlValue(n, propSchema));
    }
  }
  return result;
}

export function serializeValueToXml(tagName: string, value: unknown, depth = 0): string {
  const safeTag = sanitizeXmlElementName(tagName);
  if (depth > MAX_XML_DEPTH) {
    return `<${safeTag}/>`;
  }
  if (value === null || value === undefined) {
    return `<${safeTag} xsi:nil="true"/>`;
  }
  if (typeof value === "string") {
    return `<${safeTag}>${escapeXmlText(value)}</${safeTag}>`;
  }
  if (typeof value === "number" || typeof value === "boolean") {
    return `<${safeTag}>${String(value)}</${safeTag}>`;
  }
  if (Array.isArray(value)) {
    if (value.length === 0) return `<${safeTag}/>`;
    const items = value.map((item) => serializeValueToXml("item", item, depth + 1)).join("");
    return `<${safeTag}>${items}</${safeTag}>`;
  }
  if (isPlainObject(value)) {
    const entries = Object.entries(value);
    if (entries.length === 0) return `<${safeTag}/>`;
    const inner = entries
      .map(([k, v]) => serializeValueToXml(k, v, depth + 1))
      .join("");
    return `<${safeTag}>${inner}</${safeTag}>`;
  }
  return `<${safeTag}>${escapeXmlText(String(value))}</${safeTag}>`;
}

export function formatSoapFaultEnvelope(
  version: SoapProtocolVersion,
  fault: {
    readonly code: "Client" | "Server";
    readonly message: string;
    readonly status?: number;
    readonly details?: unknown;
  },
): string {
  const envNs = version === "1.2" ? SOAP_1_2_ENVELOPE_NS : SOAP_1_1_ENVELOPE_NS;
  if (version === "1.2") {
    const soapCode = fault.code === "Client" ? "soap:Sender" : "soap:Receiver";
    const detailXml = fault.details !== undefined
      ? `<soap:Detail>${serializeValueToXml("error", fault.details)}</soap:Detail>`
      : "";
    return [
      `<?xml version="1.0" encoding="UTF-8"?>`,
      `<soap:Envelope xmlns:soap="${envNs}" xmlns:xsi="${XSI_NS}">`,
      `  <soap:Body>`,
      `    <soap:Fault>`,
      `      <soap:Code><soap:Value>${soapCode}</soap:Value></soap:Code>`,
      `      <soap:Reason><soap:Text xml:lang="en">${escapeXmlText(fault.message)}</soap:Text></soap:Reason>`,
      ...(detailXml ? [`      ${detailXml}`] : []),
      `    </soap:Fault>`,
      `  </soap:Body>`,
      `</soap:Envelope>`,
    ].join("\n");
  }
  const soapCode = fault.code === "Client" ? "soap:Client" : "soap:Server";
  const detailXml = fault.details !== undefined
    ? `<detail>${serializeValueToXml("error", fault.details)}</detail>`
    : "";
  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<soap:Envelope xmlns:soap="${envNs}" xmlns:xsi="${XSI_NS}">`,
    `  <soap:Body>`,
    `    <soap:Fault>`,
    `      <faultcode>${soapCode}</faultcode>`,
    `      <faultstring>${escapeXmlText(fault.message)}</faultstring>`,
    ...(detailXml ? [`      ${detailXml}`] : []),
    `    </soap:Fault>`,
    `  </soap:Body>`,
    `</soap:Envelope>`,
  ].join("\n");
}

export function buildSoapRequestEnvelope(
  operationName: string,
  args: Readonly<Record<string, unknown>> = {},
  options?: {
    readonly version?: SoapProtocolVersion;
    readonly targetNamespace?: string;
  },
): string {
  const version = options?.version ?? "1.1";
  const envNs = version === "1.2" ? SOAP_1_2_ENVELOPE_NS : SOAP_1_1_ENVELOPE_NS;
  const targetNs = options?.targetNamespace ?? DEFAULT_SOAP_TARGET_NAMESPACE;
  const safeOp = sanitizeXmlElementName(operationName);
  const inner = Object.entries(args)
    .map(([key, value]) => serializeValueToXml(key, value, 1))
    .join("");
  return [
    `<?xml version="1.0" encoding="UTF-8"?>`,
    `<soap:Envelope xmlns:soap="${envNs}" xmlns:xsi="${XSI_NS}" xmlns:tns="${escapeXmlText(targetNs)}">`,
    `  <soap:Body>`,
    `    <tns:${safeOp}>${inner}</tns:${safeOp}>`,
    `  </soap:Body>`,
    `</soap:Envelope>`,
  ].join("\n");
}

export function parseSoapResponseEnvelope(xml: string): {
  readonly version: SoapProtocolVersion;
  readonly result?: unknown;
  readonly fault?: SoapFaultDetail;
} {
  const root = parseXmlDocument(xml);
  const version: SoapProtocolVersion = root.namespaceUri === SOAP_1_2_ENVELOPE_NS ? "1.2" : "1.1";
  const body = root.children.find((child) => child.localName === "Body");
  if (!body || body.children.length === 0) {
    return { version, result: null };
  }
  const first = body.children[0]!;
  if (first.localName === "Fault") {
    if (version === "1.2") {
      const codeNode = first.children.find((c) => c.localName === "Code");
      const valNode = codeNode?.children.find((c) => c.localName === "Value");
      const reasonNode = first.children.find((c) => c.localName === "Reason");
      const textNode = reasonNode?.children.find((c) => c.localName === "Text");
      const detailNode = first.children.find((c) => c.localName === "Detail");
      return {
        version,
        fault: {
          code: valNode?.text.trim() ?? "soap:Receiver",
          message: textNode?.text.trim() ?? "SOAP Fault",
          ...(detailNode ? { details: decodeXmlValue(detailNode) } : {}),
        },
      };
    }
    const codeNode = first.children.find((c) => c.localName === "faultcode");
    const stringNode = first.children.find((c) => c.localName === "faultstring");
    const detailNode = first.children.find((c) => c.localName === "detail");
    return {
      version,
      fault: {
        code: codeNode?.text.trim() ?? "soap:Server",
        message: stringNode?.text.trim() ?? "SOAP Fault",
        ...(detailNode ? { details: decodeXmlValue(detailNode) } : {}),
      },
    };
  }

  const resultNode = first.children.find((c) => c.localName === "result");
  if (resultNode) {
    return { version, result: decodeXmlValue(resultNode) };
  }
  return { version, result: decodeXmlValue(first) };
}

function detectVersionFromContentType(contentType: string | null | undefined): SoapProtocolVersion {
  if (contentType && contentType.toLowerCase().includes("application/soap+xml")) {
    return "1.2";
  }
  return "1.1";
}

function contentTypeForSoapVersion(version: SoapProtocolVersion): string {
  return version === "1.2"
    ? "application/soap+xml; charset=utf-8"
    : "text/xml; charset=utf-8";
}

function extractSoapAction(
  soapActionHeader: string | null | undefined,
  contentTypeHeader: string | null | undefined,
): string | undefined {
  if (soapActionHeader && soapActionHeader.trim().length > 0) {
    return soapActionHeader.trim().replace(/^"(.*)"$/, "$1");
  }
  if (contentTypeHeader) {
    const match = /;\s*action\s*=\s*"?([^";]+)"?/i.exec(contentTypeHeader);
    if (match?.[1]) return match[1].trim();
  }
  return undefined;
}

function extractErrorMessage(body: unknown, status: number): string {
  if (isPlainObject(body)) {
    if (typeof body.error === "string" && body.error.trim()) return body.error;
    if (typeof body.message === "string" && body.message.trim()) return body.message;
  }
  return `Operation failed with HTTP ${status}.`;
}

// ---------------------------------------------------------------------------
// SOAP 1.1 / 1.2 Request Executor (Effect-Orchestrated)
// ---------------------------------------------------------------------------

export function executeSoapRequest(ctx: SoapExecutionContext): Promise<SoapExecutionResponse> {
  return present(
    Effect.gen(function* () {
      let version: SoapProtocolVersion = detectVersionFromContentType(ctx.contentTypeHeader);

      const parseResult = yield* Effect.result(
        evaluate(() => parseXmlDocument(ctx.xmlBody)),
      );
      if (parseResult._tag === "Failure") {
        const err = parseResult.failure;
        const faultErr = err instanceof SoapFaultError
          ? err
          : new SoapFaultError("Client", err instanceof Error ? err.message : String(err), 400);
        return {
          status: faultErr.httpStatus,
          version,
          contentType: contentTypeForSoapVersion(version),
          xml: formatSoapFaultEnvelope(version, {
            code: faultErr.code,
            message: faultErr.message,
            status: faultErr.httpStatus,
          }),
          fault: { code: faultErr.code, message: faultErr.message, status: faultErr.httpStatus },
        };
      }

      const root = parseResult.success;
      if (root.localName !== "Envelope") {
        const message = `Expected SOAP <Envelope> root element, received <${root.rawName}>.`;
        return {
          status: 400,
          version,
          contentType: contentTypeForSoapVersion(version),
          xml: formatSoapFaultEnvelope(version, { code: "Client", message, status: 400 }),
          fault: { code: "Client", message, status: 400 },
        };
      }

      if (root.namespaceUri === SOAP_1_2_ENVELOPE_NS) {
        version = "1.2";
      } else if (root.namespaceUri === SOAP_1_1_ENVELOPE_NS) {
        version = "1.1";
      } else {
        const message = `Unsupported SOAP Envelope namespace "${root.namespaceUri ?? ""}".`;
        return {
          status: 400,
          version,
          contentType: contentTypeForSoapVersion(version),
          xml: formatSoapFaultEnvelope(version, { code: "Client", message, status: 400 }),
          fault: { code: "Client", message, status: 400 },
        };
      }

      const bodyNode = root.children.find(
        (child) =>
          child.localName === "Body" &&
          (child.namespaceUri === root.namespaceUri || child.namespaceUri === undefined),
      );
      if (!bodyNode || bodyNode.children.length === 0) {
        const message = "SOAP Envelope is missing a <Body> operation element.";
        return {
          status: 400,
          version,
          contentType: contentTypeForSoapVersion(version),
          xml: formatSoapFaultEnvelope(version, { code: "Client", message, status: 400 }),
          fault: { code: "Client", message, status: 400 },
        };
      }

      const opElement = bodyNode.children[0]!;
      const soapAction = extractSoapAction(ctx.soapActionHeader, ctx.contentTypeHeader);
      const binding =
        ctx.projection.operations.get(opElement.localName) ??
        (soapAction ? ctx.projection.operationsByAction.get(soapAction) : undefined);

      if (!binding) {
        const message = `Unknown SOAP operation "${opElement.localName}".`;
        return {
          status: 404,
          version,
          contentType: contentTypeForSoapVersion(version),
          xml: formatSoapFaultEnvelope(version, { code: "Client", message, status: 404 }),
          fault: { code: "Client", message, status: 404 },
        };
      }

      const decodeAttempt = yield* Effect.result(
        evaluate(() =>
          decodeXmlChildrenToObject(
            opElement.children,
            binding.capability.input.combinedJsonSchema,
          ),
        ),
      );
      if (decodeAttempt._tag === "Failure") {
        const err = decodeAttempt.failure;
        const message = err instanceof Error ? err.message : String(err);
        return {
          status: 400,
          version,
          contentType: contentTypeForSoapVersion(version),
          xml: formatSoapFaultEnvelope(version, { code: "Client", message, status: 400 }),
          fault: { code: "Client", message, status: 400 },
        };
      }

      const invokeAttempt = yield* Effect.result(
        integration(() => ctx.invokeCapability(binding.capability, decodeAttempt.success)),
      );
      if (invokeAttempt._tag === "Failure") {
        const err = invokeAttempt.failure;
        const message = err instanceof Error ? err.message : String(err);
        return {
          status: 500,
          version,
          contentType: contentTypeForSoapVersion(version),
          xml: formatSoapFaultEnvelope(version, { code: "Server", message, status: 500 }),
          fault: { code: "Server", message, status: 500 },
        };
      }

      const invocation = invokeAttempt.success;
      if (invocation.status >= 400) {
        const faultCode: "Client" | "Server" = invocation.status >= 500 ? "Server" : "Client";
        const message = extractErrorMessage(invocation.body, invocation.status);
        return {
          status: invocation.status,
          version,
          contentType: contentTypeForSoapVersion(version),
          xml: formatSoapFaultEnvelope(version, {
            code: faultCode,
            message,
            status: invocation.status,
            details: invocation.body,
          }),
          fault: {
            code: faultCode,
            message,
            status: invocation.status,
            details: invocation.body,
          },
        };
      }

      const envNs = version === "1.2" ? SOAP_1_2_ENVELOPE_NS : SOAP_1_1_ENVELOPE_NS;
      const responseXml = [
        `<?xml version="1.0" encoding="UTF-8"?>`,
        `<soap:Envelope xmlns:soap="${envNs}" xmlns:xsi="${XSI_NS}" xmlns:tns="${escapeXmlText(ctx.projection.targetNamespace)}">`,
        `  <soap:Body>`,
        `    <tns:${escapeXmlText(binding.responseElementName)}>`,
        `      ${serializeValueToXml("result", invocation.body, 2)}`,
        `    </tns:${escapeXmlText(binding.responseElementName)}>`,
        `  </soap:Body>`,
        `</soap:Envelope>`,
      ].join("\n");

      return {
        status: 200,
        version,
        contentType: contentTypeForSoapVersion(version),
        xml: responseXml,
      };
    }),
  );
}
