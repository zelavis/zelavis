import assert from "node:assert/strict";
import test from "node:test";
import { stopProject } from "../scripts/lib/stop-project.mjs";

const refusing = (times, message = "A process could not be stopped.") => {
  const client = { asked: 0, projects: { stop: async () => { client.asked += 1; if (client.asked <= times) throw new Error(message); return { id: "a" }; } } };
  return client;
};

test("only a release that shipped with the stop fault is asked again", async () => {
  const old = refusing(1);
  assert.deepEqual(await stopProject(old, "a", "2.0.0-alpha.47"), { id: "a" });
  assert.equal(old.asked, 2);
  for (const version of ["2.0.0-alpha.48", "2.0.0-alpha.470", "2.0.0", "2.1.0-alpha.1"]) {
    const candidate = refusing(1);
    await assert.rejects(stopProject(candidate, "a", version), /could not be stopped/);
    assert.equal(candidate.asked, 1, version);
  }
  const other = refusing(1, "Unauthorized");
  await assert.rejects(stopProject(other, "a", "2.0.0-alpha.47"), /Unauthorized/);
  assert.equal(other.asked, 1);
});
