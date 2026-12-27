#!/usr/bin/env node
// `pnpm release:check:github`: qualifies the checked-out release commit on GitHub's free runners instead of this machine.
// It pushes a `qualify/<commit>` tag, which starts .github/workflows/release-qualification.yml, waits for every part,
// removes the tag and prints the same `Qualified <sha>` that `pnpm release:check` does. Run again for a commit already
// started, it follows that run. It publishes nothing. Needs `gh` signed in and permission to push.
import { execFileSync } from "node:child_process";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";

const WORKFLOW = ".github/workflows/release-qualification.yml";
const capture = (command, args) => execFileSync(command, args, { encoding: "utf8", maxBuffer: 16 * 1024 * 1024 }).trim();
const api = (path) => JSON.parse(capture("gh", ["api", path]));
const minutes = (from, to) => `${((Date.parse(to) - Date.parse(from)) / 60_000).toFixed(1)} min`;

/** The newest qualification of the commit, or undefined. */
export function qualificationOf(sha, runs) {
  return runs.filter((run) => run.path === WORKFLOW && run.head_sha === sha && run.event === "push")
    .sort((left, right) => right.run_number - left.run_number)[0];
}

/** Qualified only when the run succeeded and every one of its parts did: a skipped or cancelled part proves nothing. */
export function verdict(run, jobs) {
  const unproven = jobs.filter((job) => job.conclusion !== "success").map((job) => `${job.name} (${job.conclusion ?? job.status})`);
  return { qualified: run.status === "completed" && run.conclusion === "success" && jobs.length > 0 && jobs.length === run.total_jobs && unproven.length === 0, unproven };
}

async function main() {
  if (capture("git", ["status", "--porcelain"]) !== "") throw new Error("Commit first: GitHub qualifies a commit, not this folder.");
  const sha = capture("git", ["rev-parse", "HEAD"]);
  const repository = capture("gh", ["repo", "view", "--json", "nameWithOwner", "--jq", ".nameWithOwner"]);
  const tag = `refs/tags/qualify/${sha.slice(0, 12)}`;
  const find = () => qualificationOf(sha, api(`repos/${repository}/actions/runs?head_sha=${sha}&per_page=100`).workflow_runs);
  let run = find();
  if (run === undefined) {
    execFileSync("git", ["push", "origin", `${sha}:${tag}`], { stdio: "inherit" });
    for (let attempt = 0; attempt < 30 && run === undefined; attempt += 1) { await delay(4_000); run = find(); }
    if (run === undefined) throw new Error(`GitHub started nothing for ${tag}. Check https://github.com/${repository}/actions.`);
  }
  console.log(`Qualifying ${sha} on GitHub: ${run.html_url}`);
  const reported = new Set();
  let jobs = [], total = 0;
  for (let failures = 0; ;) {
    try {
      const answer = api(`repos/${repository}/actions/runs/${run.id}/jobs?per_page=100`);
      ({ jobs, total_count: total } = answer);
      run = api(`repos/${repository}/actions/runs/${run.id}`);
      failures = 0;
    } catch (error) {
      // GitHub answers an odd request with a 5xx. The run goes on without us.
      failures += 1;
      if (failures === 10) throw error;
    }
    for (const job of jobs) if (job.status === "completed" && !reported.has(job.id)) {
      reported.add(job.id);
      console.log(`${job.conclusion === "success" ? "PASS" : "FAIL"} ${job.name} (${minutes(job.started_at, job.completed_at)}) ${reported.size}/${total}`);
    }
    if (run.status === "completed" && jobs.every((job) => job.status === "completed")) break;
    await delay(20_000);
  }
  try { execFileSync("git", ["push", "--quiet", "origin", `:${tag}`], { stdio: ["ignore", "ignore", "pipe"] }); } catch { /* Removed by an earlier wait for this run. */ }
  const { qualified, unproven } = verdict({ ...run, total_jobs: total }, jobs);
  console.log(`Took ${minutes(run.run_started_at, run.updated_at)}.`);
  if (!qualified) {
    console.error(`Not qualified: ${unproven.join(", ") || run.conclusion}.\nRead a failure with \`gh run view ${run.id} --log-failed\`. Fix it, or only when a download failed run \`gh run rerun ${run.id} --failed\` and this command again.`);
    process.exit(1);
  }
  console.log(`Qualified ${sha}. Publish exactly this commit with:\n  ZELAVIS_RELEASE_QUALIFIED=${sha} pnpm release:publish:<alpha|latest>`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
