import type { CollectionFieldEntry } from "./field-types.js";

type FieldDefinition = CollectionFieldEntry["field"];

/**
 * Pure, runtime-neutral data-aware schema diff and migration impact preview.
 *
 * Compares an active collection schema against a proposed draft and inspects
 * sampled or live documents to quantify breaking vs safe changes before activation.
 */

export type SchemaFieldDiffKind =
  | "added"
  | "removed"
  | "type-changed"
  | "required-tightened"
  | "required-relaxed"
  | "options-changed"
  | "metadata-changed";

export type SchemaChangeSeverity = "safe" | "warning" | "breaking";

export interface SchemaDiffDocumentSample {
  readonly id: string;
  readonly data: Readonly<Record<string, unknown>>;
}

export interface SchemaFieldDiffEntry {
  readonly field: string;
  readonly kind: SchemaFieldDiffKind;
  readonly severity: SchemaChangeSeverity;
  readonly previousType?: string;
  readonly nextType?: string;
  readonly summary: string;
  readonly affectedDocuments: number;
  readonly sampleAffectedIds: readonly string[];
}

export interface SchemaMigrationPreview {
  readonly changes: readonly SchemaFieldDiffEntry[];
  readonly hasBreakingChanges: boolean;
  readonly totalAffectedDocuments: number;
  readonly inspectedDocuments: number;
  readonly summary: string;
}

const MAX_SAMPLE_IDS = 10;

const SAFE_TYPE_WIDENINGS = new Set([
  "IntegerField->NumberField",
  "TextField->LongTextField",
  "TextField->RichTextField",
  "SlugField->TextField",
  "UrlField->TextField",
]);

function isMissingValue(value: unknown): boolean {
  return value === undefined || value === null || value === "";
}

function valueMatchesFieldType(value: unknown, field: FieldDefinition): boolean {
  if (value === undefined || value === null) return !field.required;
  switch (field._tag) {
    case "TextField":
    case "LongTextField":
    case "RichTextField":
    case "SlugField":
    case "UrlField":
    case "DateTimeField":
    case "ReferenceField":
      return typeof value === "string";
    case "NumberField":
      return typeof value === "number" && Number.isFinite(value);
    case "IntegerField":
      return typeof value === "number" && Number.isInteger(value);
    case "BooleanField":
      return typeof value === "boolean";
    case "SelectField":
      return typeof value === "string" && field.options.includes(value);
    case "MultiSelectField":
      return Array.isArray(value) && value.every((item) => typeof item === "string" && field.options.includes(item));
    case "RepeaterField":
      return Array.isArray(value);
    case "VectorField":
      return Array.isArray(value) && value.every((item) => typeof item === "number");
    case "FileField":
    case "ImageField":
    case "AudioField":
    case "VideoField":
    case "GeometryField":
      return typeof value === "object" && !Array.isArray(value);
    case "JsonField":
      return true;
    default:
      return true;
  }
}

function collectAffected(
  documents: readonly SchemaDiffDocumentSample[],
  predicate: (doc: SchemaDiffDocumentSample) => boolean,
): { readonly count: number; readonly sampleIds: readonly string[] } {
  let count = 0;
  const sampleIds: string[] = [];
  for (const doc of documents) {
    if (predicate(doc)) {
      count += 1;
      if (sampleIds.length < MAX_SAMPLE_IDS) sampleIds.push(doc.id);
    }
  }
  return { count, sampleIds };
}

function fieldOptions(field: FieldDefinition): readonly string[] | undefined {
  if (field._tag === "SelectField" || field._tag === "MultiSelectField") {
    return field.options;
  }
  return undefined;
}

export function diffCollectionSchemas(
  previousFields: readonly CollectionFieldEntry[],
  nextFields: readonly CollectionFieldEntry[],
  documents: readonly SchemaDiffDocumentSample[] = [],
): SchemaMigrationPreview {
  const prevMap = new Map(previousFields.map((entry) => [entry.name, entry.field]));
  const nextMap = new Map(nextFields.map((entry) => [entry.name, entry.field]));
  const changes: SchemaFieldDiffEntry[] = [];
  const allAffectedIds = new Set<string>();

  const recordAffected = (ids: readonly string[]) => {
    for (const id of ids) allAffectedIds.add(id);
  };

  for (const [name, nextField] of nextMap) {
    const prevField = prevMap.get(name);
    if (!prevField) {
      if (nextField.required) {
        const affected = collectAffected(documents, (doc) => isMissingValue(doc.data[name]));
        recordAffected(affected.sampleIds);
        changes.push({
          field: name,
          kind: "added",
          severity: "breaking",
          nextType: nextField._tag,
          summary:
            affected.count > 0
              ? `Added required ${nextField._tag}; ${affected.count} inspected record(s) lack a value.`
              : `Added required ${nextField._tag} (future writes must supply a value).`,
          affectedDocuments: affected.count,
          sampleAffectedIds: affected.sampleIds,
        });
      } else {
        const incompatible = collectAffected(
          documents,
          (doc) => Object.hasOwn(doc.data, name) && !valueMatchesFieldType(doc.data[name], nextField),
        );
        recordAffected(incompatible.sampleIds);
        changes.push({
          field: name,
          kind: "added",
          severity: incompatible.count > 0 ? "warning" : "safe",
          nextType: nextField._tag,
          summary:
            incompatible.count > 0
              ? `Added optional ${nextField._tag}; ${incompatible.count} existing record(s) have an incompatible value.`
              : `Added optional ${nextField._tag}.`,
          affectedDocuments: incompatible.count,
          sampleAffectedIds: incompatible.sampleIds,
        });
      }
      continue;
    }

    if (prevField._tag !== nextField._tag) {
      const widening = SAFE_TYPE_WIDENINGS.has(`${prevField._tag}->${nextField._tag}`);
      const requiredTightened = !prevField.required && nextField.required;
      const affected = collectAffected(
        documents,
        (doc) =>
          (nextField.required && isMissingValue(doc.data[name])) ||
          (Object.hasOwn(doc.data, name) && !valueMatchesFieldType(doc.data[name], nextField)),
      );
      recordAffected(affected.sampleIds);
      changes.push({
        field: name,
        kind: "type-changed",
        severity: widening && !requiredTightened && affected.count === 0 ? "safe" : "breaking",
        previousType: prevField._tag,
        nextType: nextField._tag,
        summary:
          affected.count > 0
            ? `Changed type ${prevField._tag} -> ${nextField._tag}; ${affected.count} inspected record(s) do not satisfy the updated field.`
            : widening && !requiredTightened
              ? `Widened type ${prevField._tag} -> ${nextField._tag}.`
              : `Changed type ${prevField._tag} -> ${nextField._tag}.`,
        affectedDocuments: affected.count,
        sampleAffectedIds: affected.sampleIds,
      });
      continue;
    }

    if (!prevField.required && nextField.required) {
      const affected = collectAffected(documents, (doc) => isMissingValue(doc.data[name]));
      recordAffected(affected.sampleIds);
      changes.push({
        field: name,
        kind: "required-tightened",
        severity: "breaking",
        previousType: prevField._tag,
        nextType: nextField._tag,
        summary:
          affected.count > 0
            ? `Marked required; ${affected.count} inspected record(s) currently have no value.`
            : "Marked required (all inspected records have values).",
        affectedDocuments: affected.count,
        sampleAffectedIds: affected.sampleIds,
      });
    } else if (prevField.required && !nextField.required) {
      changes.push({
        field: name,
        kind: "required-relaxed",
        severity: "safe",
        previousType: prevField._tag,
        nextType: nextField._tag,
        summary: "Relaxed required constraint to optional.",
        affectedDocuments: 0,
        sampleAffectedIds: [],
      });
    }

    const prevOpts = fieldOptions(prevField);
    const nextOpts = fieldOptions(nextField);
    if (prevOpts && nextOpts) {
      const removedOpts = prevOpts.filter((opt) => !nextOpts.includes(opt));
      const addedOpts = nextOpts.filter((opt) => !prevOpts.includes(opt));
      if (removedOpts.length > 0 || addedOpts.length > 0) {
        const affected =
          removedOpts.length > 0
            ? collectAffected(documents, (doc) => {
                const value = doc.data[name];
                if (typeof value === "string") return removedOpts.includes(value);
                if (Array.isArray(value)) return value.some((v) => typeof v === "string" && removedOpts.includes(v));
                return false;
              })
            : { count: 0, sampleIds: [] as readonly string[] };
        recordAffected(affected.sampleIds);
        changes.push({
          field: name,
          kind: "options-changed",
          severity: removedOpts.length > 0 ? (affected.count > 0 ? "breaking" : "warning") : "safe",
          previousType: prevField._tag,
          nextType: nextField._tag,
          summary:
            removedOpts.length > 0
              ? `Removed option(s) ${removedOpts.join(", ")}${affected.count > 0 ? `; ${affected.count} inspected record(s) still use them` : ""}.`
              : `Added option(s) ${addedOpts.join(", ")}.`,
          affectedDocuments: affected.count,
          sampleAffectedIds: affected.sampleIds,
        });
      }
    }

    if (
      prevField.label !== nextField.label ||
      prevField.description !== nextField.description ||
      JSON.stringify(prevField) !== JSON.stringify(nextField)
    ) {
      const alreadyReported = changes.some((c) => c.field === name);
      if (!alreadyReported) {
        changes.push({
          field: name,
          kind: "metadata-changed",
          severity: "safe",
          previousType: prevField._tag,
          nextType: nextField._tag,
          summary: "Updated field metadata or configuration.",
          affectedDocuments: 0,
          sampleAffectedIds: [],
        });
      }
    }
  }

  for (const [name, prevField] of prevMap) {
    if (!nextMap.has(name)) {
      const affected = collectAffected(documents, (doc) => Object.hasOwn(doc.data, name));
      recordAffected(affected.sampleIds);
      changes.push({
        field: name,
        kind: "removed",
        severity: "warning",
        previousType: prevField._tag,
        summary:
          affected.count > 0
            ? `Removed ${prevField._tag} from schema; existing values on ${affected.count} inspected record(s) remain stored.`
            : `Removed ${prevField._tag} from schema.`,
        affectedDocuments: affected.count,
        sampleAffectedIds: affected.sampleIds,
      });
    }
  }

  const hasBreakingChanges = changes.some((entry) => entry.severity === "breaking");
  const totalAffectedDocuments = changes.reduce((max, entry) => Math.max(max, entry.affectedDocuments), allAffectedIds.size);
  const summary =
    changes.length === 0
      ? "No schema changes against the active version."
      : `${changes.length} change${changes.length === 1 ? "" : "s"} (${changes.filter((c) => c.severity === "breaking").length} breaking, ${changes.filter((c) => c.severity === "warning").length} warning, ${changes.filter((c) => c.severity === "safe").length} safe) across ${documents.length} inspected record${documents.length === 1 ? "" : "s"}.`;

  return {
    changes,
    hasBreakingChanges,
    totalAffectedDocuments,
    inspectedDocuments: documents.length,
    summary,
  };
}
