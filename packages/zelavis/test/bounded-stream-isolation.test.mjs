import assert from "node:assert/strict";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { gzipSync } from "node:zlib";
import { Effect } from "effect";

import {
  BoundedStreamExceededError,
  canonicalizeArchivePath,
  readBoundedBody,
  readBoundedStream,
} from "../dist/core/bounded-stream.js";
import {
  fetchWithValidatedRedirects,
  readTarGzEntries,
  stripPackagePrefix,
  stripSingleRootDirectory,
} from "../dist/adapters/services/_package-acquisition.js";
import { readZipEntries } from "../dist/adapters/recipes/_recipe-zip.js";
import {
  createProjectForwarder,
  ZELAVIS_GATEWAY_MAX_BODY_BYTES,
} from "../dist/platform/project-gateway.js";

function makeTarGz(entries) {
  const blocks = [];
  for (const { name, content } of entries) {
    const body = Buffer.from(content, "utf8");
    const header = Buffer.alloc(512);
    header.write(name, 0, Math.min(name.length, 100), "utf8");
    header.write("0000644\0", 100, 8, "ascii");
    header.write("0000000\0", 108, 8, "ascii");
    header.write("0000000\0", 116, 8, "ascii");
    header.write(`${body.length.toString(8).padStart(11, "0")}\0`, 124, 12, "ascii");
    header.write("00000000000\0", 136, 12, "ascii");
    header.write("        ", 148, 8, "ascii");
    header.write("0", 156, 1, "ascii");
    header.write("ustar\0", 257, 6, "ascii");
    header.write("00", 263, 2, "ascii");
    let checksum = 0;
    for (let i = 0; i < 512; i += 1) checksum += header[i];
    header.write(`${checksum.toString(8).padStart(6, "0")}\0 `, 148, 8, "ascii");
    blocks.push(header);
    blocks.push(body);
    const pad = (512 - (body.length % 512)) % 512;
    if (pad > 0) blocks.push(Buffer.alloc(pad));
  }
  blocks.push(Buffer.alloc(1024));
  return new Uint8Array(gzipSync(Buffer.concat(blocks)));
}

function makeStoredZip(entries) {
  const encoder = new TextEncoder();
  const local = [];
  const central = [];
  let offset = 0;
  const crcTable = Array.from({ length: 256 }, (_, index) => {
    let value = index;
    for (let bit = 0; bit < 8; bit += 1) value = value & 1 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    return value >>> 0;
  });
  const crc32 = (bytes) => {
    let value = 0xffffffff;
    for (const byte of bytes) value = crcTable[(value ^ byte) & 0xff] ^ (value >>> 8);
    return (value ^ 0xffffffff) >>> 0;
  };
  for (const { name, content } of entries) {
    const nameBytes = encoder.encode(name);
    const body = encoder.encode(content);
    const checksum = crc32(body);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50, 0);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(0, 8);
    header.writeUInt32LE(checksum, 14);
    header.writeUInt32LE(body.length, 18);
    header.writeUInt32LE(body.length, 22);
    header.writeUInt16LE(nameBytes.length, 26);
    local.push(header, nameBytes, body);

    const record = Buffer.alloc(46);
    record.writeUInt32LE(0x02014b50, 0);
    record.writeUInt16LE(20, 6);
    record.writeUInt16LE(0, 10);
    record.writeUInt32LE(checksum, 16);
    record.writeUInt32LE(body.length, 20);
    record.writeUInt32LE(body.length, 24);
    record.writeUInt16LE(nameBytes.length, 28);
    record.writeUInt32LE(offset, 42);
    central.push(record, nameBytes);
    offset += header.length + nameBytes.length + body.length;
  }
  const centralBytes = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralBytes.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([Buffer.concat(local), centralBytes, end]);
}

test("readBoundedStream cancels the stream immediately on overflow without draining remaining chunks", async () => {
  let pulled = 0;
  let cancelled = false;
  const stream = new ReadableStream({
    pull(controller) {
      pulled += 1;
      controller.enqueue(new Uint8Array(64));
      if (pulled >= 100) controller.close();
    },
    cancel() {
      cancelled = true;
    },
  });

  const exit = await Effect.runPromiseExit(readBoundedStream(stream, 128, "Test stream"));
  assert.equal(exit._tag, "Failure");
  assert.ok(cancelled, "underlying stream must be cancelled on overflow");
  assert.equal(pulled, 3, "pulling must stop as soon as cumulative bytes exceed limit");

  const valid = await Effect.runPromise(
    readBoundedBody(new Response("hello world"), 16, "Small body"),
  );
  assert.equal(new TextDecoder().decode(valid), "hello world");
});

test("readBoundedBody fast-fails and cancels the stream when Content-Length exceeds limit", async () => {
  let pulled = 0;
  let cancelled = false;
  const stream = new ReadableStream({
    pull(controller) {
      pulled += 1;
      controller.enqueue(new Uint8Array(10));
    },
    cancel() {
      cancelled = true;
    },
  });
  const response = new Response(stream, {
    headers: { "content-length": "9999" },
  });

  const error = await Effect.runPromise(
    Effect.flip(readBoundedBody(response, 100, "Declared oversize")),
  );
  assert.ok(error instanceof BoundedStreamExceededError);
  assert.equal(pulled, 0);
  assert.equal(cancelled, true);
});

test("Project Gateway aborts streaming response overflow with 502 without buffering the full payload", async (t) => {
  let pulled = 0;
  let cancelled = false;
  const chunk = new Uint8Array(4 * 1024 * 1024);
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(
      new ReadableStream({
        pull(controller) {
          pulled += 1;
          controller.enqueue(chunk);
          if (pulled >= 32) controller.close();
        },
        cancel() {
          cancelled = true;
        },
      }),
      { status: 200, headers: { "content-type": "application/octet-stream" } },
    );
  t.after(() => {
    globalThis.fetch = originalFetch;
  });

  const forward = createProjectForwarder({
    projects: {
      view: async () => ({
        id: "p1",
        recipe: { managed: false },
        runtime: { status: "running", url: "http://127.0.0.1:41234" },
      }),
      signGatewayAuthority: async () => "signed-envelope",
    },
    fabric: {
      getProjectPlacement: async () => ({
        identity: { type: "project", workloadId: "p1", scopeId: "p1" },
        state: "active",
        generation: 1,
        runtimeNodeId: "node-1",
      }),
      getNode: async () => ({ status: "ready" }),
    },
    unavailableProjectsResponse: () => ({ status: 503, body: {} }),
    projectErrorResponse: (err) => ({ status: 500, body: { error: String(err) } }),
  });

  const result = await forward({
    projectId: "p1",
    wildcardPath: "zelavis/api/v1/runtime/health",
    query: new URLSearchParams(),
    request: new Request("http://platform.test/zelavis/api/v1/runtime/projects/p1/proxy/zelavis/api/v1/runtime/health"),
    permissions: [],
    allowFrontend: false,
  });

  assert.equal(result.status, 502);
  assert.match(result.body.error, new RegExp(String(ZELAVIS_GATEWAY_MAX_BODY_BYTES)));
  assert.equal(cancelled, true, "downstream response stream must be cancelled on overflow");
  // 8 chunks fit the 32 MiB ceiling, chunk 9 overflows, and ReadableStream's default
  // highWaterMark: 1 may pre-pull 1 chunk ahead (still stopping well short of all 32 chunks).
  assert.ok(pulled <= 10, `expected stream to stop at overflow (~9-10 4MiB chunks), pulled ${pulled}`);
});

test("fetchWithValidatedRedirects allows bounded HTTPS hops and refuses downgrades, credentials, private hosts, and loops", async () => {
  const hops = [];
  const ok = await fetchWithValidatedRedirects(
    new URL("https://github.com/org/repo/archive/abc.tar.gz"),
    async (url, init) => {
      assert.equal(init?.redirect, "manual");
      hops.push(String(url));
      if (hops.length === 1) {
        return new Response(null, {
          status: 302,
          headers: { location: "https://codeload.github.com/org/repo/tar.gz/abc" },
        });
      }
      return new Response("archive-bytes", { status: 200 });
    },
  );
  assert.equal(ok.status, 200);
  assert.equal(hops.length, 2);

  await assert.rejects(
    fetchWithValidatedRedirects(new URL("https://github.com/a"), async () =>
      new Response(null, { status: 302, headers: { location: "http://codeload.github.com/a" } }),
    ),
    /must use https:/,
  );

  await assert.rejects(
    fetchWithValidatedRedirects(new URL("https://github.com/a"), async () =>
      new Response(null, { status: 302, headers: { location: "https://user:pass@codeload.github.com/a" } }),
    ),
    /must not embed credentials/,
  );

  for (const target of [
    "https://127.0.0.1/secret",
    "https://169.254.169.254/latest/meta-data/",
    "https://localhost/internal",
    "https://[::1]/internal",
  ]) {
    await assert.rejects(
      fetchWithValidatedRedirects(new URL("https://github.com/a"), async () =>
        new Response(null, { status: 302, headers: { location: target } }),
      ),
      /local or private host/,
      target,
    );
  }

  await assert.rejects(
    fetchWithValidatedRedirects(
      new URL("https://github.com/a"),
      async () => new Response(null, { status: 302, headers: { location: "https://github.com/a" } }),
      { maxHops: 2 },
    ),
    /exceeded the 2 redirect hop limit/,
  );
});

test("tar.gz and zip archive readers reject duplicate canonicalized paths and unsafe segments", async (t) => {
  assert.equal(canonicalizeArchivePath("./package//sub/./index.js"), "package/sub/index.js");
  assert.throws(() => canonicalizeArchivePath("../escape.js"), /traverses outside/);
  assert.throws(() => canonicalizeArchivePath("a\\b.js"), /not a safe relative path/);

  const duplicateTar = makeTarGz([
    { name: "./package/index.js", content: "export default 1;" },
    { name: "package//./index.js", content: "export default 2;" },
  ]);
  assert.throws(() => readTarGzEntries(duplicateTar), /duplicate entry path "package\/index\.js"/);

  assert.throws(
    () =>
      stripPackagePrefix([
        { path: "package/./index.js", body: new Uint8Array() },
        { path: "package//index.js", body: new Uint8Array() },
      ]),
    /duplicate entry path "index\.js"/,
  );

  assert.throws(
    () =>
      stripSingleRootDirectory([
        { path: "repo-abc/./dist/app.js", body: new Uint8Array() },
        { path: "repo-abc/dist//app.js", body: new Uint8Array() },
      ]),
    /duplicate entry path "dist\/app\.js"/,
  );

  const dir = mkdtempSync(join(tmpdir(), "zelavis-zip-dup-"));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const zipPath = join(dir, "dup.zip");
  writeFileSync(
    zipPath,
    makeStoredZip([
      { name: "app/./index.php", content: "<?php echo 1;" },
      { name: "app//index.php", content: "<?php echo 2;" },
    ]),
  );
  const zipError = await Effect.runPromise(
    Effect.flip(readZipEntries(zipPath, { entries: 100, bytes: 1024 * 1024 })),
  );
  assert.match(zipError.message, /names a path twice/);
});
