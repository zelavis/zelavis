import assert from "node:assert/strict";
import test from "node:test";
import { createCloudflareDnsProvider } from "../dist/adapters/providers/_dns-cloudflare.js";
import { createHetznerDnsProvider } from "../dist/adapters/providers/_dns-hetzner.js";
import { createGoDaddyDnsProvider } from "../dist/adapters/providers/_dns-godaddy.js";
import { createIonosDnsProvider } from "../dist/adapters/providers/_dns-ionos.js";
import { createNamecheapDnsProvider } from "../dist/adapters/providers/_dns-namecheap.js";
import { createGoDaddyRegistrar } from "../dist/adapters/providers/_registrar-godaddy.js";
import { createOpenSrsRegistrar } from "../dist/adapters/providers/_registrar-opensrs.js";
import { applyResaleMarkup } from "../dist/edge/dns-connections.js";
import { deriveProjectSubdomainLabel } from "../dist/edge/project-domains.js";
import { createZelavisClient } from "../dist/sdk/fetch.js";
import { fakeDnsProvider, FAKE_TOKEN, pluginEntry } from "./_dns-provider-fake.mjs";
import { platform } from "./_runtime.mjs";

const OWNER = { id: "owner", type: "user", roles: ["owner"], permissions: ["*"] };

test("applyResaleMarkup computes exact decimal markup using BigInt arithmetic", () => {
  assert.equal(applyResaleMarkup("10.00", 0), "10.00");
  assert.equal(applyResaleMarkup("10.00", 15), "11.5");
  assert.equal(applyResaleMarkup("12.99", 10), "14.289");
  assert.equal(applyResaleMarkup("9.99", 25.5), "12.5375");
});

test("Cloudflare DNS supports full record types, listRecords, update, and retries transient 503 reads", async () => {
  let zoneAttempts = 0;
  const records = new Map();
  let nextId = 1;
  const fetch = async (input, init = {}) => {
    const url = new URL(String(input));
    const path = url.pathname.replace("/client/v4", "");
    const body = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
    const json = (status, v) => new Response(JSON.stringify(v), { status, headers: { "content-type": "application/json" } });
    if (path === "/zones") {
      zoneAttempts += 1;
      if (zoneAttempts === 1) return json(503, { success: false, errors: [{ message: "Temporary outage" }] });
      return json(200, { success: true, result: [{ id: "z1", name: "example.com" }], result_info: { page: 1, total_pages: 1 } });
    }
    const match = /^\/zones\/([^/]+)\/dns_records(?:\/([^/]+))?$/.exec(path);
    if (!match) return json(404, { success: false });
    if (init.method === "GET") return json(200, { success: true, result: [...records.values()], result_info: { page: 1, total_pages: 1 } });
    if (init.method === "POST") {
      const row = { id: `r${nextId++}`, ...body };
      records.set(row.id, row);
      return json(200, { success: true, result: row });
    }
    if (init.method === "PUT") {
      const row = { id: match[2], ...body };
      records.set(row.id, row);
      return json(200, { success: true, result: row });
    }
    records.delete(match[2]);
    return json(200, { success: true, result: { id: match[2] } });
  };
  const client = createCloudflareDnsProvider({ apiBase: "https://cf.fake/client/v4" }).createClient({ apiToken: "tok-secret-123" }, { fetch });
  const zones = await client.zones({});
  assert.equal(zoneAttempts, 2);
  assert.deepEqual(zones.zones, [{ id: "z1", apex: "example.com" }]);

  const mx = await client.create("z1", { name: "example.com", type: "MX", content: "mail.example.com", ttl: 300, priority: 10 });
  assert.equal(mx.priority, 10);
  const updated = await client.update("z1", mx.id, { name: "example.com", type: "MX", content: "mx2.example.com", ttl: 600, priority: 20 });
  assert.equal(updated.content, "mx2.example.com");
  assert.equal(updated.priority, 20);
  const page = await client.listRecords("z1", {});
  assert.equal(page.records.length, 1);
  await client.remove("z1", mx.id);
  assert.equal((await client.listRecords("z1", {})).records.length, 0);
});

test("Hetzner, GoDaddy, IONOS, and Namecheap DNS drivers perform full zone record CRUD", async () => {
  // 1. Hetzner Cloud DNS (unified api.hetzner.cloud/v1 Zones + RRSets API)
  {
    const rrsets = new Map(); // key: `${name}/${type}` -> { name, type, ttl, records: [{ value, comment? }] }
    const fetch = async (input, init = {}) => {
      const url = new URL(String(input));
      const body = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
      const json = (s, v) => new Response(JSON.stringify(v), { status: s, headers: { "content-type": "application/json" } });
      assert.equal(init.headers.authorization, "Bearer hz-token-1234");
      if (url.pathname === "/v1/zones") return json(200, { zones: [{ id: 42, name: "hetzner.test" }], meta: { pagination: { page: 1, last_page: 1, next_page: null } } });
      if (url.pathname === "/v1/zones/42") return json(200, { zone: { id: 42, name: "hetzner.test" } });
      if (url.pathname === "/v1/zones/42/rrsets" && init.method === "GET") {
        return json(200, { rrsets: [...rrsets.values()], meta: { pagination: { page: 1, last_page: 1, next_page: null } } });
      }
      if (url.pathname === "/v1/zones/42/rrsets" && init.method === "POST") {
        const key = `${body.name}/${body.type}`;
        rrsets.set(key, { name: body.name, type: body.type, ttl: body.ttl ?? 300, records: [...body.records] });
        return json(201, { rrset: rrsets.get(key) });
      }
      const rrMatch = /^\/v1\/zones\/42\/rrsets\/([^/]+)\/([^/]+)(?:\/actions\/([^/]+))?$/.exec(url.pathname);
      if (rrMatch) {
        const rrName = decodeURIComponent(rrMatch[1]);
        const rrType = decodeURIComponent(rrMatch[2]);
        const action = rrMatch[3];
        const key = `${rrName}/${rrType}`;
        const existing = rrsets.get(key);
        if (!action && init.method === "GET") {
          return existing ? json(200, { rrset: existing }) : json(404, { error: { message: "not found" } });
        }
        if (!action && init.method === "DELETE") {
          rrsets.delete(key);
          return json(200, {});
        }
        if (action === "set_records" && existing) {
          existing.records = [...body.records];
          return json(200, { action: { id: 1 } });
        }
        if (action === "change_ttl" && existing) {
          existing.ttl = body.ttl;
          return json(200, { action: { id: 2 } });
        }
        if (action === "add_records" && existing) {
          existing.records.push(...body.records);
          return json(200, { action: { id: 3 } });
        }
        if (action === "remove_records" && existing) {
          const drop = new Set(body.records.map(r => r.value));
          existing.records = existing.records.filter(r => !drop.has(r.value));
          return json(200, { action: { id: 4 } });
        }
      }
      return json(404, { error: { message: "Not found" } });
    };
    const def = createHetznerDnsProvider({ apiBase: "https://api.hetzner.fake/v1" });
    assert.equal(def.setupGuide.portalUrl, "https://console.hetzner.com");
    const client = def.createClient({ apiToken: "hz-token-1234" }, { fetch });
    assert.deepEqual((await client.zones({})).zones, [{ id: "42", apex: "hetzner.test" }]);
    const created = await client.create("42", { name: "play.hetzner.test", type: "A", content: "138.199.147.126", ttl: 300 });
    assert.equal(created.name, "play.hetzner.test");
    const txt = await client.create("42", { name: "_zelavis-challenge.play.hetzner.test", type: "TXT", content: "tok-123", ttl: 120 });
    assert.equal(txt.content, "tok-123");
    const upd = await client.update("42", created.id, { name: "play.hetzner.test", type: "A", content: "203.0.113.10", ttl: 600 });
    assert.equal(upd.content, "203.0.113.10");
    assert.equal((await client.listRecords("42")).records.length, 2);
    await client.remove("42", upd.id);
    await client.remove("42", txt.id);
    assert.equal((await client.listRecords("42")).records.length, 0);
  }

  // 2. GoDaddy DNS
  {
    let rows = [];
    const fetch = async (input, init = {}) => {
      const url = new URL(String(input));
      const body = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
      const json = (s, v) => new Response(JSON.stringify(v), { status: s, headers: { "content-type": "application/json" } });
      assert.equal(init.headers.authorization, "sso-key gdKey:gdSec");
      if (url.pathname === "/v1/domains") return json(200, [{ domain: "gd.test", status: "ACTIVE" }]);
      if (url.pathname === "/v1/domains/gd.test/records" && init.method === "GET") return json(200, rows);
      if (url.pathname === "/v1/domains/gd.test/records" && init.method === "PATCH") { rows.push(...body); return json(200, {}); }
      const m = /^\/v1\/domains\/gd\.test\/records\/([^/]+)\/([^/]+)$/.exec(url.pathname);
      if (m) {
        const [, type, name] = m;
        if (init.method === "GET") return json(200, rows.filter(r => r.type === type && r.name === decodeURIComponent(name)));
        if (init.method === "PUT") { rows = [...rows.filter(r => !(r.type === type && r.name === decodeURIComponent(name))), ...body]; return json(200, {}); }
        if (init.method === "DELETE") { rows = rows.filter(r => !(r.type === type && r.name === decodeURIComponent(name))); return new Response(null, { status: 204 }); }
      }
      return json(404, { message: "Not found" });
    };
    const client = createGoDaddyDnsProvider({ apiBase: "https://gd.fake/v1" }).createClient({ apiKey: "gdKey", apiSecret: "gdSec" }, { fetch });
    assert.deepEqual((await client.zones({})).zones, [{ id: "gd.test", apex: "gd.test" }]);
    const created = await client.create("gd.test", { name: "api.gd.test", type: "CNAME", content: "edge.zelavis.com", ttl: 600 });
    assert.equal((await client.listRecords("gd.test")).records.length, 1);
    const upd = await client.update("gd.test", created.id, { name: "api.gd.test", type: "CNAME", content: "edge2.zelavis.com", ttl: 600 });
    assert.equal(upd.content, "edge2.zelavis.com");
    await client.remove("gd.test", upd.id);
    assert.equal((await client.listRecords("gd.test")).records.length, 0);
  }

  // 3. IONOS DNS
  {
    const rows = new Map();
    let n = 1;
    const fetch = async (input, init = {}) => {
      const url = new URL(String(input));
      const body = typeof init.body === "string" ? JSON.parse(init.body) : undefined;
      const json = (s, v) => new Response(JSON.stringify(v), { status: s, headers: { "content-type": "application/json" } });
      assert.equal(init.headers["X-API-Key"], "pub.sec");
      if (url.pathname === "/dns/v1/zones") return json(200, [{ id: "iz-1", name: "ionos.test" }]);
      if (url.pathname === "/dns/v1/zones/iz-1" && init.method === "GET") return json(200, { id: "iz-1", name: "ionos.test", records: [...rows.values()] });
      if (url.pathname === "/dns/v1/zones/iz-1/records" && init.method === "POST") {
        const created = body.map(item => { const r = { id: `ir-${n++}`, ...item }; rows.set(r.id, r); return r; });
        return json(201, created);
      }
      const m = /^\/dns\/v1\/zones\/iz-1\/records\/([^/]+)$/.exec(url.pathname);
      if (m && init.method === "PUT") {
        const prev = rows.get(m[1]);
        const next = { ...prev, ...body };
        rows.set(m[1], next);
        return json(200, next);
      }
      if (m && init.method === "DELETE") { rows.delete(m[1]); return json(200, {}); }
      return json(404, {});
    };
    const client = createIonosDnsProvider({ apiBase: "https://ionos.fake/dns/v1" }).createClient({ publicPrefix: "pub", secret: "sec" }, { fetch });
    assert.deepEqual((await client.zones({})).zones, [{ id: "iz-1", apex: "ionos.test" }]);
    const created = await client.create("iz-1", { name: "ionos.test", type: "TXT", content: "v=spf1 ~all", ttl: 3600 });
    const upd = await client.update("iz-1", created.id, { name: "ionos.test", type: "TXT", content: "v=spf1 -all", ttl: 3600 });
    assert.equal(upd.content, "v=spf1 -all");
    await client.remove("iz-1", created.id);
    assert.equal((await client.listRecords("iz-1")).records.length, 0);
  }

  // 4. Namecheap DNS (XML read-modify-write)
  {
    let hosts = [{ id: "101", name: "@", type: "A", address: "198.51.100.5", ttl: "1800", mxPref: "10" }];
    const fetch = async (_input, init = {}) => {
      const form = new URLSearchParams(String(init.body));
      const cmd = form.get("Command");
      if (cmd === "namecheap.domains.getList") {
        return new Response(`<?xml version="1.0"?><ApiResponse Status="OK"><CommandResponse><DomainGetListResult><Domain Name="nc.test"/></DomainGetListResult><Paging><TotalItems>1</TotalItems></Paging></CommandResponse></ApiResponse>`, { status: 200 });
      }
      if (cmd === "namecheap.domains.dns.getHosts") {
        const xmlHosts = hosts.map(h => `<host HostId="${h.id}" Name="${h.name}" Type="${h.type}" Address="${h.address}" MXPref="${h.mxPref}" TTL="${h.ttl}"/>`).join("");
        return new Response(`<?xml version="1.0"?><ApiResponse Status="OK"><CommandResponse><DomainDNSGetHostsResult>${xmlHosts}</DomainDNSGetHostsResult></CommandResponse></ApiResponse>`, { status: 200 });
      }
      if (cmd === "namecheap.domains.dns.setHosts") {
        const next = [];
        for (let i = 1; form.has(`HostName${i}`); i++) {
          next.push({
            id: String(200 + i),
            name: form.get(`HostName${i}`),
            type: form.get(`RecordType${i}`),
            address: form.get(`Address${i}`),
            ttl: form.get(`TTL${i}`) ?? "1800",
            mxPref: form.get(`MXPref${i}`) ?? "10",
          });
        }
        hosts = next;
        return new Response(`<?xml version="1.0"?><ApiResponse Status="OK"><CommandResponse><DomainDNSSetHostsResult IsSuccess="true"/></CommandResponse></ApiResponse>`, { status: 200 });
      }
      return new Response(`<ApiResponse Status="ERROR"><Errors><Error>Unknown</Error></Errors></ApiResponse>`, { status: 400 });
    };
    const client = createNamecheapDnsProvider({ endpoint: "https://nc.fake/xml.response" }).createClient({
      apiUser: "u", apiKey: "k-secret", userName: "u", clientIp: "1.2.3.4",
    }, { fetch });
    assert.deepEqual((await client.zones({})).zones, [{ id: "nc.test", apex: "nc.test" }]);
    const created = await client.create("nc.test", { name: "game.nc.test", type: "A", content: "138.199.147.126", ttl: 300 });
    assert.equal((await client.listRecords("nc.test")).records.length, 2);
    await client.remove("nc.test", created.id);
    assert.equal((await client.listRecords("nc.test")).records.length, 1);
  }
});

test("GoDaddy and Tucows/OpenSRS registrars handle availability, exact decimal quotes, and domain inventory", async () => {
  // GoDaddy Registrar
  {
    const fetch = async (input, init = {}) => {
      const url = new URL(String(input));
      const json = (s, v) => new Response(JSON.stringify(v), { status: s, headers: { "content-type": "application/json" } });
      if (url.pathname === "/v1/domains/available" && init.method === "POST") {
        return json(200, { domains: [{ domain: "loot.gg", available: true, price: 12990000, currency: "USD", period: 1 }] });
      }
      if (url.pathname === "/v1/domains/available" && init.method === "GET") {
        return json(200, { domain: "loot.gg", available: true, price: 12990000, currency: "USD", period: 1 });
      }
      if (url.pathname === "/v1/domains") return json(200, [{ domain: "owned.gg", expires: "2027-06-01T00:00:00Z" }]);
      return json(404, {});
    };
    const client = createGoDaddyRegistrar({ apiBase: "https://gd.fake/v1" }).createClient({ apiKey: "k", apiSecret: "s" }, { fetch, sandbox: true });
    const avail = await client.check(["loot.gg"]);
    assert.equal(avail[0].available, true);
    assert.equal(avail[0].price.amount, "12.99");
    const q = await client.quote("loot.gg", "register", 2);
    assert.equal(q.amount, "25.98");
    const list = await client.domains({});
    assert.equal(list.domains[0].domain, "owned.gg");
  }

  // OpenSRS / Tucows Registrar
  {
    const fetch = async (_input, init = {}) => {
      assert.equal(init.headers["X-Username"], "reseller1");
      assert.match(init.headers["X-Signature"], /^[0-9a-f]{32}$/);
      const body = String(init.body);
      if (body.includes("LOOKUP")) {
        return new Response(`<?xml version='1.0'?><OPS_envelope><body><data_block><dt_assoc><item key="is_success">1</item><item key="response_code">210</item><item key="response_text">Domain available</item><item key="attributes"><dt_assoc><item key="status">available</item></dt_assoc></item></dt_assoc></data_block></body></OPS_envelope>`, { status: 200 });
      }
      if (body.includes("GET_PRICE")) {
        return new Response(`<?xml version='1.0'?><OPS_envelope><body><data_block><dt_assoc><item key="is_success">1</item><item key="response_code">200</item><item key="attributes"><dt_assoc><item key="price">14.50</item></dt_assoc></item></dt_assoc></data_block></body></OPS_envelope>`, { status: 200 });
      }
      return new Response(`<?xml version='1.0'?><OPS_envelope><body><data_block><dt_assoc><item key="is_success">1</item><item key="response_code">200</item><item key="attributes"><dt_assoc></dt_assoc></item></dt_assoc></data_block></body></OPS_envelope>`, { status: 200 });
    };
    const client = createOpenSrsRegistrar({ endpoint: "https://opensrs.fake:55443" }).createClient({ resellerUsername: "reseller1", apiKey: "api-key-secret" }, { fetch, sandbox: true });
    const avail = await client.check(["tucows-test.com"]);
    assert.equal(avail[0].available, true);
    const quote = await client.quote("tucows-test.com", "register", 1);
    assert.equal(quote.amount, "14.50");
  }
});

test("HTTP end-to-end: zone record editor, Vercel-style auto-subdomains, domain policy, and Project BYO DNS auto-publish", async (t) => {
  const opFake = fakeDnsProvider({ zones: [{ id: "z-zelavis", apex: "zelavis.example.com" }] });
  const projFake = fakeDnsProvider({ name: "projdns", title: "Project DNS", zones: [{ id: "z-mygame", apex: "mygame.example.org" }] });

  const p = await platform(t, {
    serviceRegistry: {
      catalog: [
        pluginEntry(opFake.plugin("@test/op-dns")),
        pluginEntry(projFake.plugin("@test/proj-dns")),
        { service: { name: "@test/app", version: "1.0.0", kind: "app", project: { runtimeKinds: ["native"] } }, source: "official", status: "installed", specifier: "@test/app" },
        { service: { name: "@test/fe", version: "1.0.0", kind: "frontend", project: { runtimeKinds: ["native"] } }, source: "official", status: "installed", specifier: "@test/fe" },
      ],
    },
    projectDomainIngress: { dns: { resolveTxt: async () => [] }, probe: async () => true, preflight: async () => true, probeWithdrawal: async () => true },
    projectRuntime: {
      name: "test", runtimeKinds: ["native"], capabilities: () => ({ statelessRuntimeReplicas: false }),
      prepare: () => undefined, start: () => ({ status: "running", url: "http://127.0.0.1:41234" }),
      status: () => ({ status: "running", url: "http://127.0.0.1:41234" }), stop: () => ({ status: "stopped" }),
      destroy: () => undefined, logs: () => [], close: () => undefined,
    },
  });

  const api = async (path, method = "GET", body) => {
    const res = await p.runtime.fetch(new Request(`http://localhost/zelavis/api/v1${path}`, {
      method,
      ...(body !== undefined ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}),
    }), { principal: OWNER });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : undefined };
  };

  // 1. Operator connects DNS provider and adopts `zelavis.example.com` as the DEFAULT auto-subdomain zone!
  assert.equal((await api("/runtime/edge/dns/connections/fakedns", "PUT", { credentials: { token: FAKE_TOKEN } })).status, 200);
  const adopted = await api("/runtime/edge/dns/zones/zelavis.example.com", "PUT", {
    provider: "fakedns", zoneId: "z-zelavis", hostedSubdomains: true, defaultForProjects: true,
    targets: { a: ["138.199.147.126"], aaaa: [] },
  });
  assert.equal(adopted.status, 200);
  assert.equal(adopted.body.defaultForProjects, true);

  // 2. Full DNS Zone Record Editor on Platform adopted zone (`zelavis.example.com`)
  const createdRec = await api("/runtime/edge/dns/zones/zelavis.example.com/records", "POST", {
    name: "mail", type: "A", content: "138.199.147.126", ttl: 300,
  });
  assert.equal(createdRec.status, 201);
  assert.equal(createdRec.body.record.name, "mail.zelavis.example.com");
  const badRec = await api("/runtime/edge/dns/zones/zelavis.example.com/records", "POST", {
    name: "bad", type: "A", content: "not-an-ip", ttl: 300,
  });
  assert.equal(badRec.status, 400);
  const listRecs = await api("/runtime/edge/dns/zones/zelavis.example.com/records?name=mail.zelavis.example.com&type=A");
  assert.equal(listRecs.status, 200);
  assert.equal(listRecs.body.records.length, 1);
  // This provider has no `update` or `listRecords`: an edit creates the new record before it removes the old one.
  opFake.calls.length = 0;
  const putRec = await api(`/runtime/edge/dns/zones/zelavis.example.com/records/${encodeURIComponent(createdRec.body.record.id)}`, "PUT", {
    name: "@", type: "A", content: "203.0.113.10", ttl: 600,
  });
  assert.equal(putRec.status, 200);
  assert.equal(putRec.body.record.content, "203.0.113.10");
  assert.deepEqual(opFake.calls, ["create", "remove"]);
  const allRecs = await api("/runtime/edge/dns/zones/zelavis.example.com/records");
  assert.equal(allRecs.status, 200);
  assert.deepEqual(allRecs.body.records.map(row => [row.name, row.type, row.content]), [["zelavis.example.com", "A", "203.0.113.10"]]);
  const delRec = await api(`/runtime/edge/dns/zones/zelavis.example.com/records/${encodeURIComponent(putRec.body.record.id)}`, "DELETE");
  assert.equal(delRec.status, 204);

  // 3. Creating a new top-level Project AUTOMATICALLY assigns `<projectId>.zelavis.example.com` (Vercel-style)!
  const createdProj = await api("/runtime/projects", "POST", { id: "lootbattles", name: "LootBattles", recipeName: "@test/app", start: true });
  assert.equal(createdProj.status, 201);
  assert.ok(createdProj.body.defaultDomain, "expected automatic defaultDomain on creation");
  assert.equal(createdProj.body.defaultDomain.hostname, "lootbattles.zelavis.example.com");
  assert.equal(createdProj.body.defaultDomain.defaultSubdomain, true);

  // An owned child frontend does NOT receive its own default subdomain.
  const child = await api("/runtime/projects", "POST", { id: "lootbattles-fe", name: "FE", ownerProjectId: "lootbattles", recipeName: "@test/fe", start: true });
  assert.equal(child.status, 201);
  assert.equal(child.body.defaultDomain, undefined);

  // 4. Project BYO DNS: connect Project's own DNS provider, link `mygame.example.org`, edit records, and 1-click auto-publish TXT challenge!
  assert.equal((await api("/runtime/projects/lootbattles/domains/dns/connections/projdns", "PUT", { credentials: { token: FAKE_TOKEN } })).status, 200);
  const linked = await api("/runtime/projects/lootbattles/domains/dns/zones/mygame.example.org", "PUT", { provider: "projdns", zoneId: "z-mygame" });
  assert.equal(linked.status, 200);
  const projRec = await api("/runtime/projects/lootbattles/domains/dns/zones/mygame.example.org/records", "POST", {
    name: "play", type: "A", content: "138.199.147.126", ttl: 300,
  });
  assert.equal(projRec.status, 201);
  assert.equal(projRec.body.record.name, "play.mygame.example.org");
  projFake.calls.length = 0;
  const projPut = await api(`/runtime/projects/lootbattles/domains/dns/zones/mygame.example.org/records/${encodeURIComponent(projRec.body.record.id)}`, "PUT", {
    name: "@", type: "A", content: "203.0.113.10", ttl: 600,
  });
  assert.equal(projPut.status, 200);
  assert.deepEqual(projFake.calls, ["create", "remove"]);
  const projList = await api("/runtime/projects/lootbattles/domains/dns/zones/mygame.example.org/records");
  assert.deepEqual(projList.body.records.map(row => [row.name, row.type, row.content]), [["mygame.example.org", "A", "203.0.113.10"]]);

  // Add custom domain `play.mygame.example.org` and auto-publish its TXT challenge via Project's own DNS!
  const custom = await api("/runtime/projects/lootbattles/domains", "POST", { hostname: "play.mygame.example.org", tlsMode: "managed" });
  assert.equal(custom.status, 201);
  assert.ok(custom.body.challenge?.value);
  const pub = await api("/runtime/projects/lootbattles/domains/play.mygame.example.org/auto-publish-challenge", "POST");
  assert.equal(pub.status, 200);
  assert.equal(pub.body.published, true);
  assert.equal(pub.body.apex, "mygame.example.org");
  // Verify the TXT record actually landed in the Project's own DNS provider!
  const txtCheck = await api("/runtime/projects/lootbattles/domains/dns/zones/mygame.example.org/records?name=_zelavis-challenge.play.mygame.example.org&type=TXT");
  assert.equal(txtCheck.status, 200);
  assert.equal(txtCheck.body.records.length, 1);
  assert.equal(txtCheck.body.records[0].content, custom.body.challenge.value);

  // 5. Platform Domain Policy enforcement (hosting-company controls)
  const pol = await api("/runtime/edge/dns/policy", "PUT", {
    allowProjectDnsProviders: false,
    allowCustomDomains: false,
    resaleMarkupPercent: 15,
  });
  assert.equal(pol.status, 200);
  assert.equal(pol.body.resaleMarkupPercent, 15);
  const blockedCustom = await api("/runtime/projects/lootbattles/domains", "POST", { hostname: "blocked.example.org", tlsMode: "managed" });
  assert.equal(blockedCustom.status, 400);
  const blockedByo = await api("/runtime/projects/lootbattles/domains/dns/connections/projdns", "PUT", { credentials: { token: FAKE_TOKEN } });
  assert.equal(blockedByo.status, 400);
});

test("deriveProjectSubdomainLabel rewrites arbitrary names cleanly into valid RFC 1123 labels", () => {
  assert.equal(deriveProjectSubdomainLabel("Café Lööt! 2027"), "cafe-loot-2027");
  assert.equal(deriveProjectSubdomainLabel("  My___Cool   App!! "), "my-cool-app");
  assert.equal(deriveProjectSubdomainLabel("xn--punycode-test"), "xn-punycode-test");
  assert.equal(deriveProjectSubdomainLabel("---!!!---"), "project");
  assert.equal(deriveProjectSubdomainLabel(`${"a".repeat(49)}-rest`, 50), "a".repeat(49));
});

test("auto-subdomain assignment rewrites accented names, avoids reserved labels and existing DNS records, and works through the JS SDK", async (t) => {
  const opFake = fakeDnsProvider({ zones: [{ id: "z-zelavis", apex: "zelavis.example.com" }] });
  const projFake = fakeDnsProvider({ name: "projdns", title: "Project DNS", zones: [{ id: "z-mygame", apex: "mygame.example.org" }] });
  const p = await platform(t, {
    serviceRegistry: {
      catalog: [
        pluginEntry(opFake.plugin("@test/op-dns")),
        pluginEntry(projFake.plugin("@test/proj-dns")),
        { service: { name: "@test/app", version: "1.0.0", kind: "app", project: { runtimeKinds: ["native"] } }, source: "official", status: "installed", specifier: "@test/app" },
      ],
    },
    projectDomainIngress: { dns: { resolveTxt: async () => [] }, probe: async () => true, preflight: async () => true, probeWithdrawal: async () => true },
    projectRuntime: {
      name: "test", runtimeKinds: ["native"], capabilities: () => ({ statelessRuntimeReplicas: false }),
      prepare: () => undefined, start: () => ({ status: "running", url: "http://127.0.0.1:41234" }),
      status: () => ({ status: "running", url: "http://127.0.0.1:41234" }), stop: () => ({ status: "stopped" }),
      destroy: () => undefined, logs: () => [], close: () => undefined,
    },
  });

  const api = async (path, method = "GET", body) => {
    const res = await p.runtime.fetch(new Request(`http://localhost/zelavis/api/v1${path}`, {
      method,
      ...(body !== undefined ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) } : {}),
    }), { principal: OWNER });
    const text = await res.text();
    return { status: res.status, body: text ? JSON.parse(text) : undefined };
  };

  assert.equal((await api("/runtime/edge/dns/connections/fakedns", "PUT", { credentials: { token: FAKE_TOKEN } })).status, 200);
  assert.equal((await api("/runtime/edge/dns/zones/zelavis.example.com", "PUT", {
    provider: "fakedns", zoneId: "z-zelavis", hostedSubdomains: true, defaultForProjects: true,
    targets: { a: ["138.199.147.126"], aaaa: [] },
  })).status, 200);

  // Pre-existing external CNAME in the DNS zone (not in Zelavis Edge routes).
  assert.equal((await api("/runtime/edge/dns/zones/zelavis.example.com/records", "POST", {
    name: "mirror", type: "CNAME", content: "public.r2.dev", ttl: 300,
  })).status, 201);

  // 1. Accented/spaced display name without explicit id -> transliterated & hyphenated automatically.
  const cafe = await api("/runtime/projects", "POST", { name: "Café Lööt!", recipeName: "@test/app", start: true });
  assert.equal(cafe.status, 201);
  assert.equal(cafe.body.project.id, "cafe-loot");
  assert.equal(cafe.body.defaultDomain?.hostname, "cafe-loot.zelavis.example.com");

  // 2. Reserved label `www` skips bare `www.<apex>` and gets a suffixed subdomain.
  const www = await api("/runtime/projects", "POST", { id: "www", name: "WWW", recipeName: "@test/app", start: true });
  assert.equal(www.status, 201);
  assert.match(www.body.defaultDomain?.hostname ?? "", /^www-[0-9a-f]{4}\.zelavis\.example\.com$/);

  // 3. Existing external DNS record `mirror.zelavis.example.com` is NOT clobbered; project gets suffixed subdomain.
  const mirror = await api("/runtime/projects", "POST", { id: "mirror", name: "Mirror", recipeName: "@test/app", start: true });
  assert.equal(mirror.status, 201);
  assert.match(mirror.body.defaultDomain?.hostname ?? "", /^mirror-[0-9a-f]{4}\.zelavis\.example\.com$/);

  // 4. Verify JS SDK parity for Project DNS + default-subdomain methods against the live runtime.
  const client = createZelavisClient({
    baseUrl: "http://localhost",
    rootPath: "/zelavis",
    fetch: (input, init) => p.runtime.fetch(new Request(input, init), { principal: OWNER }),
  });
  const def = await client.projects.assignDefaultDomain("cafe-loot");
  assert.equal(def.domain?.hostname, "cafe-loot.zelavis.example.com");
  const provs = await client.projects.dnsProviders("cafe-loot");
  assert.equal(provs.enabled, true);
  assert.equal((await client.projects.connectDnsProvider("cafe-loot", "projdns", { credentials: { token: FAKE_TOKEN } })).connected, true);
  assert.equal((await client.projects.dnsProviderZones("cafe-loot", "projdns")).zones[0]?.apex, "mygame.example.org");
  assert.equal((await client.projects.adoptDnsZone("cafe-loot", "mygame.example.org", { provider: "projdns", zoneId: "z-mygame" })).apex, "mygame.example.org");
  assert.equal((await client.projects.dnsZones("cafe-loot")).zones.length, 1);
  const rec = await client.projects.createDnsRecord("cafe-loot", "mygame.example.org", { name: "app", type: "A", content: "138.199.147.126", ttl: 300 });
  assert.equal(rec.record.name, "app.mygame.example.org");
  assert.equal((await client.projects.dnsRecords("cafe-loot", "mygame.example.org", { name: "app.mygame.example.org" })).records.length, 1);
  const upd = await client.projects.updateDnsRecord("cafe-loot", "mygame.example.org", rec.record.id, { name: "app", type: "A", content: "203.0.113.10", ttl: 600 });
  assert.equal(upd.record.content, "203.0.113.10");
  await client.projects.deleteDnsRecord("cafe-loot", "mygame.example.org", upd.record.id);
  const custom = await client.projects.addDomain("cafe-loot", { hostname: "app.mygame.example.org", tlsMode: "managed" });
  assert.ok(custom.challenge?.value);
  assert.equal((await client.projects.autoPublishDomainChallenge("cafe-loot", "app.mygame.example.org")).published, true);
  await client.projects.releaseDnsZone("cafe-loot", "mygame.example.org");
  await client.projects.disconnectDnsProvider("cafe-loot", "projdns");
});
