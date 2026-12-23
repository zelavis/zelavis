// Three independent etcd voters, three HTTPS ingresses and a TCP load
// balancer local to each test client. No private key leaves its guest.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";

export function quorumDrill({ guests, addresses, id, unit, root, run, inside, issue, stop, reboot, launch, ready, poll, publicUrl, leaseMs = 2000, readinessPort }) {
  assert.ok([2000, 3000, 5000, 10000].includes(leaseMs), "Expected leaseMs of 2000, 3000, 5000 or 10000");
  const { primary, secondary, witness } = guests;
  const hosts = Object.keys(guests);
  const members = hosts.map(name => name + "=https://" + addresses[name] + ":19380").join(",");
  const start = (name, service, command) => run(guests[name],
    `sudo systemd-run --quiet --collect --unit=${unit}-${service} --working-directory=${root} -p NoNewPrivileges=yes -p UMask=0077 -p TimeoutStopSec=10 ${command}`);
  const voter = name => {
    const peer = "https://" + addresses[name] + ":19380";
    start(name, "etcd", `${root}/etcd --name ${name} --data-dir=${root}/data --log-level=warn
      --initial-cluster=${members} --initial-cluster-token=${id} --heartbeat-interval=50 --election-timeout=500
      --listen-client-urls=https://127.0.0.1:19379 --advertise-client-urls=https://127.0.0.1:19379
      --listen-peer-urls=${peer} --initial-advertise-peer-urls=${peer}
      --client-cert-auth --trusted-ca-file=clients.pem --cert-file=server.pem --key-file=server.key
      --peer-client-cert-auth --peer-trusted-ca-file=voters.pem --peer-cert-file=voter.pem --peer-key-file=voter.key
      --auto-compaction-retention=1h --quota-backend-bytes=67108864`.replaceAll(/\s+/g, " "));
  };
  const cluster = vm => poll("etcd quorum " + vm, () => {
    const text = inside(vm, 'curl -fs --max-time 2 --noproxy "*" --cert client.pem --key client.key --cacert server.pem -H "Content-Type: application/json" -d "{\\"key\\":\\"YQ==\\"}" https://127.0.0.1:19379/v3/kv/range || true');
    return text && JSON.parse(text).header.cluster_id;
  }, 16000);
  const ingress = async name => {
    const vm = guests[name];
    inside(vm, "rm -f ingress-ready owner");
    start(name, "ingress", `${root}/node test/_http-failover-guest.mjs witness`);
    await poll("ingress " + name, () => {
      if (run(vm, "systemctl is-active " + unit + "-ingress || true") !== "active") throw Error("Ingress failed on " + name);
      return inside(vm, "test ! -s ingress-ready || cat ingress-ready");
    });
    start(name, "lb", `/usr/bin/env LD_LIBRARY_PATH=${root}/libs ${root}/haproxy -db -f ${root}/lb.cfg`);
  };
  const setup = async config => {
    const pins = {}, voters = [], sites = [];
    for (const [name, vm] of Object.entries(guests)) {
      pins[name] = issue(vm, "ingress", "ingress", "DNS:zelavis-pool.internal");
      sites.push(issue(vm, "site", "site", "DNS:pool.example.test"));
      voters.push(issue(vm, "voter", "voter", "IP:" + addresses[name]));
      issue(vm, "server", "server", "DNS:zelavis-etcd.internal,IP:127.0.0.1");
      issue(vm, "client", "client", "DNS:client.internal");
      // The etcd JSON gateway also dials its own gRPC listener.
      inside(vm, "cat server.pem client.pem >clients.pem");
      run(vm, `set -e
tools="$HOME/ha-tools/usr"
sudo cp "$tools/bin/etcd" "$tools/sbin/haproxy" ${root}/
sudo cp -r "$tools/lib/$(uname -m)-linux-gnu" ${root}/libs
sudo ln -s "/opt/zelavis/releases/$(cat ~/version)/runtime/node/bin/node" ${root}/node`);
    }
    for (const [name, vm] of Object.entries(guests)) {
      inside(vm, "cat > voters.pem", voters.join("\n") + "\n");
      inside(vm, "cat > sites.pem", sites.join("\n") + "\n");
      // Prefer the machine about to fail. The client always uses the same
      // address, hostname and CA bundle. HAProxy never retries HTTP requests.
      const first = name === "secondary" ? "witness" : "primary";
      inside(vm, "cat > lb.cfg", `defaults
  mode tcp
  timeout connect 300ms
  timeout client 10s
  timeout server 10s
  timeout check 300ms
  retries 0
listen pool
  bind 127.0.0.1:19445
  option httpchk
  http-check send meth GET uri /_qualification/ready ver HTTP/1.1 hdr Host pool.example.test
  http-check expect status 204
${hosts.map(h => "  server " + h + " " + addresses[h] + ":19445" + (readinessPort ? " port " + readinessPort : "") + " check check-ssl check-sni pool.example.test verify required verifyhost pool.example.test ca-file " + root + "/sites.pem inter 200ms fall 2 rise 2" + (h === first ? "" : " backup")).join("\n")}
`);
      voter(name);
    }
    const clusterId = await cluster(primary);
    for (const [name, vm] of Object.entries(guests)) {
      assert.equal(await cluster(vm), clusterId);
      inside(vm, "cat > config.json", JSON.stringify({ ...config, voter: name, ingress: pins, clusterId, leaseMs, ...(readinessPort ? { readinessPort } : {}) }));
      inside(vm, "sync -f .");
    }
    inside(primary, "./node test/_http-failover-guest.mjs witness initialize");
    for (const name of hosts) await ingress(name);
  };
  const request = (vm, ip = "127.0.0.1", path = "/", timeout = 1.8) =>
    inside(vm, `curl -s --max-time ${timeout} --noproxy "*" --cacert sites.pem --resolve pool.example.test:19445:${ip} -w " %{http_code} %header{x-test-ingress}" "${publicUrl}${path}" || true`);
  const observe = (vm, expected, duration = 18000) => poll("site on " + expected, () => {
    const text = request(vm, "127.0.0.1", "/", 0.6);
    return text.endsWith(" 200 " + expected) && text;
  }, duration, 100);
  const recover = async (target, vm, from, to) => {
    await observe(vm, from);
    const start = performance.now();
    stop(target);
    const result = await observe(vm, to);
    const elapsed = Math.round(performance.now() - start);
    console.log("HTTPS recovery", from, "to", to, elapsed, "ms", result);
    assert.ok(elapsed < 9000, "Recovery exceeded the test budget");
  };
  const owner = vm => JSON.parse(inside(vm, "cat owner") || "{}");
  const resume = async name => {
    reboot(guests[name]);
    voter(name);
    await cluster(guests[name]);
    await ingress(name);
  };
  const hash = value => createHash("sha256").update(value).digest("hex");
  const drill = async image => {
    const prefix = image ? "zelavis-http-" : "zelavis-native-http-";
    const slot = key => prefix + hash(key).slice(0, 32) + ".service";
    const local = [slot(id + ":0"), slot("local-" + hash(id) + ":1")];
    const remote = slot("worker-" + hash(id) + ":1");
    const active = name => run(secondary, "systemctl is-active " + name + " || true") === "active";
    await poll("initial pool", () => inside(primary, "cat slots") === '["primary","secondary"]');
    for (const name of hosts) assert.match(request(primary, addresses[name]), / 200 /);
    assert.ok(active(remote));
    assert.match(request(primary, addresses.primary, "/zelavis/api/v1/runtime/config"), / 404 /);
    assert.equal(owner(primary).epoch, 1);
    // A listener can still accept TLS while its local voter is down.
    await observe(secondary, "witness");
    run(witness, "sudo systemctl stop " + unit + "-etcd");
    await observe(secondary, "primary", 5000);
    voter("witness");
    await cluster(witness);
    console.log("PASS unhealthy ingress skipped with its HTTPS listener still open");
    await recover(witness, secondary, "witness", "primary");
    assert.equal(owner(secondary).epoch, 1);
    await resume("witness");
    await observe(witness, "primary");
    await recover(primary, witness, "primary", "secondary");
    await poll("second epoch", () => owner(witness).epoch === 2);
    assert.equal(owner(witness).node, "secondary");
    await resume("primary");
    inside(primary, "rm -f ready slots closed");
    launch("primary");
    await ready(primary);
    assert.equal(await ready(primary, "slots"), "[]");
    await observe(witness, "primary");
    assert.equal(owner(primary).node, "secondary");
    assert.equal(owner(primary).epoch, 2);
    console.log("PASS rejoined ingress serves successor at epoch 2");
    // The failed coordinator's worker grant has its own 60s lifetime. Keep
    // serving on the replacement pool while the Agent reaps that old slot.
    await poll("expired worker grant", () => !active(remote), 75000);
    assert.ok(local.every(active));
    await observe(witness, "primary");
    assert.deepEqual(owner(secondary), { node: "secondary", epoch: 2, state: "active" });
    console.log("PASS retired the former remote slot without losing the two local slots");
    // Isolate the last voter. Even a cached, recently valid owner is unusable.
    for (const vm of [primary, witness]) run(vm, "sudo systemctl stop " + unit + "-etcd");
    try {
      await wait(700);
      assert.match(request(secondary, addresses.secondary), /(?:^| )503 secondary$/);
      console.log("PASS minority refuses traffic");
    } finally {
      voter("witness");
      voter("primary");
    }
    await cluster(secondary);
    await poll("restored majority", () => / 200 /.test(request(secondary)), 24000);
    console.log("PASS traffic resumed after quorum recovery", owner(secondary));
  };
  const cleanup = vm => run(vm, `for role in lb ingress etcd; do sudo systemctl stop ${unit}-$role 2>/dev/null || true; done`);
  return { setup, drill, cleanup };
}
