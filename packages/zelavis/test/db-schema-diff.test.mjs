import assert from "node:assert/strict";
import test from "node:test";
import { diffCollectionSchemas } from "../dist/db/schema/index.js";

test("diffCollectionSchemas classifies safe widenings vs breaking changes with live document impact counts", () => {
  const previous = [
    { name: "title", field: { _tag: "TextField", label: "Title", required: true } },
    { name: "count", field: { _tag: "IntegerField", label: "Count", required: false } },
    { name: "status", field: { _tag: "SelectField", label: "Status", required: true, options: ["draft", "published", "archived"] } },
    { name: "legacyNote", field: { _tag: "TextField", label: "Legacy", required: false } },
  ];

  const next = [
    { name: "title", field: { _tag: "LongTextField", label: "Title", required: true } }, // safe widening
    { name: "count", field: { _tag: "NumberField", label: "Count", required: true } }, // widening + required tightened (breaking on missing)
    { name: "status", field: { _tag: "SelectField", label: "Status", required: true, options: ["draft", "published"] } }, // option removed (breaking on archived)
    { name: "email", field: { _tag: "TextField", label: "Email", required: true } }, // newly added required field
    { name: "subtitle", field: { _tag: "TextField", label: "Subtitle", required: false } }, // safe optional addition
  ];

  const docs = [
    { id: "doc-1", data: { title: "Hello", count: 5, status: "published", legacyNote: "old" } },
    { id: "doc-2", data: { title: "World", status: "archived" } },
    { id: "doc-3", data: { title: "Draft", count: 10, status: "draft", email: "a@b.com" } },
  ];

  const preview = diffCollectionSchemas(previous, next, docs);
  assert.equal(preview.inspectedDocuments, 3);
  assert.equal(preview.hasBreakingChanges, true);

  const byField = new Map(preview.changes.map((c) => [c.field, c]));

  // Safe widening TextField -> LongTextField
  assert.equal(byField.get("title")?.kind, "type-changed");
  assert.equal(byField.get("title")?.severity, "safe");
  assert.equal(byField.get("title")?.affectedDocuments, 0);

  // IntegerField -> NumberField with required=true flags doc-2 missing count
  assert.equal(byField.get("count")?.kind, "type-changed");
  assert.equal(byField.get("count")?.severity, "breaking");
  assert.equal(byField.get("count")?.affectedDocuments, 1);
  assert.deepEqual(byField.get("count")?.sampleAffectedIds, ["doc-2"]);

  // SelectField removed "archived" flags doc-2
  assert.equal(byField.get("status")?.kind, "options-changed");
  assert.equal(byField.get("status")?.severity, "breaking");
  assert.equal(byField.get("status")?.affectedDocuments, 1);
  assert.deepEqual(byField.get("status")?.sampleAffectedIds, ["doc-2"]);

  // Added required field "email" flags doc-1 and doc-2
  assert.equal(byField.get("email")?.kind, "added");
  assert.equal(byField.get("email")?.severity, "breaking");
  assert.equal(byField.get("email")?.affectedDocuments, 2);
  assert.deepEqual(byField.get("email")?.sampleAffectedIds, ["doc-1", "doc-2"]);

  // Safe optional addition
  assert.equal(byField.get("subtitle")?.kind, "added");
  assert.equal(byField.get("subtitle")?.severity, "safe");

  // Removed field warns and counts stored values
  assert.equal(byField.get("legacyNote")?.kind, "removed");
  assert.equal(byField.get("legacyNote")?.severity, "warning");
  assert.equal(byField.get("legacyNote")?.affectedDocuments, 1);
  assert.deepEqual(byField.get("legacyNote")?.sampleAffectedIds, ["doc-1"]);
});

test("diffCollectionSchemas reports clean no-op when schemas are identical", () => {
  const schema = [{ name: "name", field: { _tag: "TextField", label: "Name", required: true } }];
  const preview = diffCollectionSchemas(schema, schema, [{ id: "1", data: { name: "Ada" } }]);
  assert.equal(preview.changes.length, 0);
  assert.equal(preview.hasBreakingChanges, false);
  assert.match(preview.summary, /No schema changes/i);
});
