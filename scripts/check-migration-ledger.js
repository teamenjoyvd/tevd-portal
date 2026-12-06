#!/usr/bin/env node
"use strict";

/**
 * Proves a hosted project's migration ledger holds every migration in
 * supabase/migrations/ (2611-DEV-805). Used by migrate-prod.yml after each
 * `supabase db push`: PROD is only reached once DEV passes this check.
 *
 * Usage: supabase migration list --remote="$DB_URL" | node scripts/check-migration-ledger.js
 *
 * Exit 0: every local migration is in the remote ledger.
 * Exit 1: one or more are missing, or the input held no ledger at all (a
 *         failed connection must never read as "nothing missing").
 * Remote-only versions (another open branch applied to DEV) are reported, not
 * failed: they are not this commit's migrations.
 */

const fs = require("fs");
const path = require("path");

const MIGRATIONS_DIR = path.resolve(__dirname, "..", "supabase", "migrations");

/**
 * Rows of { local, remote }, or null when there is no ledger in the text.
 * The CLI prints either a JSON object (v3) or a `Local | Remote | Time` table
 * (which one depends on how its streams are piped), with progress lines around
 * it; both are read.
 */
function parseLedger(text) {
  const start = text.indexOf('{"migrations"');
  if (start !== -1) {
    const end = text.indexOf("\n", start);
    try {
      const parsed = JSON.parse(end === -1 ? text.slice(start) : text.slice(start, end));
      return Array.isArray(parsed.migrations) ? parsed.migrations : null;
    } catch {
      return null;
    }
  }
  const rows = [];
  for (const line of text.split("\n")) {
    const cells = line.split("|").map((c) => c.replace(/`/g, "").trim());
    if (cells.length < 3) continue;
    const [local, remote] = cells;
    const isVersion = (v) => v === "" || /^\d{14}$/.test(v);
    if ((local || remote) && isVersion(local) && isVersion(remote)) rows.push({ local, remote });
  }
  return rows.length > 0 ? rows : null;
}

function localVersions(dir = MIGRATIONS_DIR) {
  return fs
    .readdirSync(dir)
    .filter((f) => /^\d{14}_.*\.sql$/.test(f))
    .map((f) => f.slice(0, 14))
    .sort();
}

/** { missing, remoteOnly } or null when the ledger could not be read. */
function compare(text, local) {
  const rows = parseLedger(text);
  if (!rows || rows.length === 0) return null;
  const remote = new Set(rows.map((r) => String(r.remote || "").trim()).filter(Boolean));
  const localSet = new Set(local);
  return {
    missing: local.filter((v) => !remote.has(v)),
    remoteOnly: [...remote].filter((v) => !localSet.has(v)).sort(),
  };
}

function main() {
  const text = fs.readFileSync(0, "utf8");
  const local = localVersions();
  const result = compare(text, local);
  if (!result) {
    console.error("check-migration-ledger: no migration ledger in the input (connection failed?).");
    process.exit(1);
  }
  if (result.remoteOnly.length > 0) {
    console.log(`Remote holds ${result.remoteOnly.length} version(s) not on this commit: ${result.remoteOnly.join(", ")}`);
  }
  if (result.missing.length > 0) {
    console.error(`Missing from the remote ledger: ${result.missing.join(", ")}`);
    process.exit(1);
  }
  console.log(`Remote ledger holds all ${local.length} local migrations.`);
}

if (require.main === module) main();

module.exports = { parseLedger, localVersions, compare };
