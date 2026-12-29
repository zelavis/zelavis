import assert from "node:assert/strict";
import { mkdir, mkdtemp, readFile, rm, writeFile, symlink, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

import { createLocalProjectRuntime } from "../dist/adapters/projects/_local-project-runtime.js";
import { createLocalFrontendDirectoryResolver } from "../dist/adapters/services/local-services.js";
import { createLocalRuntimeServicePackageInstaller } from "../dist/adapters/services/package-installer.js";
import { createProjectManager } from "../dist/project.js";
import { loadService } from "../dist/service.js";
import { createMemorySystemStore } from "../dist/system-store.js";
import { Effect } from "effect";
import { buildZip } from "./fixtures/build-zip.mjs";

const FRONTEND_MANIFEST = {
  name: "@acme/theme",
  version: "2.1.0",
  type: "module",
  exports: { ".": { import: "./dist/index.js" } },
  zelavis: {
    kind: "frontend",
    frontend: { runtime: "server", start: ["node", "server.js"] },
  },
};

function driver() {
  const prepared = [];
  return {
    prepared,
    driver: {
      name: "test-driver",
      capabilities: () => ({
        independentRuntimeVersion: false,
        movable: false,
        liveMigration: false,
        secureIsolation: false,
        resourceLimits: false,
        persistentFilesystem: true,
        statelessRuntimeReplicas: false,
        managedStorage: false,
        managedDatabase: false,
        databaseReplication: false,
        tenantPlacement: false,
        databaseSharding: false,
        runtimeOwnership: "platform-process",
        survivesControlPlaneRestart: false,
        description: "test",
      }),
      async prepare(project) {
        prepared.push({ id: project.id, kind: project.kind });
      },
      async start() {
        return { status: "running", url: "http://127.0.0.1:1" };
      },
      async stop() {
        return { status: "stopped" };
      },
      async status() {
        return { status: "stopped" };
      },
      async logs() {
        return [];
      },
      async destroy() {},
      async close() {},
    },
  };
}

async function withDirectory(run) {
  const directory = await mkdtemp(join(tmpdir(), "zelavis-frontend-"));
  try {
    return await run(directory);
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

test("an installed frontend package becomes a runnable Project", async () => {
  await withDirectory(async (directory) => {
    const installer = createLocalRuntimeServicePackageInstaller({ directory });
    const installed = await Effect.runPromise(
      Effect.scoped(
        installer.install({
          fileName: "theme.zip",
          body: await buildZip({
            "package.json": JSON.stringify(FRONTEND_MANIFEST),
            "dist/index.js": "export default {}",
            "server.js": "// started by the frontend runtime",
          }),
        }),
      ),
    );

    // A frontend package loads from its manifest without executing JavaScript.
    const service = await loadService(installed.specifier, {
      manifest: FRONTEND_MANIFEST,
    });
    assert.equal(service.kind, "frontend");

    const { driver: runtime, prepared } = driver();
    const projects = await createProjectManager({
      store: createMemorySystemStore(),
      runtime,
      autoReconcile: false,
      projectRecipes: [
        {
          service: {
            name: "@acme/app",
            kind: "app",
            version: "1.0.0-test",
            api: {},
            service: {},
          },
          specifier: "@acme/app",
          status: "available",
          source: "official",
          order: 0,
        },
        {
          service,
          specifier: installed.specifier,
          status: "installed",
          source: "community",
          order: 1,
        },
      ],
    });

    const owner = await projects.create({ id: "shop", name: "Shop" });
    const frontend = await projects.create({
      id: "shop-site",
      name: "Shop Site",
      recipeName: "@acme/theme",
      ownerProjectId: owner.id,
    });

    // The runtime driver routes on Project kind to decide whether to run a
    // frontend process. Deriving it from the package name would send
    // "@acme/theme" to the Zelavis runner instead.
    assert.equal(frontend.kind, "frontend");
    assert.equal(frontend.ownerProjectId, "shop");
    assert.equal(frontend.recipe.version, "2.1.0");
    assert.deepEqual(
      prepared.find((entry) => entry.id === "shop-site"),
      { id: "shop-site", kind: "frontend" },
    );

    // And the host can find the files it must run.
    const resolve = createLocalFrontendDirectoryResolver({ directory });
    assert.equal(
      await resolve(frontend, frontend.recipe),
      await realpath(dirname(dirname(installed.specifier))),
    );

    await projects.close();
  });
});

test("a frontend that was never installed is refused, not guessed at", async () => {
  await withDirectory(async (directory) => {
    const resolve = createLocalFrontendDirectoryResolver({ directory });

    for (const specifier of ["@acme/theme", "data:text/javascript,", ""]) {
      await assert.rejects(
        resolve({}, { name: "@acme/theme", specifier }),
        /not installed as a package directory/,
        specifier,
      );
    }

    // A path outside the directory packages are installed into is not
    // something to walk the filesystem looking for.
    await assert.rejects(
      resolve({}, { name: "@acme/theme", specifier: "/etc/passwd" }),
      /does not point at an installed package/,
    );
  });
});

test("frontend recipe resolution refuses sibling prefixes and escaping symlinks", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "zelavis-frontend-containment-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const directory = join(root, "services");
  const sibling = join(root, "services-evil", "theme");
  const pkg = join(directory, "theme");
  await mkdir(pkg, { recursive: true });
  await mkdir(sibling, { recursive: true });
  await writeFile(join(sibling, "package.json"), "{}");
  await writeFile(join(sibling, "index.js"), "export default {};");
  await writeFile(join(pkg, "package.json"), "{}");
  await symlink(join(sibling, "index.js"), join(pkg, "index.js"));
  const resolve = createLocalFrontendDirectoryResolver({ directory });
  for (const specifier of [join(sibling, "index.js"), join(pkg, "index.js")]) {
    await assert.rejects(resolve({}, { name: "@acme/theme", specifier }), /does not point at an installed package/);
  }
  await rm(join(pkg, "index.js"));
  await writeFile(join(pkg, "index.js"), "export default {};");
  await rm(join(pkg, "package.json"));
  await symlink(join(sibling, "package.json"), join(pkg, "package.json"));
  await assert.rejects(resolve({}, { name: "@acme/theme", specifier: join(pkg, "index.js") }), /does not point at an installed package/);
  const neighbor = join(directory, "neighbor");
  await mkdir(neighbor);
  await writeFile(join(neighbor, "package.json"), "{}");
  await rm(join(pkg, "package.json"));
  await symlink(join(neighbor, "package.json"), join(pkg, "package.json"));
  await assert.rejects(resolve({}, { name: "@acme/theme", specifier: join(pkg, "index.js") }), /does not point at an installed package/);
  await rm(join(pkg, "package.json"));
  await writeFile(join(pkg, "package.json"), "{}");
  const linkedRoot = join(root, "linked-services");
  await symlink(directory, linkedRoot, "dir");
  const linked = createLocalFrontendDirectoryResolver({ directory: linkedRoot });
  assert.equal(
    await linked({}, { name: "@acme/theme", specifier: await realpath(join(pkg, "index.js")) }),
    await realpath(pkg),
  );
});


test("preparing a frontend writes the record its own router reads back", async () => {
  const root = await mkdtemp(join(tmpdir(), "zelavis-frontend-prepare-"));
  const packageDirectory = join(root, "package");

  try {
    await mkdir(packageDirectory, { recursive: true });
    await writeFile(join(packageDirectory, "server.js"), "// frontend");
    await writeFile(
      join(packageDirectory, "package.json"),
      JSON.stringify(FRONTEND_MANIFEST),
    );

    const runtime = createLocalProjectRuntime({
      directory: join(root, "projects"),
      serverFrontend: {
        resolveFrontendDirectory: async () => packageDirectory,
      },
    });

    const project = {
      id: "shop-site",
      name: "Shop Site",
      kind: "frontend",
      ownerProjectId: "shop",
      runtimeKind: "native",
      recipe: {
        name: "@acme/theme",
        title: "Acme Theme",
        version: "2.1.0",
        specifier: join(packageDirectory, "dist/index.js"),
        runtimeKinds: ["native"],
      },
    };

    await runtime.prepare(project, project.recipe);
    await runtime.close();

    // `stop`, `logs`, and `destroy` take a Project id rather than a
    // descriptor, so the local runtime routes them by reading this file back to
    // find the Project's kind. A frontend that wrote only `frontend.json` could
    // be started and then never stopped.
    const record = JSON.parse(
      await readFile(join(root, "projects", "shop-site", "project.json"), "utf8"),
    );
    assert.equal(record.kind, "frontend");
    assert.equal(record.recipe.name, "@acme/theme");

    // The local leaf driver executes only an explicit native assignment.
    await assert.rejects(
      async () => runtime.prepare({ ...project, id: "unassigned", runtimeKind: undefined }, project.recipe),
      /explicit native runtime kind/,
    );
    await writeFile(
      join(root, "projects", "shop-site", "project.json"),
      JSON.stringify({ ...record, runtimeKind: undefined }),
    );
    await assert.rejects(runtime.stop("shop-site"), /explicit native runtime kind/);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});
