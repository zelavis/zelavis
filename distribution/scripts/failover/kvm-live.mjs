// Disposable default system instance only. The Platform owns every Project
// transition and signs the corresponding operation for the installed root Agent.
import { execFile } from "node:child_process";
import { randomUUID } from "node:crypto";
import { lstat, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";

const exec = promisify(execFile);
const state = "/var/lib/zelavis-firecracker";
const engine = "/opt/zelavis/current/platform";
const json = async path => JSON.parse(await readFile(path, "utf8"));
const systemctl = async (...args) => (await exec("/usr/bin/systemctl", args, { timeout: 10000 })).stdout.trim();
const inactive = async unit => {
  const running = await systemctl("list-units", "--state=active,activating,deactivating,reloading", "--no-legend", unit);
  if (running) throw Error("The lab VMM is still active.");
};
const cleanArtifacts = async jail => {
  for (const path of [state, state + "/jails/firecracker"]) {
    const files = await readdir(path).catch(error => {
      if (error.code === "ENOENT") return [];
      throw error;
    });
    if (files.some(file => file.startsWith(jail))) throw Error("Firecracker resources remain for " + jail + ".");
  }
};

/**
 * Deterministically finds a distinct valid Project ID whose derived Firecracker
 * UID matches `targetUid` while using a different jail hash.
 */
export function findCollidingUidProjectId(targetUid, excludeId, computeFirecrackerIdentity, prefix = "kvm-uid") {
  const excluded = computeFirecrackerIdentity(excludeId);
  for (let i = 0; i < 200_000; i += 1) {
    const candidate = `${prefix}-${i}`;
    if (candidate === excludeId) continue;
    const identity = computeFirecrackerIdentity(candidate);
    if (identity.uid === targetUid && identity.jail !== excluded.jail) {
      return { id: candidate, ...identity };
    }
  }
  throw Error("Could not find a distinct Project ID colliding with UID " + targetUid + ".");
}

// A generic HTTP 500 does not prove a locked-profile refusal. Match its
// reference to the exact host operation, then check the persisted mode and unit.
export async function profileRefused(error, readJournal = exec) {
  if (/profile|firecracker|microvm|reserved|identity|jail|disk/i.test(error.message) && error.status >= 400) return true;
  const reference = error.body?.correlationId;
  if (error.status !== 500 || !/^[a-f0-9]{16}$/.test(reference)) return false;
  const match = 'Request failed (reference ' + reference + '): Error: Host operation "zelavis.firecracker-project" failed.';
  const { stdout } = await readJournal("/usr/bin/journalctl", [
    "--unit=zelavis.service", "--since=-3min", "--output=cat", "--no-pager", "--grep=" + reference,
  ], { timeout: 5000, maxBuffer: 65536 });
  return stdout.split("\n").some(line => line.includes(match));
}

export async function installedDriver({ validateFirecrackerProfile, computeFirecrackerIdentity, preflight }) {
  if (process.getuid() !== 0) throw Error("Live qualification requires root on the disposable host.");
  await systemctl("is-active", "--quiet", "zelavis-host-agent.service");
  await systemctl("is-active", "--quiet", "zelavis.socket");
  await systemctl("is-active", "--quiet", "zelavis.service");
  const { version } = await json(engine + "/package.json");
  const profileDir = "/etc/zelavis/firecracker/" + version;
  const hostControls = { ...preflight.hostChecks, rootAgent: true };
  await exec("/usr/bin/getent", ["group", "zelavis"], { timeout: 5000 });
  hostControls.zelavisGroup = true;
  for (const command of ["mke2fs", "fallocate", "setfacl", "flock"]) {
    await exec(command, [command === "mke2fs" ? "-V" : "--version"], { timeout: 5000, env: { PATH: "/usr/sbin:/usr/bin" } });
    hostControls[command] = true;
  }
  const id = "kvm-" + randomUUID();
  const { jail, uid } = computeFirecrackerIdentity(id);
  const check = await validateFirecrackerProfile({
    profileDir, expectedRelease: version, projectId: id,
    hostControls, requireRootOwned: true,
  });
  if (!check.ok) throw Error(check.reason);
  const ownerFile = "/root/.zelavis-kvm-owner";
  const info = await lstat(ownerFile);
  if (!info.isFile() || info.uid !== 0 || info.mode & 0o077) throw Error("Unsafe lab owner file.");
  const [username, password] = (await readFile(ownerFile, "utf8")).split("\n");
  const { createZelavisClient } = await import(engine + "/dist/sdk/fetch.js");
  const baseUrl = "http://127.0.0.1:3000";
  const signIn = async () => {
    const login = await fetch(baseUrl + "/zelavis/api/v1/auth/username-password/sign-in", {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(10000),
      headers: { origin: baseUrl, "content-type": "application/json" },
      body: JSON.stringify({ username, password }),
    });
    if (!login.ok || (await login.json()).status !== "complete") throw Error("Disposable owner sign-in failed.");
    return login.headers.getSetCookie().map(value => value.split(";", 1)[0]).join("; ");
  };
  let cookie = await signIn();
  const connect = signal => createZelavisClient({
    baseUrl, headers: { origin: baseUrl },
    fetch: async (url, init) => {
      const send = () => {
        const headers = new Headers(init?.headers);
        headers.set("cookie", cookie);
        return fetch(url, { ...init, headers, redirect: "error", signal });
      };
      const first = await send();
      if (first.status !== 401) return first;
      await first.arrayBuffer();
      cookie = await signIn();
      return send();
    },
  });
  const unit = "zelavis-firecracker-" + jail + ".service";
  return async (_lab, ctx, { transitionTimeoutMs }) => {
    const client = () => connect(AbortSignal.any([ctx.signal, AbortSignal.timeout(transitionTimeoutMs)]));
    const detect = async expected => {
      const result = await client().isolation.detect();
      const mode = result.host.isolationModes?.find(option => option.id === "microvm");
      if (result.policy.minimum !== "auto" || !mode?.executable || mode.available !== expected) {
        throw Error("Expected automatic isolation and matching Firecracker availability.");
      }
    };
    if ((await client().projects.list()).projects.length) throw Error("Use an empty disposable Platform for KVM faults.");
    await detect(true);
    await ctx.registerResource("project:" + id, async () => {
      const { projects } = connect(AbortSignal.timeout(transitionTimeoutMs));
      if ((await projects.list()).projects.some(p => p.id === id)) await projects.remove(id);
      await inactive(unit);
      await cleanArtifacts(jail);
    });
    const verifyRunning = async (targetId, targetJail, targetUid) => {
      const targetUnit = "zelavis-firecracker-" + targetJail + ".service";
      const targetHome = state + "/jails/firecracker/" + targetJail;
      const api = client();
      for (;;) {
        const project = await api.projects.get(targetId);
        if (project.isolationMode !== "microvm" || project.engineVersion !== version) throw Error("Expected locked microvm on the installed engine.");
        if (project.runtime.status === "running") break;
        if (project.runtime.status === "failed") throw Error(project.runtime.error ?? "Guest failed.");
        await sleep(500, undefined, { signal: ctx.signal });
      }
      const pid = await systemctl("show", "-p", "MainPID", "--value", targetUnit);
      const root = targetHome + "/root";
      const vm = await json(root + "/vm.json");
      if (!/^[1-9]\d*$/.test(pid)) throw Error("No running VMM.");
      // Jailer pivots its mount namespace, so the proc link can render as "/".
      const actual = await stat("/proc/" + pid + "/root");
      const expected = await lstat(root);
      if (actual.dev !== expected.dev || actual.ino !== expected.ino) throw Error("VMM root differs from its jail.");
      const status = await readFile("/proc/" + pid + "/status", "utf8");
      for (const key of ["Uid", "Gid"]) {
        const ids = status.split("\n").find(line => line.startsWith(key + ":"))?.split(/\s+/).slice(1);
        if (ids?.length !== 4 || ids.some(n => Number(n) !== targetUid)) throw Error("Unexpected VMM " + key);
      }
      if (!/^Seccomp:\s+2$/m.test(status)) throw Error("VMM lacks seccomp filters.");
      if (vm["network-interfaces"]?.length || !(await lstat(root + "/sock/guest.sock")).isSocket()) {
        throw Error("Unexpected VM network or socket.");
      }
    };
    const running = () => verifyRunning(id, jail, uid);
    const waitRefusedStart = async (targetId, targetUnit) => {
      try {
        await client().projects.create({ id: targetId, name: "KVM refusal check " + targetId });
        const deadline = Date.now() + transitionTimeoutMs;
        for (;;) {
          const project = await client().projects.get(targetId);
          if (project.isolationMode !== "microvm") {
            throw Error("Expected microvm refusal for " + targetId + " without mode fallback, got " + project.isolationMode + ".");
          }
          if (project.runtime.status === "running") {
            throw Error("Expected refusal for " + targetId + " but guest started.");
          }
          if (project.runtime.status === "failed" && project.runtime.error) break;
          if (Date.now() >= deadline) throw Error("Timed out waiting for refusal on " + targetId + ".");
          await sleep(250, undefined, { signal: ctx.signal });
        }
      } catch (error) {
        if (!await profileRefused(error)) throw error;
      }
      await inactive(targetUnit);
    };
    const removeIfPresent = async (targetId, targetJail, targetUnit) => {
      const { projects } = connect(AbortSignal.timeout(transitionTimeoutMs));
      if ((await projects.list()).projects.some(p => p.id === targetId)) await projects.remove(targetId);
      await inactive(targetUnit);
      await cleanArtifacts(targetJail);
    };
    const started = Date.now();
    await client().projects.create({ id, name: "KVM qualification" });
    await running();
    const data = client().data(id);
    const marker = randomUUID();
    await data.collections.create({ name: "notes" });
    await data.documents.insert("notes", { id: "proof", data: { marker } });
    const firstSuccessMs = Date.now() - started;
    const recover = async () => {
      await client().projects.start(id);
      await running();
      const doc = await client().data(id).documents.get("notes", "proof");
      if (doc.data.marker !== marker) throw Error("Guest lost an acknowledged write.");
    };
    await ctx.recordAction("acknowledged", id);

    // Section 5 check: UID reservation collision refusal against the live Project.
    const colliding = findCollidingUidProjectId(uid, id, computeFirecrackerIdentity, "kvm-uid-" + randomUUID().slice(0, 8));
    const collidingUnit = "zelavis-firecracker-" + colliding.jail + ".service";
    await ctx.registerResource("project:" + colliding.id, () => removeIfPresent(colliding.id, colliding.jail, collidingUnit));
    await ctx.recordAction("uid-collision", colliding.id);
    await waitRefusedStart(colliding.id, collidingUnit);
    await removeIfPresent(colliding.id, colliding.jail, collidingUnit);
    const intactAfterUid = await client().data(id).documents.get("notes", "proof");
    if (intactAfterUid.data.marker !== marker) throw Error("UID collision attempt disturbed existing Project data.");

    // Section 5 check: exclusive disk / foreign jail identity conflict refusal.
    const conflictId = "kvm-disk-" + randomUUID();
    const conflictIdentity = computeFirecrackerIdentity(conflictId);
    const conflictUnit = "zelavis-firecracker-" + conflictIdentity.jail + ".service";
    const foreignIdentityFile = state + "/" + conflictIdentity.jail + ".identity";
    let foreignPlanted = false;
    const clearForeign = async () => {
      if (foreignPlanted) {
        await rm(foreignIdentityFile, { force: true });
        foreignPlanted = false;
      }
    };
    await ctx.registerResource("project:" + conflictId, async () => {
      const { projects } = connect(AbortSignal.timeout(transitionTimeoutMs));
      if ((await projects.list()).projects.some(p => p.id === conflictId)) await projects.remove(conflictId);
      await inactive(conflictUnit);
      await clearForeign();
      await cleanArtifacts(conflictIdentity.jail);
    });
    await ctx.recordFault("disk-identity", foreignIdentityFile, clearForeign);
    await writeFile(foreignIdentityFile, "foreign-project-owner", { mode: 0o600, flag: "wx" });
    foreignPlanted = true;
    try {
      await waitRefusedStart(conflictId, conflictUnit);
      const { projects } = connect(AbortSignal.timeout(transitionTimeoutMs));
      if ((await projects.list()).projects.some(p => p.id === conflictId)) await projects.remove(conflictId);
      // Even removal must refuse to delete a foreign identity marker.
      if ((await readFile(foreignIdentityFile, "utf8")) !== "foreign-project-owner") {
        throw Error("Foreign jail identity marker was altered or removed.");
      }
    } finally {
      await clearForeign();
    }
    await cleanArtifacts(conflictIdentity.jail);

    // Section 5 check: interrupted startup followed by recovery and clean deletion.
    const interruptId = "kvm-int-" + randomUUID();
    const interruptIdentity = computeFirecrackerIdentity(interruptId);
    const interruptUnit = "zelavis-firecracker-" + interruptIdentity.jail + ".service";
    await ctx.registerResource("project:" + interruptId, () => removeIfPresent(interruptId, interruptIdentity.jail, interruptUnit));
    await ctx.recordAction("interrupt-start", interruptId);
    let killedDuringStart = false;
    let createSettled = false;
    const createPromise = client().projects.create({ id: interruptId, name: "KVM interrupted startup" })
      .then(() => undefined, error => error)
      .finally(() => { createSettled = true; });
    const interruptDeadline = Date.now() + Math.min(30_000, transitionTimeoutMs);
    while (Date.now() < interruptDeadline && !createSettled && !ctx.signal.aborted) {
      const active = await systemctl("list-units", "--state=active,activating", "--no-legend", interruptUnit);
      if (active) {
        await systemctl("kill", "--kill-who=main", "--signal=KILL", interruptUnit);
        killedDuringStart = true;
        break;
      }
      await sleep(50, undefined, { signal: ctx.signal });
    }
    const createResult = await createPromise;
    if (!killedDuringStart) {
      throw Error("Could not observe VMM unit activation to interrupt startup" + (createResult instanceof Error ? ": " + createResult.message : "."));
    }
    const listedAfterInterrupt = (await client().projects.list()).projects.some(p => p.id === interruptId);
    if (listedAfterInterrupt) {
      await client().projects.stop(interruptId).catch(() => {});
      await inactive(interruptUnit);
      await client().projects.start(interruptId);
    } else {
      await inactive(interruptUnit);
      await client().projects.create({ id: interruptId, name: "KVM interrupted recovery" });
    }
    await verifyRunning(interruptId, interruptIdentity.jail, interruptIdentity.uid);
    const intMarker = randomUUID();
    await client().data(interruptId).collections.create({ name: "checks" });
    await client().data(interruptId).documents.insert("checks", { id: "recovered", data: { intMarker } });
    const intDoc = await client().data(interruptId).documents.get("checks", "recovered");
    if (intDoc.data.intMarker !== intMarker) throw Error("Recovered guest after interrupted startup lost write.");
    await removeIfPresent(interruptId, interruptIdentity.jail, interruptUnit);

    await client().projects.stop(id);
    await inactive(unit);
    await recover();
    await ctx.recordAction("crash", unit);
    await systemctl("kill", "--kill-who=main", "--signal=KILL", unit);
    await client().projects.stop(id);
    await inactive(unit);
    await recover();
    await client().projects.stop(id);
    await inactive(unit);
    if ((await client().projects.list()).projects.some(p => p.id !== id)) throw Error("Another Project appeared during qualification.");
    const hidden = profileDir + "." + id;
    let moved = false;
    const restore = async () => {
      if (moved) {
        await rename(hidden, profileDir);
        moved = false;
      }
    };
    await ctx.recordFault("profile", hidden, restore);
    await rename(profileDir, hidden);
    moved = true;
    try {
      await detect(false);
      try {
        await client().projects.start(id);
      } catch (error) {
        if (!await profileRefused(error)) throw error;
      }
      const refused = await client().projects.get(id);
      if (refused.isolationMode !== "microvm" || !["failed", "stopped"].includes(refused.runtime.status)) {
        throw Error("Locked Project did not refuse the missing profile.");
      }
      await inactive(unit);
    } finally {
      await restore();
      await detect(true);
    }
    await recover();
    return { outcome: "pass", attempts: 8, acknowledged: 1, firstSuccessMs };
  };
}
