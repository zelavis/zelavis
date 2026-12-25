import { chmod, cp, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAgentProcessClient } from "../dist/adapters/agent/_agent-ipc.js";
import { readOrCreatePlatformAuthorityKey } from "../dist/adapters/agent/_platform-authority-key.js";
import { runAgentCommand } from "../dist/cli/agent.js";
import { createAgentHostOperationInvoker } from "../dist/edge/traefik-adapter.js";
import { createHostOperationBroker, createMemorySystemStore } from "../dist/index.js";

export async function withSignedOperation(operation, exercise) {
  const delegated = process.env.ZELAVIS_QUALIFY_LINUX === "1";
  const root = await mkdtemp(join(delegated ? "/run" : tmpdir(), "zelavis-operation-"));
  const operationsRoot = join(root, "operations");
  const controller = new AbortController();
  const ready = Promise.withResolvers();
  await cp(new URL(`../dist/installation-assets/operations/${operation}/`, import.meta.url),
    join(operationsRoot, operation), { recursive: true });
  await chmod(join(operationsRoot, operation, "v1", "artifact"), 0o755);
  const authority = await readOrCreatePlatformAuthorityKey(join(root, "worker", "replica-authority"));
  const running = runAgentCommand({
    dataDirectory: root, operationsRoot, platformAuthority: authority.trustFile, operationsOnly: true,
    ...(delegated ? {
      requireRootOwnedOperations: true, endpointGroupAccess: true,
      operationCgroup: "delegated", operationPidsMax: 512, operationMemoryMaxBytes: 1073741824,
    } : {}),
    signal: controller.signal, onReady: ready.resolve,
  });
  let client;
  try {
    await Promise.race([ready.promise, running.then(() => { throw new Error("Agent exited"); })]);
    client = await createAgentProcessClient({ directory: join(root, "agent") });
    const broker = createHostOperationBroker({ agent: client, signer: authority.signer, store: createMemorySystemStore(), rateLimit: false });
    const invoker = createAgentHostOperationInvoker({ broker, agent: client,
      principal: { id: `system:platform:${operation}`, type: "system", permissions: ["server.isolation.manage"] } });
    await exercise(invoker.execute, { dataDirectory: join(root, "worker"), endpoint: join(root, "agent") });
  } finally {
    await client?.close();
    controller.abort();
    await running;
    await rm(root, { recursive: true, force: true });
  }
}
