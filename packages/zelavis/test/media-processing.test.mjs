import assert from "node:assert/strict";
import test from "node:test";
import {
  Zelavis,
  ZelavisMediaError,
  createZelavisMediaProcessor,
  inspectMediaMetadata,
} from "../dist/index.js";

function createMemoryFileStorage() {
  const entries = new Map();
  return {
    async get(path) {
      const entry = entries.get(path);
      return entry ? { ...entry, body: new Uint8Array(entry.body) } : undefined;
    },
    async put(input) {
      const bytes =
        input.body instanceof Uint8Array
          ? new Uint8Array(input.body)
          : typeof input.body === "string"
            ? new TextEncoder().encode(input.body)
            : new Uint8Array(await new Response(input.body).arrayBuffer());
      const stored = {
        path: input.path,
        body: bytes,
        size: bytes.byteLength,
        updatedAt: new Date(),
        ...(input.contentType ? { contentType: input.contentType } : {}),
        ...(input.cacheControl ? { cacheControl: input.cacheControl } : {}),
        ...(input.metadata ? { metadata: { ...input.metadata } } : {}),
      };
      entries.set(input.path, stored);
      const { body: _body, ...entry } = stored;
      return entry;
    },
    async delete(path) {
      return entries.delete(path);
    },
    async list(prefix = "") {
      return [...entries.values()]
        .filter((item) => item.path.startsWith(prefix))
        .map(({ body: _body, ...entry }) => entry);
    },
  };
}

function makeMinimalPng(width, height) {
  const bytes = new Uint8Array(24);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  bytes.set([0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52], 8);
  const view = new DataView(bytes.buffer);
  view.setUint32(16, width, false);
  view.setUint32(20, height, false);
  return bytes;
}

function makeMinimalMp4() {
  const bytes = new Uint8Array(24);
  bytes.set([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d], 0);
  return bytes;
}

test("inspectMediaMetadata extracts dimensions and media kind from PNG, SVG, and MP4 headers", () => {
  const png = inspectMediaMetadata(makeMinimalPng(1920, 1080), "image/png");
  assert.equal(png.kind, "image");
  assert.equal(png.format, "png");
  assert.equal(png.width, 1920);
  assert.equal(png.height, 1080);

  const svg = inspectMediaMetadata(new TextEncoder().encode('<svg width="320" height="240"></svg>'), "image/svg+xml");
  assert.equal(svg.kind, "image");
  assert.equal(svg.format, "svg");
  assert.equal(svg.width, 320);
  assert.equal(svg.height, 240);

  const mp4 = inspectMediaMetadata(makeMinimalMp4(), "video/mp4");
  assert.equal(mp4.kind, "video");
  assert.equal(mp4.format, "mp4");
});

test("createZelavisMediaProcessor handles thumbnails, video previews, compression, CDN URLs/purge, malware rejection, and cleanup", async () => {
  const storage = createMemoryFileStorage();
  const purged = [];
  let failMalware = false;

  const processor = createZelavisMediaProcessor({
    storage,
    maxSourceBytes: 4096,
    maxDerivativeBytes: 4096,
    scanner: {
      name: "test-av",
      scan({ path }) {
        if (failMalware || path.includes("infected")) {
          return { verdict: "infected", scanner: "test-av", signature: "EICAR-TEST" };
        }
        return { verdict: "clean", scanner: "test-av" };
      },
    },
    cdn: {
      name: "test-cdn",
      urlFor({ path, signed }) {
        return `https://cdn.example.com/${path}${signed ? "?sig=ok" : ""}`;
      },
      purge(paths) {
        purged.push(...paths);
        return { purged: paths.length };
      },
    },
  });

  // 1. Image thumbnail + resize with opt-in compression and signed CDN URLs
  await storage.put({ path: "uploads/hero.png", body: makeMinimalPng(1600, 800), contentType: "image/png" });
  const imgResult = await processor.process({
    sourcePath: "uploads/hero.png",
    compress: true,
    signCdnUrls: true,
    variants: [
      { name: "thumb", kind: "thumbnail", width: 200 },
      { name: "card", kind: "resize", width: 640, height: 320 },
    ],
  });
  assert.equal(imgResult.derivatives.length, 2);
  assert.equal(imgResult.derivatives[0].width, 200);
  assert.equal(imgResult.derivatives[0].height, 100);
  assert.match(imgResult.derivatives[0].cdnUrl ?? "", /^https:\/\/cdn\.example\.com\/\.zelavis\/media-derivatives\/.*\?sig=ok$/);
  assert.equal((await processor.listDerivatives("uploads/hero.png")).length, 2);

  // 2. Video preview generation
  await storage.put({ path: "uploads/demo.mp4", body: makeMinimalMp4(), contentType: "video/mp4" });
  const vidResult = await processor.process({
    sourcePath: "uploads/demo.mp4",
    variants: [{ name: "poster", kind: "video-preview", width: 480, atSeconds: 3 }],
  });
  assert.equal(vidResult.derivatives.length, 1);
  assert.equal(vidResult.derivatives[0].kind, "video-preview");
  assert.equal(vidResult.derivatives[0].width, 480);

  // 3. Oversized source is refused
  await storage.put({ path: "uploads/huge.png", body: new Uint8Array(8192), contentType: "image/png" });
  await assert.rejects(
    processor.process({
      sourcePath: "uploads/huge.png",
      variants: [{ name: "thumb", kind: "thumbnail", width: 100 }],
    }),
    (err) => err instanceof ZelavisMediaError && err.code === "source_too_large",
  );

  // 4. Infected file is refused before writing any derivative
  failMalware = true;
  await storage.put({ path: "uploads/bad.png", body: makeMinimalPng(100, 100), contentType: "image/png" });
  await assert.rejects(
    processor.process({
      sourcePath: "uploads/bad.png",
      variants: [{ name: "thumb", kind: "thumbnail", width: 64 }],
    }),
    (err) => err instanceof ZelavisMediaError && err.code === "malware_detected",
  );
  assert.equal((await processor.listDerivatives("uploads/bad.png")).length, 0);
  failMalware = false;

  // 5. Cleanup deletes derivatives from storage and purges CDN
  const cleanup = await processor.cleanupDerivatives("uploads/hero.png");
  assert.equal(cleanup.deleted, 2);
  assert.equal(cleanup.cdnPurged, 2);
  assert.equal(purged.length, 2);
  assert.equal((await processor.listDerivatives("uploads/hero.png")).length, 0);
});

test("Storage HTTP upload gates on malware scanner and delete automatically cleans up media derivatives", async (t) => {
  const storage = createMemoryFileStorage();
  const purged = [];
  const scanner = {
    name: "upload-av",
    scan({ bytes }) {
      const text = new TextDecoder().decode(bytes);
      return text.includes("INFECTED_PAYLOAD")
        ? { verdict: "infected", scanner: "upload-av", signature: "TEST-MALWARE" }
        : { verdict: "clean", scanner: "upload-av" };
    },
  };
  const cdn = {
    name: "upload-cdn",
    urlFor: ({ path }) => `https://cdn.example.com/${path}`,
    purge: (paths) => {
      purged.push(...paths);
      return { purged: paths.length };
    },
  };

  const runtime = new Zelavis({
    adapter: {
      name: "media-storage-test",
      resolve() {
        return {
          subsystems: {
            storage: { storage, media: { malwareScanner: scanner, cdn } },
          },
          resolvePrincipal: () => ({ id: "owner", type: "user", permissions: ["storage.read", "storage.write"] }),
        };
      },
    },
  });
  t.after(() => runtime.close());

  // Infected upload rejected with 422 before writing
  const badUpload = await runtime.fetch(
    new Request("http://localhost/zelavis/api/v1/storage/files/virus.txt", {
      method: "PUT",
      headers: { "content-type": "text/plain" },
      body: "INFECTED_PAYLOAD",
    }),
  );
  assert.equal(badUpload.status, 422);
  assert.equal(await storage.get("virus.txt"), undefined);

  // Clean upload succeeds, generates derivatives, and DELETE cleans them up + purges CDN
  const goodUpload = await runtime.fetch(
    new Request("http://localhost/zelavis/api/v1/storage/files/photo.png", {
      method: "PUT",
      headers: { "content-type": "image/png" },
      body: makeMinimalPng(800, 600),
    }),
  );
  assert.equal(goodUpload.status, 200);

  const processor = createZelavisMediaProcessor({ storage, cdn });
  await processor.process({
    sourcePath: "photo.png",
    variants: [{ name: "thumb", kind: "thumbnail", width: 120 }],
  });
  assert.equal((await processor.listDerivatives("photo.png")).length, 1);

  const delRes = await runtime.fetch(
    new Request("http://localhost/zelavis/api/v1/storage/files/photo.png", { method: "DELETE" }),
  );
  assert.equal(delRes.status, 200);
  assert.equal((await processor.listDerivatives("photo.png")).length, 0);
  assert.equal(purged.length, 1);
});
