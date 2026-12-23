// Run only on three disposable guests. The Mac drives power and observations.
// Fabric, placement ownership, HTTPS ingress and all peer traffic stay in Linux.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { homedir } from "node:os";
import { createHash, randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { quorumDrill } from "./http-quorum-drill.mjs";
const [allow, primary, secondary, witness, mode = "module", authority = "sqlite"] = process.argv.slice(2);
const guests = { primary, secondary, witness };
const names = Object.values(guests);
assert.ok(allow === "--power-off-disposable-guests" && names.every(name => /^zelavis-[a-z0-9-]+$/.test(name)) &&
  new Set(names).size === 3 && ["module", "docker"].includes(mode) && ["sqlite", "quorum"].includes(authority),
  "Expected --power-off-disposable-guests zelavis-linux zelavis-worker zelavis-witness [module|docker] [sqlite|quorum]");
const id = "outage-" + randomUUID();
const module = `import {createServer} from "node:http";
import {hostname} from "node:os";
process.once("SIGTERM",()=>process.exit(0));
createServer((req,res)=>res.end(hostname())).listen({fd:3});
// ${id}`;
const digest = createHash("sha256").update(module).digest("hex");
const lima = (...args) => execFileSync("limactl", args, { encoding: "utf8", timeout: 120000 }).trim();
const state = name => lima("list", "--format", "{{.Status}}", name);
const ssh = (name, flags = []) => ["-F", homedir() + "/.lima/" + name + "/ssh.config", ...flags, "lima-" + name];
const run = (name, command, input) => execFileSync("ssh", [...ssh(name), command], { input, encoding: "utf8", timeout: 50000 }).trim();
const fixture = execFileSync("tar", ["--no-xattrs", "-cf", "-", "-C", "packages/zelavis/test", "_signed-operation.mjs", "_http-failover-guest.mjs"]);
const root = "/var/lib/" + id;
const unit = "zelavis-" + id;
const addresses = {}, certificates = {};
const inside = (vm, command, input) => run(vm, `sudo bash -ec 'cd ${root}; ${command}'`, input);
const node = "engine=/opt/zelavis/releases/$(cat ~/version); node=$engine/runtime/node/bin/node";
const issue = (vm, name, key, san) => inside(vm, `openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:prime256v1 -nodes -days 1 -subj /CN=${name} -addext subjectAltName=${san} -keyout ${key}.key -out ${name}.pem 2>/dev/null; cat ${name}.pem`);
const launch = name => {
  const guest = guests[name];
  run(guest, `${node}
sudo systemd-run --quiet --collect --unit=${unit} --working-directory=${root} -p Delegate=yes -p KillMode=mixed -p KillSignal=SIGUSR2 -p TimeoutStopSec=35 -p User=root -p Group=zelavis -p NoNewPrivileges=yes -p PrivateTmp=yes -p UMask=0077 --setenv=ZELAVIS_QUALIFY_LINUX=1 "$node" test/_http-failover-guest.mjs ${name}`);
};
// Only the one-shot enrollment may initialize the database. The temporary
// service always reopens it, including on an unattended guest reboot.
const witnessUnit = `/etc/systemd/system/${unit}.service`;
const installWitness = () => {
  run(witness, `${node}
sudo ln -s "$node" ${root}/node`);
  inside(witness, "umask 077; ./node test/_http-failover-guest.mjs witness initialize");
  run(witness, `sudo tee ${witnessUnit} >/dev/null && sudo systemctl enable --now ${unit}`, `[Unit]
After=network-online.target
Wants=network-online.target
[Service]
WorkingDirectory=${root}
ExecStartPre=/usr/bin/rm -f ${root}/ready ${root}/owner
ExecStart=${root}/node test/_http-failover-guest.mjs witness
Restart=on-failure
RestartSec=1
NoNewPrivileges=yes
PrivateTmp=yes
UMask=0077
[Install]
WantedBy=multi-user.target
`);
};
const poll = async (label, check, duration = 45000, interval = 800) => {
  const deadline = Date.now() + duration;
  do {
    const value = check();
    if (value) return value;
    await wait(interval);
  } while (Date.now() < deadline);
  throw Error("Timed out waiting for " + label);
};
const ready = (vm, file = "ready") => poll(vm + " " + file, () => {
  if (run(vm, "systemctl is-active " + unit + " || true") !== "active") throw Error("Guest service failed on " + vm);
  return inside(vm, `test ! -s ${file} || cat ${file}`);
});
const owner = () => JSON.parse(inside(witness, "cat owner") || "{}");
const publicUrl = "https://pool.example.test:19445";
const request = (vm, path = "/") => inside(vm, `curl -sS --max-time 8 --noproxy "*" --cacert site.pem --resolve pool.example.test:19445:${addresses.witness} -w " %{http_code}" "${publicUrl}${path}"`);
const probe = async (vm, nodes) => {
  await poll("replica repair", () => inside(vm, "cat slots") === JSON.stringify(nodes));
  const responses = [];
  for (let i = 0; i < 2; i++) {
    const reply = request(vm);
    assert.match(reply, /^.+ 200$/);
    responses.push(reply.slice(0, -4));
  }
  return { ...owner(), nodes, responses };
};
const stop = name => {
  lima("stop", "--force", name);
  assert.equal(state(name), "Stopped");
};
const reboot = name => lima("start", "-y", name);
for (const vm of names) assert.equal(state(vm), "Running");
assert.equal(new Set(names.map(vm => run(vm, "cat /etc/machine-id"))).size, 3);
for (const [name, vm] of Object.entries(guests)) {
  const ip = run(vm, "ip -o -4 addr show eth0 | cut -d' ' -f7 | cut -d/ -f1");
  assert.match(ip, /^192[.]168[.]104[.][0-9]{1,3}$/);
  addresses[name] = ip;
}
assert.equal(new Set(Object.values(addresses)).size, 3);
let image;
const tag = "zelavis-" + id + ":test";
const inspect = name => run(name, "sudo docker image inspect --format '{{index .RepoDigests 0}}' " + tag);
const stageImage = async () => {
  run(primary, `set -eu
dir=$(mktemp -d)
trap 'rm -rf "$dir"' EXIT
node=/opt/zelavis/releases/$(cat ~/version)/runtime/node/bin/node
cp "$node" "$dir/node"
ldd "$node" | awk '/=> \\// { print $3 } /^[[:space:]]*\\// { print $1 }' |
  while read -r lib; do cp -L --parents "$lib" "$dir/"; done
echo 'require("node:http").createServer((req,res)=>res.end(require("node:os").hostname())).listen(8080); // ${id}' > "$dir/app.cjs"
chmod -R a+rX "$dir"
tar -C "$dir" -cf - . | sudo docker image import --change 'CMD ["/node","/app.cjs"]' - ${tag}`);
  const source = spawn("ssh", [...ssh(primary), "sudo docker image save " + tag], { stdio: ["ignore", "pipe", "inherit"] });
  const sink = spawn("ssh", [...ssh(secondary), "sudo docker image load"], { stdio: ["pipe", "inherit", "inherit"] });
  source.stdout.pipe(sink.stdin);
  const exits = await Promise.all([source, sink].map(p => new Promise(resolve => p.once("exit", resolve))));
  assert.deepEqual(exits, [0, 0]);
  image = inspect(primary);
  assert.match(image, /@sha256:[0-9a-f]{64}$/);
  assert.equal(inspect(secondary), image);
};
const ha = authority === "quorum" && quorumDrill({
  guests, addresses, id, unit, root, run, inside, issue, stop, reboot, launch, ready, poll, publicUrl,
});
try {
  if (mode === "docker") await stageImage();
  for (const [name, vm] of Object.entries(guests)) {
    run(vm, `${node}
sudo mkdir -m700 ${root} && sudo mkdir -p -m0755 /opt/zelavis/http && sudo mkdir ${root}/test &&
sudo ln -s "$engine/platform/dist" ${root}/dist && sudo tar --no-same-owner -C ${root}/test -xf -`, fixture);
    certificates[name] = issue(vm, name, "private", "DNS:zelavis-pool.internal");
  }
  certificates.worker = issue(secondary, "worker", "worker", "IP:" + addresses.secondary);
  const site = !ha && issue(witness, "site", "site", "DNS:pool.example.test");
  const trust = JSON.parse(run(primary, `${node}
sudo bash -ec 'cd ${root}; "$1" --input-type=module -e "import {readOrCreatePlatformAuthorityKey as issue} from \\"./dist/adapters/agent/_platform-authority-key.js\\"; console.log(JSON.stringify((await issue(\\"./signer\\")).trust))"' _ "$node"`));
  const config = { id, module, image, trust, addresses, certificates };
  console.log("Guest network", mode, addresses, publicUrl);
  if (ha) await ha.setup(config);
  else {
    for (const vm of names) {
      inside(vm, "cat > config.json", JSON.stringify(config));
      if (vm !== witness) inside(vm, "cat > site.pem", site + "\n");
    }
    // Persist the test scripts and credentials before the drill. No sync after acquisition.
    for (const vm of names) inside(vm, "sync -f .");
    installWitness();
    await ready(witness);
    inside(witness, "sync -f .");
  }
  launch("secondary");
  await ready(secondary, "worker-ready");
  launch("primary");
  await ready(primary);
  inside(secondary, "echo yes > join; sync -f join");
  await ready(secondary);
  if (ha) await ha.drill(image);
  else {
    const before = await probe(primary, ["primary", "secondary"]);
    assert.equal(before.node, "primary");
    assert.equal(before.epoch, 1);
    assert.equal(new Set(before.responses).size, 2);
    assert.match(request(primary, "/zelavis/api/v1/runtime/config"), / 404$/);
    console.log("Distributed pool", before);

    // Abrupt loss of the authority destroys its memory and every live route.
    stop(witness);
    reboot(witness);
    await poll("witness boot service", () => run(witness, "systemctl is-active " + unit + " || true") === "active");
    await ready(witness);
    await ready(witness, "owner");
    const restored = await probe(primary, before.nodes);
    assert.equal(restored.epoch, before.epoch);
    assert.equal(restored.node, before.node);
    console.log("Witness recovered durable claim", restored);

    stop(secondary);
    const local = await probe(primary, ["primary", "primary"]);
    console.log("Automatic worker replacement", local);
    reboot(secondary);
    inside(secondary, "rm -f ready worker-ready slots");
    launch("secondary");
    await ready(secondary);
    const recovered = await probe(primary, before.nodes);
    assert.equal(new Set(recovered.responses).size, 2);
    console.log("Automatic worker rejoin", recovered);

    const started = Date.now();
    stop(primary);
    assert.equal(owner().node, "primary");
    assert.equal(request(secondary), "503");
    console.log("Unavailable owner fails closed. Waiting for lease expiry.");
    await poll("automatic takeover", () => owner().node === "secondary", 100000);
    const after = await probe(secondary, ["secondary", "secondary"]);
    assert.equal(after.epoch, before.epoch + 1);
    console.log("PASS automatic HTTPS failover", after, Date.now() - started, "ms");

    reboot(primary);
    inside(primary, "rm -f ready slots");
    launch("primary");
    await ready(primary);
    assert.equal(await ready(primary, "slots"), "[]");
    const retained = await probe(secondary, after.nodes);
    assert.equal(retained.node, "secondary");
    assert.equal(retained.epoch, after.epoch);
    console.log("PASS former coordinator rejoined as standby", retained);
  }
  for (const vm of [primary, secondary]) {
    run(vm, "sudo systemctl stop " + unit);
    assert.equal(inside(vm, "cat closed"), "yes", "Incomplete peer shutdown on " + vm);
    if (image) assert.equal(run(vm, "sudo docker ps -aq --filter ancestor=" + tag), "");
  }
  console.log("PASS both peers released their runtimes before Agent shutdown");
} catch (error) {
  for (const vm of names) if (state(vm) === "Running") {
    console.error(run(vm, "sudo journalctl -u " + unit + " -u " + unit + "-ingress -u " + unit + "-etcd -u " + unit + "-lb --no-pager -n 25 | cut -c1-350"));
  }
  throw error;
} finally {
  for (const vm of names) {
    if (state(vm) === "Stopped") reboot(vm);
    if (vm === witness) run(vm, `set -e
if sudo test -f ${witnessUnit}; then
  sudo systemctl disable --now ${unit}
  sudo rm -f ${witnessUnit}
  sudo systemctl daemon-reload
fi`);
    run(vm, `if systemctl is-active --quiet ${unit}; then sudo systemctl stop ${unit}; fi
sudo systemctl reset-failed ${unit} 2>/dev/null || true`);
    if (ha) ha.cleanup(vm);
    run(vm, `if sudo test -d ${root}; then sudo find ${root} -xdev -depth -delete; fi`);
    if (mode === "docker" && vm !== witness) {
      run(vm, `sudo docker ps -aq --filter ancestor=${tag} | xargs -r sudo docker rm -f
sudo docker image rm ${tag} || ! sudo docker image inspect ${tag} >/dev/null 2>&1`);
    }
    if (!image && vm !== witness) run(vm, `sudo rm -f /opt/zelavis/http/${digest}.mjs`);
  }
}
