// Disposable, authenticated, loopback-only Redis or Valkey for tests and benchmarks.
import { execFile, spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { promisify } from "node:util";
import { createClient } from "@redis/client";

export const binary = provider => process.env[`ZELAVIS_TEST_${provider.toUpperCase()}_SERVER`];

export async function cacheServer(provider, { tls = false } = {}) {
  const reservation = createServer();
  reservation.listen(0, "127.0.0.1");
  await once(reservation, "listening");
  const { port } = reservation.address();
  const root = await mkdtemp(join(tmpdir(), "zv-cache-service-"));
  const password = randomBytes(24).toString("base64url");
  const url = `redis${tls ? "s" : ""}://:${password}@127.0.0.1:${port}`;
  reservation.close();
  await once(reservation, "close");
  const cert = join(root, "tls.crt"), key = join(root, "tls.key");
  let ca;
  try {
    if (tls) await promisify(execFile)("openssl", ["req", "-x509", "-newkey", "rsa:2048", "-nodes", "-keyout", key, "-out", cert,
    "-days", "1", "-subj", "/CN=localhost", "-addext", "subjectAltName=IP:127.0.0.1,DNS:localhost"]);
    ca = tls ? await readFile(cert, "utf8") : undefined;
  } catch (failure) {
    await rm(root, { recursive: true, force: true });
    throw failure;
  }
  const server = spawn(binary(provider) ?? provider + "-server", [
    "--port", tls ? "0" : String(port),
    ...(tls ? ["--tls-port", String(port), "--tls-cert-file", cert, "--tls-key-file", key, "--tls-ca-cert-file", cert, "--tls-auth-clients", "no"] : []),
    "--bind", "127.0.0.1", "--save", "", "--appendonly", "no", "--dir", root,
    "--requirepass", password, "--daemonize", "no",
  ], { stdio: "ignore" });
  let error;
  server.on("error", failure => { error = failure; });
  const control = createClient({ url, socket: { ...(tls ? { tls: true, ca } : {}), connectTimeout: 500, reconnectStrategy: false } });
  control.on("error", failure => { error = failure; });
  const stop = async () => {
    if (control.isOpen) control.destroy();
    if (server.pid && server.exitCode === null && server.signalCode === null) {
      const stopped = once(server, "exit");
      server.kill("SIGTERM");
      await stopped;
    }
    await rm(root, { recursive: true, force: true });
  };
  try {
    for (let i = 0; i < 80; i++) {
      if (server.exitCode !== null || error?.code === "ENOENT") throw error ?? new Error(provider + " exited during startup");
      try { await control.connect(); break; } catch (failure) { error = failure; await sleep(50); }
    }
    if (!control.isReady) throw error ?? new Error(provider + " failed to start");
    const info = await control.info("server");
    const version = info.match(new RegExp(`^${provider}_version:([^\\r\\n]+)`, "m"))?.[1];
    if (!version || (provider === "redis" && info.includes("valkey_version:"))) throw new Error("Unexpected cache server");
    return { control, version, stop, ca, shared: { provider, url, namespace: "test", secret: randomBytes(32).toString("base64url") } };
  } catch (failure) { await stop(); throw failure; }
}
