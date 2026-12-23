// Optional systemd job. The Platform owns lifecycle and the local snapshot.
// The operator owns the destination, pinned SSH host key and age identity.
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { closeSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { createZelavisClient } from "../sdk/fetch.js";

export async function backupWriter(client, id, pause, archive) {
  const project = await client.projects.get(id);
  const running = project.desiredState === "running";
  if (project.id !== id || project.isolationMode !== "container" || !project.recipe.install?.persistent ||
      !project.storageReady || project.deletion || project.runtime.status !== project.desiredState ||
      (!running && project.desiredState !== "stopped")) throw Error("Expected an initialized, stable Docker writer.");
  if (running && !pause) throw Error("A running writer requires explicit maintenance consent.");
  if (running) {
    const stopped = await client.projects.stop(id);
    if (stopped.runtime.status !== "stopped") throw Error("Check writer state after failed stop.");
  }
  try {
    const result = await client.isolation.snapshot(id);
    if (!result?.completed || result.projectId !== id || result.action !== "snapshot") throw Error("Snapshot incomplete.");
    await archive();
  } finally {
    if (running && (await client.projects.start(id)).runtime.status !== "running") {
      throw Error("Writer restart failed. Check the Project immediately.");
    }
  }
}

export function uploadArchive(file, host, directory) {
  const remote = directory + "/" + file.split("/").at(-1);
  execFileSync("sftp", ["-q", "-oBatchMode=yes", "-oStrictHostKeyChecking=yes", "-oConnectTimeout=10",
    "-oServerAliveInterval=15", "-oServerAliveCountMax=3", "-b", "-", host], {
    input: "put " + file + " " + remote + ".partial\nrename " + remote + ".partial " + remote + "\n",
  });
}

async function main(id) {
  const { ZELAVIS_BACKUP_URL, ZELAVIS_BACKUP_HOST: host, ZELAVIS_BACKUP_DIRECTORY: directory,
    ZELAVIS_BACKUP_RECIPIENT: recipient, ZELAVIS_BACKUP_PAUSE: pause = "0", CREDENTIALS_DIRECTORY } = process.env;
  const url = new URL(ZELAVIS_BACKUP_URL);
  const safe = value => typeof value === "string" && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,62}$/.test(value);
  if (!id || !/^[a-z0-9]+(-[a-z0-9]+)*$/.test(id) || id.length > 128 ||
      !safe(host) || !directory?.split("/").every(safe) || !/^age1[a-z0-9]+$/.test(recipient) ||
      !["0", "1"].includes(pause) || url.username || url.password || url.search || url.hash ||
      !(url.protocol === "https:" || (url.protocol === "http:" && url.hostname === "127.0.0.1"))) {
    throw Error("Invalid backup configuration.");
  }
  const token = readFileSync(CREDENTIALS_DIRECTORY + "/platform-token", "utf8").trim();
  if (!token) throw Error("Missing Platform credential.");
  const client = createZelavisClient({ baseUrl: url.origin, rootPath: url.pathname,
    headers: { authorization: "Bearer " + token }, fetch: (input, init) => fetch(input, { ...init, redirect: "error" }) });
  const name = id + "-" + Date.now() + "-" + randomUUID() + ".age";
  const file = "/var/lib/zelavis-docker-backups/" + name;
  const script = fileURLToPath(new URL("docker-snapshot.sh", import.meta.url));
  const fd = openSync(file, "wx", 0o600);
  try {
    await backupWriter(client, id, pause === "1", () => {
      execFileSync("bash", [script, "export", id, recipient], { stdio: ["ignore", fd, "inherit"] });
    });
    const sha = execFileSync("sha256sum", [file], { encoding: "utf8" }).slice(0, 64);
    writeFileSync(file + ".sha256", sha + "  " + name + "\n", { mode: 0o600, flag: "wx", flush: true });
    uploadArchive(file, host, directory);
    console.log("Uploaded " + name + " with SHA-256 " + sha);
  } finally {
    closeSync(fd);
    rmSync(file, { force: true });
  }
}

if (import.meta.main) {
  try { await main(process.argv[2]); }
  catch {
    // SDK failures can carry request details. Never serialize them into the journal.
    console.error("Docker backup failed. Verify the writer state, credentials and destination.");
    process.exitCode = 1;
  }
}
