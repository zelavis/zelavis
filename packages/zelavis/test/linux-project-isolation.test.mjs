import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { readFile, readlink, stat } from "node:fs/promises";
import test from "node:test";
import { createHardenedProjectRuntime, HARDENED_PROJECT_OPERATION } from "../dist/adapters/projects/_hardened-project-runtime.js";
import { ZELAVIS_VERSION } from "../dist/version.js";
import { withSignedOperation } from "./_signed-operation.mjs";

// Run only in a disposable Linux system installation with this exact engine staged.
if (process.env.ZELAVIS_QUALIFY_LINUX === "1") test("signed Hardened Linux App survives restart inside the effective systemd sandbox", async () => {
  const { version } = JSON.parse(await readFile(new URL("../services/zelavis-app/package.json", import.meta.url)));
  const id = "qualification-" + randomUUID();
  const key = createHash("sha256").update(id).digest("hex").slice(0, 24);
  const unit = "zelavis-hardened-" + key + ".service";
  const project = {
    id, name: id, kind: "zelavis", runtimeKind: "native", isolationMode: "hardened-os", engineVersion: ZELAVIS_VERSION,
    recipe: { name: "@zelavis/app", version, specifier: "@zelavis/app", title: "Test", runtimeKinds: ["native"] },
  };
  await withSignedOperation(HARDENED_PROJECT_OPERATION, async execute => {
    const { driver, probe } = createHardenedProjectRuntime({ execute, supportsLocalProjects: true });
    assert.equal((await probe()).ready, true);
    const data = "/var/lib/zelavis-hardened/" + key + ".data";
    try {
      await driver.prepare(project);
      const { url } = await driver.start(project);
      const property = name => execFileSync("systemctl", ["show", unit, "-p", name, "--value"], { encoding: "utf8" }).trim();
      const pid = Number(property("MainPID"));
      assert.ok(pid > 1);
      await assert.rejects(stat("/proc/" + pid + "/root/etc/shadow"), { code: "ENOENT" });
      await assert.rejects(stat("/proc/" + pid + "/root/var/lib/zelavis-hardened"), { code: "ENOENT" });
      const status = await readFile("/proc/" + pid + "/status", "utf8");
      assert.match(status, /^NoNewPrivs:\s+1$/m);
      assert.match(status, /^Seccomp:\s+2$/m);
      assert.match(status, /^CapEff:\s+0+$/m);
      for (const ns of ["net", "pid", "mnt", "ipc", "uts"]) {
        assert.notEqual(await readlink("/proc/" + pid + "/ns/" + ns), await readlink("/proc/1/ns/" + ns));
      }
      const cgroup = "/sys/fs/cgroup" + property("ControlGroup");
      for (const [file, value] of [["pids.max", "96"], ["memory.max", String(768 * 1048576)], ["cpu.max", "100000 100000"]]) {
        assert.equal((await readFile(cgroup + "/" + file, "utf8")).trim(), value);
      }
      const initial = await stat(data);
      assert.ok(initial.uid >= 47000 && initial.uid < 50000);
      assert.equal((await stat("/proc/" + pid)).uid, initial.uid);
      assert.equal((await fetch(url + "/sign", { method: "POST" })).ok, false);
      assert.equal((await fetch(url + "/zelavis/api/v1/runtime/config")).status, 200);
      await driver.stop(id);
      const resumed = { ...project, storageReady: true };
      await driver.preflight(resumed);
      assert.equal((await driver.start(resumed)).status, "running");
      assert.equal((await stat(data)).ino, initial.ino);
    } finally {
      await driver.destroy(id);
    }
    await assert.rejects(stat(data), { code: "ENOENT" });
  });
});
