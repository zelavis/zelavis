---
layout: docs
title: "Working with Schemas"
---

# Working with Schemas

Zelavis database schemas stay intentionally close to plain objects.

That keeps them easy to serialize, store, and inspect, while still giving us room for small ergonomic helpers where they pay for themselves.

## Basic shape

```ts
await zv.db.schemas.save({
  collection: "products",
  version: 1,
  activate: true,
  fields: [
    {
      name: "name",
      field: { _tag: "TextField", label: "Name", required: true, minLength: 1 },
    },
  ],
});
```

## Native file-reference and rich-text fields

Zelavis supports typed media, file-reference, and rich-text fields directly in collection schemas (`zelavis/db/schema`):

```ts
await zv.db.schemas.save({
  collection: "products",
  version: 1,
  activate: true,
  fields: [
    {
      name: "name",
      field: { _tag: "TextField", label: "Name", required: true, minLength: 1 },
    },
    {
      name: "_content",
      field: {
        _tag: "RichTextField",
        label: "Content",
        required: false,
        placeholder: "Start writing...",
      },
    },
    {
      name: "heroImage",
      field: {
        _tag: "ImageField",
        label: "Hero image",
        required: true,
        accept: ["image/png", "image/jpeg"],
        maxSize: 5_000_000,
      },
    },
    {
      name: "specSheet",
      field: {
        _tag: "FileField",
        label: "Spec sheet",
        required: false,
        accept: ["application/pdf"],
        maxSize: 10_000_000,
      },
    },
  ],
});
```

Available media and file field tags (`_tag`):

- `FileField`
- `ImageField`
- `AudioField`
- `VideoField`
- `RichTextField`

`RichTextField` is especially useful for content-heavy collections. In the Zelavis dashboard, rich-text fields are edited with Lexical while stored cleanly in the document.

## What the file validator checks

A file or media field (`FileField`, `ImageField`, `AudioField`, `VideoField`) expects a Zelavis file reference object:

- `kind: "file"`
- `path`
- `href`
- `metadataHref`

It can also validate:

- `contentType` against `accept`
- `size` against `maxSize`

That means your documents can point at the storage service in a structured way instead of carrying ad hoc path strings.

## Where file references come from

The storage service returns ready-to-use Zelavis file references.

You can:

1. upload a file through `/zelavis/projects/:projectId/storage` or the storage API
2. copy the returned reference
3. store that reference inside a database document field validated with `FileField` or `ImageField`

## Related docs

- [zelavis/app](/packages/app/)
- [Adapters and Fetch-Native Hosts](/guides/adapters-and-fetch-native/)
