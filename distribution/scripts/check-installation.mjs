/** What every packaged installation must hold, whichever apps run on it. Only on disposable Debian/systemd. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { access, readFile } from "node:fs/promises";
import { pathToFileURL } from "node:url";
import { claimQualificationOwner, createQualificationFetch } from "./lib/qualification-auth.mjs";
import { installedAdapter, installedPlatform } from "./lib/installed-adapter.mjs";
if (process.env.ZELAVIS_PROVISIONING_DISPOSABLE !== "1") throw new Error("Run through a qualification gate on a disposable container.");
await access("/.dockerenv");
const phase = process.argv[2];
const baseUrl = "http://127.0.0.1:3000";
if (phase === "claim") {
  assert.equal(process.getuid(), 0);
  const environment = await readFile("/etc/zelavis/zelavis.env", "utf8");
  const bootstrapToken = /^ZELAVIS_BOOTSTRAP_TOKEN=(.+)$/m.exec(environment)?.[1];
  await claimQualificationOwner(baseUrl, bootstrapToken);
  console.log("PASS: installed Platform owner claimed through bootstrap.");
} else if (phase === "authority") {
  assert.notEqual(process.getuid(), 0, "the check must run as the unprivileged Platform account");
  assert.equal(execFileSync("systemctl", ["show", "zelavis.service", "-p", "User", "--value"], { encoding: "utf8" }).trim(), "zelavis");
  const { createAgentProcessClient } = await installedAdapter("agent", "_agent-ipc.js");
  const rootAgent = await createAgentProcessClient({ directory: "/opt/zelavis/host-agent/agent" });
  await assert.rejects(rootAgent.start({ workloadId: "forbidden", executable: "/bin/touch", args: ["/root/forbidden-project-command"] }), /host operations only/);
  await rootAgent.close();
  await assert.rejects(access("/opt/zelavis/host-agent/agent-operations/operations.sqlite"), { code: "EACCES" });
  console.log("PASS: the root Agent refuses Project commands and keeps its operations private.");
} else if (phase === "cancel") {
  assert.notEqual(process.getuid(), 0, "the qualification client must be unprivileged");
  const { createZelavisClient } = await import(pathToFileURL(`${installedPlatform}/dist/sdk/fetch.js`).href);
  const cookie = await readFile("/var/lib/zelavis/qualification-session", "utf8");
  const client = createZelavisClient({ baseUrl, headers: { cookie, origin: baseUrl }, fetch: createQualificationFetch(baseUrl, cookie) });
  await assert.rejects(access("/usr/sbin/nginx"), { code: "ENOENT" });
  // Any fixed host set that starts services will do; this one is the largest.
  const operation = await client.hostOperations.submit({ operation: "zelavis.packages-install", version: "v1", arguments: { set: "wordpress-stack" }, deadlineMs: 1000 });
  let record = operation;
  for (let i = 0; i < 100 && ["running", "queued"].includes(record.agent?.status); i++) {
    await new Promise((resolve) => setTimeout(resolve, 100));
    record = await client.hostOperations.get(operation.operationId);
  }
  assert.equal(record.agent.status, "failed");
  const wrapper = await readFile("/usr/sbin/policy-rc.d", "utf8");
  assert.match(wrapper, /Zelavis host-package policy/);
  const normal = execFileSync("sh", ["-c", '/usr/sbin/policy-rc.d nginx start >/dev/null 2>&1; printf "%s" "$?"'], { encoding: "utf8" });
  const original = execFileSync("sh", ["-c", 'if [ -x /usr/sbin/policy-rc.d.zelavis-original ]; then /usr/sbin/policy-rc.d.zelavis-original nginx start >/dev/null 2>&1; printf "%s" "$?"; else printf 0; fi'], { encoding: "utf8" });
  assert.equal(normal, original, "cancelled APT must not leave a global deny policy");
  console.log("PASS: cancelled package operation preserves normal host service policy.");
} else {
  throw new Error(`Unknown phase "${phase}".`);
}
