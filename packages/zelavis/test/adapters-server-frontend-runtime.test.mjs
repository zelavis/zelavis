import assert from "node:assert/strict";
import test from "node:test";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createAgentProcessClient, createAgentProcessServer } from "../dist/adapters/agent/_agent-ipc.js";
import { createLocalAgentProcessRunner } from "../dist/adapters/agent/_agent-process-runner.js";
import { createServerFrontendProjectRuntime } from "../dist/adapters/projects/_server-frontend-project-runtime.js";

/** Writes a frontend package whose server binds whatever port it is given. */
async function writeFrontend(root, { name = "@acme/app", portEnv, server } = {}) {
  const directory = join(root, "frontend");
  await mkdir(directory, { recursive: true });
  await writeFile(
    join(directory, "package.json"),
    JSON.stringify({
      name,
      version: "1.0.0",
      type: "module",
      zelavis: {
        kind: "frontend",
        frontend: {
          runtime: "server",
          start: ["node", "./server.mjs"],
          ...(portEnv ? { portEnv } : {}),
        },
      },
    }),
  );
  await writeFile(
    join(directory, "server.mjs"),
    server ??
      `import { createServer } from "node:http";
const port = Number(process.env.${portEnv ?? "PORT"});
createServer((_, res) => { res.end("frontend"); }).listen(port, "127.0.0.1");
`,
  );
  return directory;
}

const descriptor = { id: "site-frontend", name: "Frontend", kind: "zelavis", runtimeKind: "native" };
const app = { name: "@acme/app", title: "App", version: "1.0.0", specifier: "@acme/app", runtimeKinds: ["native"] };

async function runtimeFor(root, frontendDirectory, overrides = {}) {
  return createServerFrontendProjectRuntime({
    directory: join(root, "projects"),
    resolveFrontendDirectory: async () => frontendDirectory,
    startupTimeoutMs: 15_000,
    ...overrides,
  });
}

test("a server frontend starts, reports a routable URL, and serves", async () => {
  const root = await mkdtemp(join(tmpdir(), "zelavis-frontend-"));
  const runtime = await runtimeFor(root, await writeFrontend(root));

  try {
    await runtime.prepare({ ...descriptor }, app);
    const snapshot = await runtime.start({ ...descriptor });

    assert.equal(snapshot.status, "running");
    assert.match(snapshot.url, /^http:\/\/127\.0\.0\.1:\d+$/);

    // The URL must actually be routable — readiness is a port check, so a
    // snapshot that says running has to mean the frontend answers.
    const response = await fetch(snapshot.url);
    assert.equal(await response.text(), "frontend");

    assert.equal((await runtime.status("site-frontend")).status, "running");
  } finally {
    await runtime.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("a frontend finds the Platform's own Node on a host that has none", async () => {
  const root = await mkdtemp(join(tmpdir(), "zelavis-frontend-"));
  const runtime = await runtimeFor(root, await writeFrontend(root));
  const path = process.env.PATH;

  try {
    process.env.PATH = join(root, "no-node-here");
    await runtime.prepare({ ...descriptor }, app);
    const snapshot = await runtime.start({ ...descriptor });
    assert.equal(snapshot.status, "running");
    assert.equal(await (await fetch(snapshot.url)).text(), "frontend");
  } finally {
    process.env.PATH = path;
    await runtime.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("a custom port environment variable is honoured", async () => {
  const root = await mkdtemp(join(tmpdir(), "zelavis-frontend-"));
  const runtime = await runtimeFor(
    root,
    await writeFrontend(root, { portEnv: "APP_PORT" }),
  );

  try {
    await runtime.prepare({ ...descriptor }, app);
    const snapshot = await runtime.start({ ...descriptor });
    assert.equal(snapshot.status, "running");
    assert.equal((await (await fetch(snapshot.url)).text()), "frontend");
  } finally {
    await runtime.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("a frontend that exits before binding fails with its own output", async () => {
  const root = await mkdtemp(join(tmpdir(), "zelavis-frontend-"));
  const runtime = await runtimeFor(
    root,
    await writeFrontend(root, {
      server: 'console.error("missing build output"); process.exit(1);\n',
    }),
  );

  try {
    await runtime.prepare({ ...descriptor }, app);
    await assert.rejects(
      () => runtime.start({ ...descriptor }),
      (error) => {
        assert.match(error.message, /exited before binding/);
        // The frontend's own stderr is what an operator needs to debug it.
        assert.match(error.message, /missing build output/);
        return true;
      },
    );
    assert.equal((await runtime.status("site-frontend")).status, "failed");
  } finally {
    await runtime.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("a frontend that never binds times out rather than hanging", async () => {
  const root = await mkdtemp(join(tmpdir(), "zelavis-frontend-"));
  const runtime = await runtimeFor(
    root,
    await writeFrontend(root, { server: "setTimeout(() => {}, 60_000);\n" }),
    { startupTimeoutMs: 1_000 },
  );

  try {
    await runtime.prepare({ ...descriptor }, app);
    await assert.rejects(
      () => runtime.start({ ...descriptor }),
      /did not bind PORT=\d+ within 1000ms/,
    );
  } finally {
    await runtime.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("a non-server frontend is refused at prepare", async () => {
  const root = await mkdtemp(join(tmpdir(), "zelavis-frontend-"));
  const directory = join(root, "static");
  await mkdir(directory, { recursive: true });
  await writeFile(
    join(directory, "package.json"),
    JSON.stringify({
      name: "@acme/static",
      version: "1.0.0",
      zelavis: { kind: "frontend", frontend: { runtime: "static", bundle: "dist" } },
    }),
  );
  const runtime = await runtimeFor(root, directory);

  try {
    await assert.rejects(
      () => runtime.prepare({ ...descriptor }, app),
      /is not a server frontend/,
      "a static frontend must never be given a process",
    );
  } finally {
    await runtime.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("stopping and destroying a frontend releases its process", async () => {
  const root = await mkdtemp(join(tmpdir(), "zelavis-frontend-"));
  const runtime = await runtimeFor(root, await writeFrontend(root));

  try {
    await runtime.prepare({ ...descriptor }, app);
    const snapshot = await runtime.start({ ...descriptor });

    await runtime.stop("site-frontend");
    assert.equal((await runtime.status("site-frontend")).status, "stopped");
    await assert.rejects(() => fetch(snapshot.url), "the port must be released");

    await runtime.destroy("site-frontend");
    assert.equal((await runtime.status("site-frontend")).status, "stopped");
  } finally {
    await runtime.close();
    await rm(root, { recursive: true, force: true });
  }
});

const ANSWERS_ITS_PID = `import { createServer } from "node:http";
createServer((_, res) => { res.end(String(process.pid)); }).listen(Number(process.env.PORT), "127.0.0.1");
`;
const pidAt = async (url) => Number(await (await fetch(url)).text());
async function until(read, message) {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (await read()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  assert.fail(message);
}
const gone = (pid) => { try { process.kill(pid, 0); return false; } catch (error) { return error.code === "ESRCH"; } };

test("a frontend that crashes while serving is reported and can be started again", async () => {
  const root = await mkdtemp(join(tmpdir(), "zelavis-frontend-"));
  const runtime = await runtimeFor(root, await writeFrontend(root, { server: ANSWERS_ITS_PID }));

  try {
    await runtime.prepare({ ...descriptor }, app);
    const first = await pidAt((await runtime.start({ ...descriptor })).url);
    process.kill(first, "SIGKILL");
    await until(async () => (await runtime.status("site-frontend")).status !== "running", "the crash is noticed");
    const crashed = await runtime.status("site-frontend");
    assert.equal(crashed.status, "failed");
    assert.match(crashed.error, /exited unexpectedly/);

    const again = await runtime.start({ ...descriptor });
    assert.equal(again.status, "running");
    assert.notEqual(await pidAt(again.url), first);
    await runtime.stop("site-frontend");
    assert.equal((await runtime.status("site-frontend")).status, "stopped", "a requested stop is not a crash");
  } finally {
    await runtime.close();
    await rm(root, { recursive: true, force: true });
  }
});

test("a new Platform takes over the frontend its Agent kept serving, and stops one it cannot identify", async () => {
  const root = await mkdtemp(join(tmpdir(), "zelavis-frontend-"));
  const frontend = await writeFrontend(root, { server: ANSWERS_ITS_PID });
  const directory = join(root, "agent");
  const server = await createAgentProcessServer({ directory, runner: createLocalAgentProcessRunner({ stateDirectory: join(root, "records") }) });
  const agents = [];
  const platform = async () => {
    const agent = await createAgentProcessClient({ directory });
    agents.push(agent);
    return { agent, runtime: await runtimeFor(root, frontend, { agent }) };
  };

  try {
    const before = await platform();
    assert.equal(before.runtime.capabilities({ ...descriptor }).survivesControlPlaneRestart, true, "a Platform update may hand it over");
    await before.runtime.prepare({ ...descriptor }, app);
    const served = await before.runtime.start({ ...descriptor });
    const pid = await pidAt(served.url);
    await before.agent.close();
    assert.equal(await pidAt(served.url), pid, "it keeps serving without a Platform");

    const after = await platform();
    await after.runtime.adopt();
    const adopted = await after.runtime.status("site-frontend");
    assert.deepEqual([adopted.status, adopted.url, adopted.startedAt], ["running", served.url, served.startedAt]);
    assert.equal((await after.runtime.start({ ...descriptor })).url, served.url, "a start does not run a second one");
    await after.agent.close();

    await rm(join(root, "projects", "site-frontend", "frontend-process.json"));
    const later = await platform();
    const fresh = await later.runtime.start({ ...descriptor });
    assert.notEqual(await pidAt(fresh.url), pid);
    await until(() => gone(pid), "the process nobody can identify is stopped");
    await later.runtime.stop("site-frontend");
  } finally {
    for (const agent of agents) await agent.close().catch(() => undefined);
    await server.close();
    await rm(root, { recursive: true, force: true });
  }
});
