import { describe, expect, it } from "vitest";
import ledger from "./check-migration-ledger.js";

const { compare, localVersions, parseLedger } = ledger;

const list = (rows) =>
  `Initialising login role...\nConnecting to remote database...\n${JSON.stringify({ migrations: rows, message: "Migrations listed" })}\nA new version of Supabase CLI is available\n`;

describe("check-migration-ledger", () => {
  it("passes when every local version is on the remote", () => {
    const text = list([
      { local: "20260101000000", remote: "20260101000000" },
      { local: "20260102000000", remote: "20260102000000" },
    ]);
    expect(compare(text, ["20260101000000", "20260102000000"])).toEqual({ missing: [], remoteOnly: [] });
  });

  it("names a local version the remote lacks", () => {
    const text = list([
      { local: "20260101000000", remote: "20260101000000" },
      { local: "20260102000000", remote: "" },
    ]);
    expect(compare(text, ["20260101000000", "20260102000000"]).missing).toEqual(["20260102000000"]);
  });

  it("reports remote-only versions without counting them missing", () => {
    const text = list([
      { local: "20260101000000", remote: "20260101000000" },
      { local: "", remote: "20260105000000" },
    ]);
    expect(compare(text, ["20260101000000"])).toEqual({ missing: [], remoteOnly: ["20260105000000"] });
  });

  it("reads the table form too", () => {
    const text = [
      "Connecting to remote database...",
      "   Local            | Remote           | Time (UTC)            ",
      "  ------------------|------------------|-----------------------",
      "   `20260101000000` | `20260101000000` | `2026-01-01 00:00:00` ",
      "   `20260102000000` |                  | `2026-01-02 00:00:00` ",
      "                    | `20260105000000` | `2026-01-05 00:00:00` ",
    ].join("\n");
    expect(compare(text, ["20260101000000", "20260102000000"])).toEqual({
      missing: ["20260102000000"],
      remoteOnly: ["20260105000000"],
    });
  });

  it("never reads a failed connection as a pass", () => {
    expect(compare("failed to connect to postgres\n", ["20260101000000"])).toBeNull();
    expect(compare(list([]), ["20260101000000"])).toBeNull();
    expect(parseLedger('{"migrations": not json')).toBeNull();
  });

  it("reads the repo's migration versions", () => {
    const versions = localVersions();
    expect(versions.length).toBeGreaterThan(0);
    expect(versions.every((v) => /^\d{14}$/.test(v))).toBe(true);
  });
});
