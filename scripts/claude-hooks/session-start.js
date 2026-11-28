#!/usr/bin/env node
"use strict";

// Claude Code SessionStart hook (2611-DEV-805), wired in .claude/settings.json.
// Gets a checkout ready without anyone running the setup steps by hand:
//   - core.hooksPath -> .githooks (the pre-push gate), in any checkout
//   - in a .claude/worktrees/* worktree: copy the env files from the main
//     checkout (npm run env:worktree) when they are missing, and run npm ci
//     when node_modules is missing
// Each step is skipped when already done, so a resumed session costs nothing.
// Fail-open: a failed step is reported to the session and never blocks it.
// Stdout becomes session context, so it stays to one line per action.

const { spawnSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..", "..");

function run(cmd, args) {
  const r = spawnSync(cmd, args, {
    cwd: ROOT,
    stdio: "pipe",
    encoding: "utf8",
    shell: process.platform === "win32" && cmd !== process.execPath,
  });
  return { ok: !r.error && r.status === 0, out: `${r.stdout || ""}${r.stderr || ""}`.trim() };
}

function lastLine(text) {
  return text.split("\n").filter(Boolean).pop() || "";
}

const notes = [];

try {
  if (run("git", ["config", "--get", "core.hooksPath"]).out !== ".githooks") {
    const r = run("git", ["config", "core.hooksPath", ".githooks"]);
    notes.push(r.ok ? "set core.hooksPath to .githooks (pre-push gate on)" : `could not set core.hooksPath: ${lastLine(r.out)}`);
  }

  const inWorktree = ROOT.split(path.sep).join("/").includes("/.claude/worktrees/");
  if (inWorktree) {
    if (!fs.existsSync(path.join(ROOT, ".env.local"))) {
      const r = run(process.execPath, ["scripts/setup-worktree-env.js"]);
      notes.push(r.ok ? "copied env files from the main checkout" : `env:worktree failed: ${lastLine(r.out)}`);
    }
    // npm writes node_modules/.package-lock.json on install: a lockfile newer
    // than it means main gained dependencies since (a worktree reused across
    // merges type-checks red on missing modules otherwise).
    const installed = path.join(ROOT, "node_modules", ".package-lock.json");
    const lock = path.join(ROOT, "package-lock.json");
    const stale = !fs.existsSync(installed) || fs.statSync(lock).mtimeMs > fs.statSync(installed).mtimeMs;
    if (stale) {
      const r = run("npm", ["ci", "--no-audit", "--no-fund"]);
      notes.push(r.ok ? "ran npm ci" : `npm ci failed: ${lastLine(r.out)}`);
    }
  }
} catch (e) {
  notes.push(`worktree setup hook error: ${e.message}`);
}

if (notes.length) console.log(`Worktree setup: ${notes.join("; ")}.`);
process.exit(0);
