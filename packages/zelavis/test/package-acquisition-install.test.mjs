import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { createLocalRuntimeServicePackageInstaller } from "../dist/adapters/services/package-installer.js";
import { Effect } from "effect";
import { buildZip } from "./fixtures/build-zip.mjs";

/** The installer returns Effects; each writes through a scoped temp directory. */
const runStep = (step) => Effect.runPromise(Effect.scoped(step));

const NPM = "https://registry.npmjs.org";

async function withDirectory(run) {
  const directory = await mkdtemp(join(tmpdir(), "zelavis-acquire-"));
  try {
    return await run(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test("an installer with no configured sources does not offer acquisition", async () => {
  await withDirectory(async (directory) => {
    const installer = createLocalRuntimeServicePackageInstaller({ directory });

    // Absent, not present-and-failing. Callers decide whether to offer an
    // install action by whether this exists, so exposing a method that refuses
    // every call would put a button in front of an operator that cannot work.
    assert.equal(installer.acquire, undefined);
    assert.equal(typeof installer.install, "function");
  });
});

test("an installer with configured sources offers acquisition", async () => {
  await withDirectory(async (directory) => {
    const installer = createLocalRuntimeServicePackageInstaller({
      directory,
      sources: { npm: { registries: [NPM] } },
    });

    assert.equal(typeof installer.acquire, "function");
  });
});

test("a configured installer refuses a source outside its policy", async () => {
  await withDirectory(async (directory) => {
    const installer = createLocalRuntimeServicePackageInstaller({
      directory,
      sources: { npm: { registries: [NPM], scopes: ["@zelavis"] } },
    });

    const refusedScope = await Effect.runPromise(
      Effect.flip(Effect.scoped(installer.acquire({ reference: "npm:@someone-else/thing@1.0.0" }))),
    );
    assert.equal(refusedScope._tag, "SourceRefused");
    assert.match(refusedScope.reason, /outside the scopes/);

    const refusedUrl = await Effect.runPromise(
      Effect.flip(Effect.scoped(installer.acquire({ reference: "https://example.test/pkg.tgz" }))),
    );
    assert.equal(refusedUrl._tag, "SourceRefused");
    assert.match(refusedUrl.reason, /does not allow installing packages from arbitrary URLs/);
  });
});

test("an uploaded package still installs, and installs once", async () => {
  await withDirectory(async (directory) => {
    const installer = createLocalRuntimeServicePackageInstaller({ directory });
    const zip = await buildZip({
      "package.json": JSON.stringify({
        name: "@example/uploaded",
        version: "1.0.0",
        type: "module",
        exports: { ".": { import: "./index.js" } },
        zelavis: { kind: "plugin", namespace: "example" },
      }),
      "index.js": "export default { name: '@example/uploaded' }",
    });

    const first = await runStep(installer.install({ fileName: "p.zip", body: zip }));
    const second = await runStep(installer.install({ fileName: "p.zip", body: zip }));

    // Content-addressed: the same bytes land in the same place.
    assert.equal(first.specifier, second.specifier);
    assert.match(first.specifier, /index\.js$/);
  });
});

// Minimal stored (uncompressed) ZIP writer, matching the reader's expectations.
