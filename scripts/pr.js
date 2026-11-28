#!/usr/bin/env node
"use strict";

/**
 * One command from a committed branch to an auto-merging PR (2611-DEV-805).
 * Order and rules: AGENTS.md "PR flow".
 *
 *   npm run pr               overlap check, full local gate, push, open the PR
 *                            ready for review, turn on auto-merge (squash)
 *   npm run pr -- --watch    the same, then follow the PR's checks until done
 *   npm run pr -- --no-merge the same, without turning on auto-merge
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
const path = require("path");
const rules = require("./lib/rules");

const ROOT = path.resolve(__dirname, "..");
const BASE = "origin/main";
const args = new Set(process.argv.slice(2));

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

function main() {
  const branch = run("git", ["branch", "--show-current"], { quiet: true }).stdout;
  if (!branch) die("not on a branch (detached HEAD).");
  if (branch === "main" || branch === "master") die("refusing to open a PR from main.");
  if (!rules.isValidBranchName(branch)) die(`branch "${branch}" is not dev/[YYMM]-DEV-[GH#] or claude/*.`);

  if (run("git", ["status", "--porcelain"], { quiet: true }).stdout) {
    die("uncommitted changes. Commit them first; the PR is built from commits only.");
  }

  step("Fetch origin");
  if (!run("git", ["fetch", "-q", "origin"]).ok) die("git fetch origin failed.");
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

  step(`Push ${branch}`);
  // The pre-push hook would re-run the fast half of the gate that just passed.
  if (!run("git", ["push", "--no-verify", "-u", "origin", `HEAD:refs/heads/${branch}`]).ok) die("git push failed.");

  step("Pull request");
  const existing = run("gh", ["pr", "view", branch, "--json", "number,isDraft,url"], { quiet: true });
  let url;
  if (existing.ok) {
    const pr = JSON.parse(existing.stdout);
    url = pr.url;
    if (pr.isDraft && !run("gh", ["pr", "ready", String(pr.number)]).ok) die("could not mark the PR ready.");
    console.log(`  updated ${url}`);
  } else {
    const issue = issueFromBranch(branch);
    const subject = run("git", ["log", "--format=%s", `${BASE}..HEAD`], { quiet: true }).stdout.split("\n").pop();
    let title = subject;
    if (issue && !title.startsWith(`[${issue.id}]`)) title = `[${issue.id}] ${title}`;
    const commits = run("git", ["log", "--reverse", "--format=- %s", `${BASE}..HEAD`], { quiet: true }).stdout;
    const body = [`## Summary`, ``, commits, ``, issue ? `Closes #${issue.number}` : ``].join("\n").trim();
    const created = run("gh", ["pr", "create", "--base", "main", "--head", branch, "--title", title, "--body", body], { quiet: true });
    if (!created.ok) die(`gh pr create failed: ${created.stderr}`);
    url = created.stdout.split("\n").pop();
    console.log(`  opened ${url}`);
  }

  if (!args.has("--no-merge")) {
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

module.exports = { issueFromBranch };
