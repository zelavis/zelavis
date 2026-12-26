#!/usr/bin/env node
// Compares the software every app recipe installs with its official source, and pins newer releases.
//
//   pnpm apps:sources check     what is behind; exits 1 when a pinned app is
//   pnpm apps:sources update    pins the newest release of each app's line, verified against the publisher's own hash
//
// A recipe stays on its release line: a new major is a change of the recipe, not of a pin. Releases already on
// offer stay there, because a Project keeps the version it was made with and a recipe without it cannot upgrade it.
// The programs a recipe brings along (PHP, Caddy, MariaDB) are reported, not changed: they also serve running Projects.
import { createHash } from "node:crypto";
import { readFile, readdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const services = fileURLToPath(new URL("../zelavis-services", import.meta.url));

const request = async (url) => {
  const response = await fetch(url, { signal: AbortSignal.timeout(60_000), headers: { "user-agent": "zelavis-app-sources" } });
  if (!response.ok) throw new Error(`${url} answered HTTP ${response.status}.`);
  return response;
};
const json = async (url) => (await request(url)).json();
const text = async (url) => (await request(url)).text();
const numbers = (version) => version.split(".").map(Number);
export const compare = (left, right) => {
  const [a, b] = [numbers(left), numbers(right)];
  for (let index = 0; index < Math.max(a.length, b.length); index += 1) if ((a[index] ?? 0) !== (b[index] ?? 0)) return (a[index] ?? 0) - (b[index] ?? 0);
  return 0;
};
export const newest = (versions, line) => versions
  .filter((version) => /^\d+(?:\.\d+)*$/.test(version) && (version === line || version.startsWith(`${line}.`))).sort(compare).at(-1);

/** The newest stable release of a line in a GitHub repository, with the hash GitHub publishes for the asset. */
const github = (repository, line, asset) => async () => {
  const releases = (await json(`https://api.github.com/repos/${repository}/releases?per_page=100`)).filter((release) => !release.prerelease && !release.draft);
  const version = newest(releases.map((release) => release.tag_name), line);
  const file = releases.find((release) => release.tag_name === version)?.assets.find((candidate) => candidate.name === asset(version));
  if (!file?.digest?.startsWith("sha256:")) throw new Error(`${repository} ${version} publishes no hash for its archive.`);
  return { version, archive: file.browser_download_url, hash: { sha256: file.digest.slice(7) } };
};

/** Each app's official source: the newest release of the line its recipe supports, and the publisher's hash of it. */
export const sources = {
  // Letters mark DokuWiki's hotfixes. A manifest version is numeric, so they share one and differ in the archive.
  // download.dokuwiki.org serves the same file but is one server that GitHub's machines often cannot reach.
  dokuwiki: async () => {
    const release = await json("https://api.github.com/repos/dokuwiki/dokuwiki/releases/latest");
    const [, year, month, day, letter] = /^release-(\d{4})-(\d{2})-(\d{2})([a-z]?)$/.exec(release.tag_name) ?? [];
    const file = release.assets.find((asset) => asset.name === `dokuwiki-${year}-${month}-${day}${letter}.tgz`);
    if (!file?.digest?.startsWith("sha256:")) throw new Error(`DokuWiki ${release.tag_name} publishes no hash for its archive.`);
    return { version: [year, month, day].map(Number).join("."), archive: file.browser_download_url, hash: { sha256: file.digest.slice(7) } };
  },
  drupal: async () => {
    const history = await text("https://updates.drupal.org/release-history/drupal/current");
    const releases = [...history.matchAll(/<release>([\s\S]*?)<\/release>/g)].map(([, release]) => release);
    const field = (release, name) => new RegExp(`<${name}>([^<]*)</${name}>`).exec(release)?.[1];
    const version = newest(releases.map((release) => field(release, "version") ?? ""), "11.4");
    const release = releases.find((candidate) => field(candidate, "version") === version);
    const archive = `https://ftp.drupal.org/files/projects/drupal-${version}.tar.gz`;
    const file = [...release.matchAll(/<file>([\s\S]*?)<\/file>/g)].map(([, entry]) => entry).find((entry) => field(entry, "url") === archive);
    return { version, archive, hash: { md5: file && field(file, "md5") } };
  },
  joomla: github("joomla/joomla-cms", "5.4", (version) => `Joomla_${version}-Stable-Full_Package.tar.gz`),
  prestashop: github("PrestaShop/PrestaShop", "8.2", (version) => `prestashop_${version}.zip`),
  typo3: async () => {
    const release = await json("https://get.typo3.org/api/v1/major/13/release/latest");
    return { version: release.version, archive: `https://cdn.typo3.com/typo3/${release.version}/typo3_src-${release.version}.tar.gz`, hash: { sha256: release.tar_package.sha256sum } };
  },
  // WordPress supports its newest release only, so that is its line.
  wordpress: async () => {
    const { offers } = await json("https://api.wordpress.org/core/version-check/1.7/");
    const version = offers.find((offer) => offer.response === "upgrade" && offer.locale === "en_US")?.version;
    if (!/^\d+\.\d+(?:\.\d+)?$/.test(version ?? "")) throw new Error("WordPress named no stable release.");
    const archive = `https://wordpress.org/wordpress-${version}.tar.gz`;
    return { version, archive, hash: { sha1: (await text(`${archive}.sha1`)).trim().split(/\s+/)[0] } };
  },
};

/** The software list with a release pinned; the same version with another archive replaces its entry. */
export const pin = (software, entry) => [...software.filter((offered) => offered.version !== entry.version), entry].sort((a, b) => compare(a.version, b.version));

const recipes = async () => {
  const found = [];
  for (const directory of await readdir(services, { withFileTypes: true })) {
    if (!directory.isDirectory()) continue;
    const file = join(services, directory.name, "package.json");
    const manifest = await readFile(file, "utf8").then(JSON.parse, () => undefined);
    if (manifest?.zelavis?.project?.install?.software) found.push({ app: directory.name, file, manifest });
  }
  return found;
};

const download = async ({ archive, hash }, maxBytes) => {
  const bytes = Buffer.from(await (await request(archive)).arrayBuffer());
  const [[algorithm, expected]] = Object.entries(hash);
  if (!expected || createHash(algorithm).update(bytes).digest("hex") !== expected) throw new Error(`${archive} does not match the ${algorithm} its publisher names.`);
  if (bytes.length > maxBytes) throw new Error(`${archive} is ${bytes.length} bytes, more than the ${maxBytes} its recipe allows.`);
  return createHash("sha256").update(bytes).digest("hex");
};

const programs = {
  caddy: async () => newest([(await json("https://api.github.com/repos/caddyserver/caddy/releases/latest")).tag_name.slice(1)], "2"),
  mariadb: async (version) => {
    const line = numbers(version).slice(0, 2).join(".");
    return newest(Object.keys((await json(`https://downloads.mariadb.org/rest-api/mariadb/${line}/`)).releases), line);
  },
  php: async (version) => {
    const line = numbers(version).slice(0, 2).join(".");
    return (await json(`https://www.php.net/releases/index.php?json&version=${line}`)).version;
  },
};

const main = async (command) => {
  if (command !== "check" && command !== "update") throw new Error("Usage: pnpm apps:sources <check|update>");
  const found = await recipes();
  let behind = 0;
  await Promise.all(found.map(async ({ app, file, manifest }) => {
    if (!sources[app]) throw new Error(`No official source is known for ${app}; add it to scripts/app-sources.mjs.`);
    const release = await sources[app]();
    const install = manifest.zelavis.project.install;
    const current = [...install.software].sort((a, b) => compare(a.version, b.version)).at(-1);
    if (current.version === release.version && current.archive === release.archive) return console.log(`current  ${app} ${current.version}`);
    if (command === "check") { behind += 1; return console.log(`BEHIND   ${app} ${current.version} -> ${release.version} (${release.archive})`); }
    install.software = pin(install.software, { version: release.version, archive: release.archive, sha256: await download(release, current.maxBytes), maxBytes: current.maxBytes });
    await writeFile(file, `${JSON.stringify(manifest, null, 2)}\n`);
    console.log(`pinned   ${app} ${current.version} -> ${release.version}`);
  }));
  const pinned = new Map();
  for (const { app, manifest } of found) for (const { command: name, version } of manifest.zelavis.project.install.runtimes ?? []) {
    const program = name.startsWith("php") ? "php" : name.startsWith("mariadb") ? "mariadb" : name;
    const key = `${program} ${version}`;
    pinned.set(key, (pinned.get(key) ?? new Set()).add(app));
  }
  await Promise.all([...pinned].map(async ([key, apps]) => {
    const [program, version] = key.split(" ");
    const latest = await programs[program]?.(version);
    console.log(`${latest === version ? "current " : "older   "} ${key}${latest === version ? "" : `, newest ${latest ?? "unknown"}`} (${[...apps].join(", ")})`);
  }));
  if (command === "update") console.log("Add a changeset for each changed app, then run distribution/scripts/qualify-apps.sh with their names.");
  if (behind) process.exitCode = 1;
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main(process.argv[2]);
