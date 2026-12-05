#!/usr/bin/env node
"use strict";

/**
 * One command from a committed branch to an auto-merging PR (2611-DEV-805).
 * Order and rules: AGENTS.md "PR flow".
 *
 *   npm run pr               overlap check, full local gate, mark a draft PR
 *                            ready, push, open the PR ready for review, wait
 *                            for a CI run with real jobs on the head, turn on
 *                            auto-merge (squash) (2611-DEV-809)
 *   npm run pr -- --watch    the same, then follow the PR's checks until done
 *   npm run pr -- --no-merge the same, without turning on auto-merge
 *   npm run pr -- --body-file <path>
 *                            use that file as the PR body, when opening the PR
 *                            and when updating an open one (2611-DEV-839)
 *
 * GitHub then decides: the PR merges itself once every required check in the
 * protect-main ruleset is green (including the Vercel preview smoke and the
 * authenticated E2E). Migrations on main go DEV then PROD by themselves
 * (migrate-prod.yml), and the production smoke runs after the deploy.
 *
 * Refuses: main or a branch name outside dev/[YYMM]-DEV-[GH#] and claude/*,
 * uncommitted changes, a branch with no commits ahead of origin/main, or a
 * failing local gate. Never force-pushes.
 */

const { spawnSync } = require("child_process");
const fs = require("fs");
const path = require("path");
const rules = require("./lib/rules");

const ROOT = path.resolve(__dirname, "..");
const BASE = "origin/main";
/**
 * Flags plus the one valued option. A missing or flag-shaped value is an error,
 * not a silent default: a body that quietly fell back to the generated one is
 * exactly the edit-after-open this option exists to remove.
 */
function parseArgs(argv) {
  const flags = new Set();
  let bodyFile = null;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--body-file") {
      const value = argv[i + 1];
      if (!value || value.startsWith("--")) throw new Error("--body-file needs a path.");
      bodyFile = value;
      i++;
    } else {
      flags.add(argv[i]);
    }
  }
  return { flags, bodyFile };
}

/**
 * Only an OPEN PR counts as this branch's PR (2611-DEV-839). `gh pr view
 * <branch>` also returns merged and closed ones, so a branch name used again
 * pushed its commit and reported the merged PR instead of opening a new one.
 */
function openPrArgs(branch) {
  return ["pr", "list", "--head", branch, "--state", "open", "--json", "number,isDraft,url", "--limit", "1"];
}

function run(cmd, cmdArgs, { quiet = false } = {}) {
  const r = spawnSync(cmd, cmdArgs, {
    cwd: ROOT,
    stdio: quiet ? "pipe" : "inherit",
    encoding: "utf8",
    shell: process.platform === "win32" && cmd !== process.execPath,
  });
  return { ok: !r.error && r.status === 0, stdout: (r.stdout || "").trim(), stderr: (r.stderr || "").trim() };
}

function die(msg) {
  console.error(`pr: ${msg}`);
  process.exit(1);
}

function step(name) {
  console.log(`\npr ▸ ${name}`);
}

/** The issue number from dev/[YYMM]-DEV-[GH#], or null for claude/* branches. */
function issueFromBranch(branch) {
  const m = branch.match(/^dev\/(\d{4}-DEV-(\d+))$/);
  return m ? { id: m[1], number: m[2] } : null;
}

/**
 * A draft PR is marked ready BEFORE the push (2611-DEV-809). ci.yml skips every
 * job while `pull_request.draft` is true and a skip reports success, so a push
 * made while the PR was still a draft gave the new head all-skipped checks,
 * and the auto-merge that followed merged on them (PR #804). Ready first, every
 * event for the new head (synchronize, ready_for_review) carries draft: false.
 */
function readyThenPush(branch, pr, runFn) {
  if (pr && pr.isDraft) {
    step(`Mark PR #${pr.number} ready for review`);
    if (!runFn("gh", ["pr", "ready", String(pr.number)]).ok) return { ok: false, error: "could not mark the PR ready." };
  }
  step(`Push ${branch}`);
  // The pre-push hook would re-run the fast half of the gate that just passed.
  if (!runFn("git", ["push", "--no-verify", "-u", "origin", `HEAD:refs/heads/${branch}`]).ok) {
    return { ok: false, error: "git push failed." };
  }
  return { ok: true };
}

/**
 * True when a CI run's jobs actually run: at least one job is not skipped.
 * Every ci.yml job carries `if: draft != true`, so a run whose event saw a
 * draft has only skipped jobs, and those count as passing required checks.
 */
function isRealCiRun(jobs) {
  return (jobs || []).some((j) => !(j.status === "completed" && j.conclusion === "skipped"));
}

const sleepSync = (ms) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);

/**
 * Auto-merge goes on only once a CI run on `sha` is running real jobs
 * (2611-DEV-809). Until then the head may carry only all-skipped checks from a
 * draft-time run (a draft whose head was pushed earlier, so the push here sent
 * nothing new), and GitHub would merge on them before the ready_for_review run
 * replaces them. A real run's jobs are created together, so once one exists
 * the skipped results are superseded.
 */
function waitForRealCi(sha, { run: runFn, sleep = sleepSync, now = Date.now, timeoutMs = 5 * 60_000, pollMs = 10_000 } = {}) {
  const deadline = now() + timeoutMs;
  for (;;) {
    const runs = runFn(
      "gh",
      ["api", `repos/{owner}/{repo}/actions/workflows/ci.yml/runs?event=pull_request&head_sha=${sha}`, "--jq", "[.workflow_runs[].id]"],
      { quiet: true },
    );
    if (runs.ok) {
      for (const id of JSON.parse(runs.stdout || "[]")) {
        const jobs = runFn("gh", ["api", `repos/{owner}/{repo}/actions/runs/${id}/jobs`, "--jq", "[.jobs[] | {status, conclusion}]"], {
          quiet: true,
        });
        if (jobs.ok && isRealCiRun(JSON.parse(jobs.stdout || "[]"))) return { ok: true, runId: id };
      }
    }
    if (now() >= deadline) {
      return { ok: false, error: `no CI run with real jobs on ${sha.slice(0, 7)} after ${Math.round(timeoutMs / 60_000)} min.` };
    }
    sleep(pollMs);
  }
}

function main() {
  let parsed;
  try {
    parsed = parseArgs(process.argv.slice(2));
  } catch (e) {
    die(e.message);
  }
  const args = parsed.flags;
  const bodyFile = parsed.bodyFile === null ? null : path.resolve(process.cwd(), parsed.bodyFile);
  if (bodyFile !== null && !fs.existsSync(bodyFile)) die(`--body-file ${bodyFile} does not exist.`);

  const branch = run("git", ["branch", "--show-current"], { quiet: true }).stdout;
  if (!branch) die("not on a branch (detached HEAD).");
  if (branch === "main" || branch === "master") die("refusing to open a PR from main.");
  if (!rules.isValidBranchName(branch)) die(`branch "${branch}" is not dev/[YYMM]-DEV-[GH#] or claude/*.`);

  if (run("git", ["status", "--porcelain"], { quiet: true }).stdout) {
    die("uncommitted changes. Commit them first; the PR is built from commits only.");
  }

  step("Fetch origin");
  if (!run("git", ["fetch", "-q", "origin"]).ok) die("git fetch origin failed.");
  // The PR refresh workflow (2611-DEV-847) merges main into a waiting PR on the
  // remote, so the remote branch can hold commits this checkout lacks. Merge
  // them in rather than push over them (never a force-push).
  const remoteRef = `refs/remotes/origin/${branch}`;
  if (run("git", ["rev-parse", "--verify", "-q", remoteRef], { quiet: true }).ok) {
    const missing = run("git", ["rev-list", "--count", `HEAD..${remoteRef}`], { quiet: true }).stdout;
    if (missing !== "0") {
      step(`Merge origin/${branch} (${missing} commit(s) pushed elsewhere)`);
      if (!run("git", ["merge", "--no-edit", remoteRef]).ok) {
        die(`merging origin/${branch} conflicted. Resolve it, commit, and run npm run pr again.`);
      }
    }
  }
  const ahead = run("git", ["rev-list", "--count", `${BASE}..HEAD`], { quiet: true }).stdout;
  if (ahead === "0") die(`no commits ahead of ${BASE}.`);

  step("Overlap check");
  const mine = new Set(run("git", ["diff", "--name-only", `${BASE}...HEAD`], { quiet: true }).stdout.split("\n").filter(Boolean));
  const open = run("gh", ["pr", "list", "--state", "open", "--json", "number,headRefName,files"], { quiet: true });
  if (!open.ok) die(`gh pr list failed: ${open.stderr}`);
  let overlaps = 0;
  for (const pr of JSON.parse(open.stdout || "[]")) {
    if (pr.headRefName === branch) continue;
    const shared = (pr.files || []).map((f) => f.path).filter((p) => mine.has(p));
    if (shared.length) {
      overlaps++;
      console.log(`  PR #${pr.number} (${pr.headRefName}) also changes: ${shared.join(", ")}`);
    }
  }
  if (!overlaps) console.log("  no open PR touches the same files.");

  step("Local gate (verify:ci)");
  if (!run(process.execPath, ["scripts/local-gate.js", "ci"]).ok) die("local gate failed; nothing was pushed.");

  const existing = run("gh", openPrArgs(branch), { quiet: true });
  if (!existing.ok) die(`gh pr list failed: ${existing.stderr}`);
  const pr = JSON.parse(existing.stdout || "[]")[0];

  const pushed = readyThenPush(branch, pr, run);
  if (!pushed.ok) die(pushed.error);

  step("Pull request");
  let url;
  if (pr) {
    url = pr.url;
    if (bodyFile !== null && !run("gh", ["pr", "edit", String(pr.number), "--body-file", bodyFile], { quiet: true }).ok) {
      die("could not update the PR body.");
    }
    console.log(`  updated ${url}`);
  } else {
    const issue = issueFromBranch(branch);
    const subject = run("git", ["log", "--format=%s", `${BASE}..HEAD`], { quiet: true }).stdout.split("\n").pop();
    let title = subject;
    if (issue && !title.startsWith(`[${issue.id}]`)) title = `[${issue.id}] ${title}`;
    const commits = run("git", ["log", "--reverse", "--format=- %s", `${BASE}..HEAD`], { quiet: true }).stdout;
    const body = [`## Summary`, ``, commits, ``, issue ? `Closes #${issue.number}` : ``].join("\n").trim();
    const bodyArgs = bodyFile === null ? ["--body", body] : ["--body-file", bodyFile];
    const created = run("gh", ["pr", "create", "--base", "main", "--head", branch, "--title", title, ...bodyArgs], { quiet: true });
    if (!created.ok) die(`gh pr create failed: ${created.stderr}`);
    url = created.stdout.split("\n").pop();
    console.log(`  opened ${url}`);
  }

  if (!args.has("--no-merge")) {
    const sha = run("git", ["rev-parse", "HEAD"], { quiet: true }).stdout;
    step(`Wait for a CI run with real jobs on ${sha.slice(0, 7)}`);
    const ci = waitForRealCi(sha, { run });
    if (!ci.ok) die(`${ci.error} Auto-merge NOT turned on; the PR is open and ready. Run npm run pr again once CI runs.`);
    console.log(`  CI run ${ci.runId} is running its jobs.`);

    step("Auto-merge (squash) once required checks pass");
    if (!run("gh", ["pr", "merge", url, "--auto", "--squash"]).ok) {
      console.warn("  auto-merge not enabled (is allow_auto_merge on for the repo?). The PR is open and ready.");
    }
  }

  if (args.has("--watch")) {
    step("Checks");
    run("gh", ["pr", "checks", url, "--watch", "--fail-fast"]);
  }
  console.log(`\npr: ${url}`);
}

if (require.main === module) main();

module.exports = { issueFromBranch, parseArgs, openPrArgs, readyThenPush, isRealCiRun, waitForRealCi };
