#!/usr/bin/env node
"use strict";

/**
 * Migration order gate (2612-DEV-1040).
 *
 * Every migration a branch adds must sort after the newest migration on the
 * base branch. migrate-prod.yml applies migrations to PROD with a plain
 * `supabase db push`, which refuses a file dated before the newest one PROD
 * already holds ("Found local migration files to be inserted before the last
 * migration on remote database"). A branch dates its migration when it is
 * written, but branches merge in another order, so without this check the
 * failure shows only after merge, at the PROD step (#1039 nearly did this).
 *
 * `--include-all` is not the fix: PROD would then apply migrations in an order
 * the replay job (filename order) never tested.
 *
 * Usage: node scripts/check-migration-order.js [<base-ref>]   (default origin/main)
 *
 * Exit 0: every added migration sorts after the base's newest.
 * Exit 1: one or more do not; prints the versions to re-date them to.
 * Exit 2: the base's migrations could not be read (a missing ref must never
 *         read as "nothing out of order").
 */

const { execFileSync } = require("child_process");
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..");
const MIGRATIONS = "supabase/migrations";
const FILE_RE = /^(\d{14})_.*\.sql$/;

/** Migration filenames in a list, sorted (version order = filename order). */
function migrationFiles(names) {
  return names.filter((n) => FILE_RE.test(n)).sort();
}

const versionOf = (file) => file.slice(0, 14);

/**
 * The version after `prev`: today's first counter (`YYYYMMDD000100`) when that
 * is later, else `prev` with its counter (`YYYYMMDD00NN00`) raised by one,
 * rolling to the next day after 99. `today` is `YYYYMMDD`.
 */
function nextVersion(prev, today) {
  const todayFirst = `${today}000100`;
  if (todayFirst > prev) return todayFirst;
  const counter = Number(prev.slice(10, 12)) + 1;
  if (counter <= 99) return `${prev.slice(0, 10)}${String(counter).padStart(2, "0")}00`;
  const d = new Date(Date.UTC(+prev.slice(0, 4), +prev.slice(4, 6) - 1, +prev.slice(6, 8) + 1));
  const day = d.toISOString().slice(0, 10).replace(/-/g, "");
  return `${day}000100`;
}

/**
 * Compares the branch's migrations with the base's.
 * Returns { newest, added, moves }: `added` are the branch's new files in
 * order; `moves` are { file, to } for each one that must be re-dated. A file
 * that already sorts after the base's newest and after every re-dated file
 * before it keeps its version, so the branch's own order never changes.
 */
function checkOrder(baseFiles, headFiles, today) {
  const base = migrationFiles(baseFiles);
  const baseVersions = new Set(base.map(versionOf));
  const newest = base.length > 0 ? versionOf(base[base.length - 1]) : "";
  const added = migrationFiles(headFiles).filter((f) => !baseVersions.has(versionOf(f)));

  const moves = [];
  let prev = newest;
  for (const file of added) {
    const v = versionOf(file);
    if (v > prev) {
      prev = v;
      continue;
    }
    prev = nextVersion(prev, today);
    moves.push({ file, to: `${prev}${file.slice(14)}` });
  }
  return { newest, added, moves };
}

function baseMigrationFiles(ref) {
  const out = execFileSync("git", ["ls-tree", "--name-only", `${ref}:${MIGRATIONS}`], {
    cwd: ROOT,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  });
  return out.split("\n").filter(Boolean);
}

function report({ newest, moves }, ref) {
  const lines = [
    `check-migration-order: ${moves.length} migration(s) dated at or before ${newest}, the newest on ${ref}.`,
    "migrate-prod.yml would refuse them at the PROD step after merge. Re-date them (order kept):",
    "",
  ];
  for (const { file, to } of moves) lines.push(`  git mv ${MIGRATIONS}/${file} ${MIGRATIONS}/${to}`);
  lines.push(
    "",
    "If an old version was already pushed to DEV for a preview, bring DEV's ledger in line",
    "(after `npm run check:env` reports DEV):",
    "",
  );
  for (const { file } of moves) lines.push(`  supabase migration repair --status reverted ${versionOf(file)}`);
  lines.push("  supabase db push", "", "Details: docs/ai/GOTCHAS.md, \"Migration order\".");
  return lines.join("\n");
}

function main() {
  const ref = process.argv[2] || "origin/main";
  let baseFiles;
  try {
    baseFiles = baseMigrationFiles(ref);
  } catch (e) {
    console.error(`check-migration-order: cannot read ${MIGRATIONS} on ${ref} (git fetch origin?): ${e.message.trim()}`);
    process.exit(2);
  }
  const headFiles = fs.readdirSync(path.join(ROOT, MIGRATIONS));
  const today = new Date().toISOString().slice(0, 10).replace(/-/g, "");
  const result = checkOrder(baseFiles, headFiles, today);

  if (result.moves.length > 0) {
    console.error(report(result, ref));
    process.exit(1);
  }
  console.log(
    result.added.length === 0
      ? "check-migration-order: no new migrations."
      : `check-migration-order: ${result.added.length} new migration(s), all after ${result.newest} on ${ref}.`,
  );
}

if (require.main === module) main();

module.exports = { checkOrder, nextVersion, migrationFiles, report };
