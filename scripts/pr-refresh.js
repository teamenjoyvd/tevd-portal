#!/usr/bin/env node
"use strict";

/**
 * 2611-DEV-847 — keep auto-merge PRs tested against the latest main, one at a
 * time. The repo is user-owned, so GitHub's merge queue is not available; this
 * is the small version of one.
 *
 * Run by .github/workflows/pr-refresh.yml after every push to main and on PR
 * events. Walks the open auto-merge PRs oldest first:
 *   - a PR with a failing check is skipped (it would not merge anyway);
 *   - the first PR that is behind main gets main merged in, and the walk stops;
 *   - the first PR that is up to date stops the walk: its checks are running or
 *     it is about to merge, and that merge triggers the next run.
 * A PR whose update conflicts gets one comment and the walk moves on.
 *
 * Needs GH_TOKEN = the PR_UPDATE_TOKEN secret: a merge pushed with GITHUB_TOKEN
 * starts no workflows, so the refreshed PR would never get its checks.
 * Merges, never rebases: rebasing rewrites the branch (a force-push).
 */

const { spawnSync } = require("node:child_process");

// Checks that never block a merge decision: this workflow's own jobs.
const OWN_WORKFLOW = "PR refresh";
const FAILED = new Set(["FAILURE", "TIMED_OUT", "ACTION_REQUIRED", "STARTUP_FAILURE", "ERROR"]);
const CONFLICT_MARK = "<!-- pr-refresh:conflict -->";

/** Summarises a PR's statusCheckRollup: any failing check, any still running. */
function checkSummary(rollup) {
  let failing = false;
  let pending = false;
  for (const c of rollup || []) {
    if (c.workflowName === OWN_WORKFLOW) continue;
    if (c.__typename === "StatusContext") {
      if (FAILED.has(c.state)) failing = true;
      else if (c.state === "PENDING" || c.state === "EXPECTED") pending = true;
    } else if (c.status !== "COMPLETED") {
      pending = true;
    } else if (FAILED.has(c.conclusion)) {
      failing = true;
    }
  }
  return { failing, pending };
}

/** Open, non-draft, same-repo PRs with auto-merge on, oldest first. */
function candidates(prs) {
  return prs
    .filter((p) => !p.isDraft && p.autoMergeRequest && !p.isCrossRepository)
    .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
}

/** What to do with one candidate: "skip" (failing), "update" (behind) or "stop". */
function classify(pr, behindBy) {
  if (checkSummary(pr.statusCheckRollup).failing) return "skip";
  return behindBy > 0 ? "update" : "stop";
}

function gh(args) {
  const r = spawnSync("gh", args, { encoding: "utf8" });
  return { ok: r.status === 0, stdout: (r.stdout || "").trim(), stderr: (r.stderr || "").trim() };
}

function main() {
  const repo = process.env.GITHUB_REPOSITORY;
  if (!repo) throw new Error("GITHUB_REPOSITORY is not set.");
  if (!process.env.GH_TOKEN) {
    console.log("pr-refresh: PR_UPDATE_TOKEN is not set; nothing to do.");
    return;
  }

  const list = gh([
    "pr", "list", "--repo", repo, "--base", "main", "--state", "open", "--limit", "50",
    "--json", "number,isDraft,autoMergeRequest,isCrossRepository,createdAt,headRefOid,headRefName,statusCheckRollup",
  ]);
  if (!list.ok) throw new Error(`gh pr list failed: ${list.stderr}`);
  const queue = candidates(JSON.parse(list.stdout || "[]"));
  if (queue.length === 0) {
    console.log("pr-refresh: no auto-merge PR is waiting.");
    return;
  }

  for (const pr of queue) {
    const cmp = gh(["api", `repos/${repo}/compare/main...${pr.headRefOid}`, "--jq", ".behind_by"]);
    if (!cmp.ok) throw new Error(`compare for #${pr.number} failed: ${cmp.stderr}`);
    const decision = classify(pr, Number(cmp.stdout));
    console.log(`pr-refresh: #${pr.number} (${pr.headRefName}) behind ${cmp.stdout} → ${decision}`);
    if (decision === "skip") continue;
    if (decision === "stop") return;

    const upd = gh([
      "api", "-X", "PUT", `repos/${repo}/pulls/${pr.number}/update-branch`,
      "-f", `expected_head_sha=${pr.headRefOid}`,
    ]);
    if (upd.ok) {
      console.log(`pr-refresh: merged main into #${pr.number}; its checks re-run now.`);
      return;
    }
    if (!/conflict/i.test(upd.stderr + upd.stdout)) {
      throw new Error(`update-branch for #${pr.number} failed: ${upd.stderr || upd.stdout}`);
    }
    console.log(`pr-refresh: #${pr.number} conflicts with main; moving on.`);
    const seen = gh(["api", `repos/${repo}/issues/${pr.number}/comments`, "--paginate", "--jq", `.[].body | select(contains("${CONFLICT_MARK}"))`]);
    if (seen.ok && seen.stdout === "") {
      gh([
        "pr", "comment", String(pr.number), "--repo", repo, "--body",
        `${CONFLICT_MARK}\nThis PR conflicts with \`main\`, so it can't be brought up to date automatically. Merge \`main\` into the branch, resolve the conflicts and push; auto-merge stays on.`,
      ]);
    }
  }
  console.log("pr-refresh: every waiting PR is failing or conflicting.");
}

if (require.main === module) {
  try {
    main();
  } catch (e) {
    console.error(`pr-refresh: ${e.message}`);
    process.exit(1);
  }
}

module.exports = { checkSummary, candidates, classify };
