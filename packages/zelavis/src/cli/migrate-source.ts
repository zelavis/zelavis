import { lstat, readFile, readdir, writeFile } from "node:fs/promises";
import { extname, join, relative } from "node:path";
import { Effect } from "effect";
import { evaluate, integration, present, type TaggedFailure } from "../core/runtime/effect-boundary.js";

const usage = "zelavis migrate-source <directory> [--write] [--json]\n" +
  "  Rewrites code that calls Zelavis from the published contract up to 2.0.0-alpha.47, where a native Project was the recipe\n" +
  "  @zelavis/app and Project isolation was called deployment backends, to the current one. Without --write it only lists the changes. What it cannot rewrite safely is listed\n" +
  "  with its line, and the command then exits with status 1.";
const EXTENSIONS = new Set([".js", ".mjs", ".cjs", ".jsx", ".ts", ".mts", ".cts", ".tsx", ".json", ".sh", ".bash", ".zsh", ".yml", ".yaml"]);
const SKIPPED_DIRECTORIES = new Set(["node_modules", ".git", ".zelavis", "dist", "build"]);
const SKIPPED_FILES = new Set(["package-lock.json", "npm-shrinkwrap.json", "pnpm-lock.yaml", "yarn.lock"]);
const MAX_FILE_BYTES = 2 * 1024 * 1024, MAX_FILES = 100_000;

/** `recipeName: "@zelavis/app"`, with its name and its value in any quotes. */
const RECIPE_NAME = /(?<key>["']?)recipeName\k<key>\s*:\s*(?<quote>["'`])@zelavis\/app\k<quote>/u.source;

/** The current form of one file's text. Only exact, literal uses change; anything computed is left for the owner. */
export function migrateNativeProjectSource(source: string): string {
  return source
    // projects.create({ recipeName: "@zelavis/app", … }) and the same HTTP body: a native Project names no recipe.
    .replace(new RegExp(String.raw`${RECIPE_NAME}\s*,[ \t]*(?:\r?\n[ \t]*)?`, "gu"), "")
    .replace(new RegExp(String.raw`,\s*${RECIPE_NAME}`, "gu"), "")
    .replace(new RegExp(RECIPE_NAME, "gu"), "")
    // zelavis projects create … --recipe @zelavis/app
    .replace(/[ \t]+--recipe(?:=|[ \t]+)(?<quote>["']?)@zelavis\/app\k<quote>(?![\w./-])/gu, "")
    // project.recipe.name === "@zelavis/app"
    .replace(/(\??\.)recipe\??\.name(\s*[!=]==?\s*)(["'`])@zelavis\/app\3/gu, "$1kind$2$3zelavis$3")
    // Hosting plan limits: { recipes: ["@zelavis/app", …] }
    .replace(/(["']?)recipes\1(\s*:\s*)\[([^\]]*)\]/gu, (match, quote: string, colon: string, list: string) => {
      const entries = list.split(",").map(entry => entry.trim()).filter(entry => entry !== "");
      const others = entries.filter(entry => !/^(["'`])@zelavis\/app\1$/u.test(entry));
      if (others.length === entries.length) return match;
      return `${quote}zelavis${quote}${colon}true${others.length > 0 ? `, ${quote}recipes${quote}${colon}[${others.join(", ")}]` : ""}`;
    });
}

/** The current form of code that named Project isolation "deployment backends". Uses whose answer has another shape are left. */
export function migrateIsolationSource(source: string): string {
  return source
    // The permissions an API key, a role or a service's own route names.
    .replace(/(?<![\w.-])server\.backends\.(view|manage)(?![\w-])/gu, "server.isolation.$1")
    // client.deploymentBackends.enable("docker")
    .replace(/(\??\.)deploymentBackends(\??\.)(enable|disable)\(\s*(["'`])docker\4\s*\)/gu,
      (_match, before: string, after: string, action: string) => `${before}isolation${after}setPolicy({ docker: ${action === "enable"} })`)
    // zelavis backends enable docker
    .replace(/\bzelavis([ \t]+)backends([ \t]+)(enable|disable)[ \t]+docker(?![\w-])/gu,
      (_match, first: string, second: string, action: string) => `zelavis${first}isolation${second}docker ${action === "enable" ? "on" : "off"}`)
    .replace(/\bzelavis([ \t]+)backends([ \t]+)(list|detect)(?![\w-])(?![^\n]*--json)/gu, "zelavis$1isolation$2$3");
}

/** What only the owner of the code can change, once the literal uses above were rewritten. */
const REMAINING = [
  /@zelavis\/app(?![\w-])/u,
  /\bdeploymentBackends\b|\/deployment-backends(?![\w-])|\bzelavis[ \t]+backends\b|(["'`])zelavis\/backends\1|(?<![\w.-])server\.backends\./u,
];

const sourceFiles = Effect.fn("MigrateSource.files")(function* (root: string) {
  const files: string[] = [], directories = [root];
  while (directories.length > 0) {
    const directory = directories.pop();
    if (directory === undefined) break;
    for (const entry of yield* integration(() => readdir(directory, { withFileTypes: true }))) {
      const path = join(directory, entry.name);
      // Links are not followed: what they point at may lie outside the tree the owner chose.
      if (entry.isDirectory()) { if (!SKIPPED_DIRECTORIES.has(entry.name)) directories.push(path); continue; }
      if (!entry.isFile() || !EXTENSIONS.has(extname(entry.name)) || SKIPPED_FILES.has(entry.name)) continue;
      if (files.push(path) > MAX_FILES) return yield* evaluate((): never => { throw new Error(`${root} holds more than ${MAX_FILES} source files. Choose a smaller tree.`); });
    }
  }
  return files.sort();
});

const migrateSource = Effect.fn("MigrateSource.run")(function* (args: readonly string[]): Effect.fn.Return<void, TaggedFailure> {
  if (args.includes("--help") || args.includes("-h")) { console.log(`Usage:\n  ${usage}`); return; }
  const unknown = args.find(arg => arg.startsWith("-") && arg !== "--write" && arg !== "--json");
  const targets = args.filter(arg => !arg.startsWith("-"));
  const [root] = targets;
  if (unknown !== undefined || root === undefined || targets.length !== 1) {
    return yield* evaluate((): never => { throw new Error(`${unknown === undefined ? "Name one directory." : `Unknown option ${unknown}.`}\nUsage:\n  ${usage}`); });
  }
  const write = args.includes("--write");
  if (!(yield* integration(() => lstat(root))).isDirectory()) return yield* evaluate((): never => { throw new Error(`${root} is not a directory.`); });
  const changed: string[] = [], remaining: string[] = [];
  for (const path of yield* sourceFiles(root)) {
    const name = relative(root, path);
    if ((yield* integration(() => lstat(path))).size > MAX_FILE_BYTES) { remaining.push(`${name}: larger than ${MAX_FILE_BYTES} bytes, not read`); continue; }
    const source = yield* integration(() => readFile(path, "utf8"));
    const migrated = migrateIsolationSource(migrateNativeProjectSource(source));
    if (migrated !== source) {
      changed.push(name);
      if (write) yield* integration(() => writeFile(path, migrated));
    }
    migrated.split("\n").forEach((line, index) => { if (REMAINING.some(pattern => pattern.test(line))) remaining.push(`${name}:${index + 1}: ${line.trim().slice(0, 160)}`); });
  }
  if (args.includes("--json")) console.log(JSON.stringify({ written: write, changed, remaining }, null, 2));
  else {
    for (const name of changed) console.log(`${write ? "Rewrote" : "Would rewrite"} ${name}`);
    for (const entry of remaining) console.log(`Change by hand: ${entry}`);
    if (changed.length === 0 && remaining.length === 0) console.log("Nothing here uses an earlier Zelavis contract.");
    else if (!write && changed.length > 0) console.log("Run it again with --write to apply these changes.");
  }
  if (remaining.length > 0) process.exitCode = 1;
});

/** Host-local: it edits files the owner names, so no endpoint offers it. */
export function runMigrateSourceCommand(args: readonly string[]): Promise<void> {
  return present(migrateSource(args));
}
