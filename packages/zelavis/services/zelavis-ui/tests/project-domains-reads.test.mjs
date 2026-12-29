import assert from "node:assert/strict";
import { test } from "node:test";
import { readProjectDomainsWorkspace } from "../app/project-domains-reads.ts";

const workspace = async (answers) => {
  const before = globalThis.__zelavisDashboardPlatform;
  globalThis.__zelavisDashboardPlatform = {
    fetch: async (request) => {
      const answer = answers[new URL(request.url).pathname];
      return answer ? Response.json(answer) : Response.json({ error: "Not found" }, { status: 404 });
    },
  };
  try {
    const url = new URL("https://platform.example/zelavis/projects/game/domains");
    const props = await readProjectDomainsWorkspace({
      request: new Request(url), url, params: { projectId: "game" }, signal: new AbortController().signal,
    });
    return { ...props, workspace: JSON.parse(props.workspaceJson) };
  } finally {
    globalThis.__zelavisDashboardPlatform = before;
  }
};

const answers = {
  "/zelavis/api/v1/runtime/config": { api: { basePath: "/zelavis/api/v1" } },
  "/zelavis/api/v1/runtime/access": { principal: { type: "user", id: "owner", roles: ["customer"], permissions: [],
    grants: [{ permission: "project.domains.manage", scope: { type: "project", projectId: "game" } }] } },
  "/zelavis/api/v1/runtime/projects": { projects: [{ id: "game", name: "Game", runtime: { status: "running" } }] },
  "/zelavis/api/v1/runtime/projects/game/domains": { domains: [] },
};

test("a running Project that is no Zelavis App still shows its Domains", async () => {
  const { allowed, isEmpty, workspace: state } = await workspace(answers);
  assert.equal(state.error, undefined);
  assert.equal(allowed, true);
  assert.equal(isEmpty, true);
  assert.equal(state.projectId, "game");
  assert.deepEqual(state.hostedZones, []);
});

test("an unreadable Domains inventory is still reported", async () => {
  const { "/zelavis/api/v1/runtime/projects/game/domains": _, ...without } = answers;
  const { allowed, workspace: state } = await workspace(without);
  assert.equal(allowed, false);
  assert.equal(state.error, "Domains request failed (404).");
});
