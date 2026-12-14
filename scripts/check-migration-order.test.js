import { describe, expect, it } from "vitest";
import order from "./check-migration-order.js";

const { checkOrder, nextVersion, report } = order;

const BASE = [
  "20261213000300_2612_feat_1028_bp_journey.sql",
  "20261214000100_2612_feat_1028_bp_step_one_call.sql",
  "README.md",
];

describe("check-migration-order", () => {
  it("passes a branch with no new migrations", () => {
    expect(checkOrder(BASE, BASE, "20261214")).toEqual({
      newest: "20261214000100",
      added: [],
      moves: [],
    });
  });

  it("passes new migrations dated after the base's newest", () => {
    const head = [...BASE, "20261214000200_a.sql", "20261215000000_b.sql"];
    const r = checkOrder(BASE, head, "20261215");
    expect(r.added).toEqual(["20261214000200_a.sql", "20261215000000_b.sql"]);
    expect(r.moves).toEqual([]);
  });

  it("re-dates a migration older than the base's newest (the #1039 case)", () => {
    const head = [...BASE, "20261213000400_2612_feat_1029_series_place_history.sql"];
    expect(checkOrder(BASE, head, "20261214").moves).toEqual([
      {
        file: "20261213000400_2612_feat_1029_series_place_history.sql",
        to: "20261214000200_2612_feat_1029_series_place_history.sql",
      },
    ]);
  });

  it("counts a file whose version the base already has as the base's own", () => {
    // A version clash is the replay job's to catch, not a new migration.
    const head = [...BASE, "20261214000100_other.sql"];
    expect(checkOrder(BASE, head, "20261214").added).toEqual([]);
  });

  it("uses today's date when it is later than the base's newest", () => {
    const head = [...BASE, "20261210000100_late.sql"];
    expect(checkOrder(BASE, head, "20261220").moves[0].to).toBe("20261220000100_late.sql");
  });

  it("keeps the branch's own order: a later file that would collide moves too", () => {
    const head = [...BASE, "20261213000400_first.sql", "20261214000200_second.sql"];
    expect(checkOrder(BASE, head, "20261214").moves).toEqual([
      { file: "20261213000400_first.sql", to: "20261214000200_first.sql" },
      { file: "20261214000200_second.sql", to: "20261214000300_second.sql" },
    ]);
  });

  it("leaves a later file alone when there is room before it", () => {
    const head = [...BASE, "20261213000400_first.sql", "20261216000100_second.sql"];
    expect(checkOrder(BASE, head, "20261214").moves).toEqual([
      { file: "20261213000400_first.sql", to: "20261214000200_first.sql" },
    ]);
  });

  it("treats an empty base as having no newest", () => {
    expect(checkOrder([], ["20260101000000_a.sql"], "20260101").moves).toEqual([]);
  });

  it("raises the counter and rolls to the next day after 99", () => {
    expect(nextVersion("20261214000100", "20261214")).toBe("20261214000200");
    expect(nextVersion("20261214009900", "20261214")).toBe("20261215000100");
    expect(nextVersion("20261231009900", "20261201")).toBe("20270101000100");
  });

  it("prints the git mv and DEV ledger repair for each move", () => {
    const text = report(
      { newest: "20261214000100", moves: [{ file: "20261213000400_x.sql", to: "20261214000200_x.sql" }] },
      "origin/main",
    );
    expect(text).toContain("git mv supabase/migrations/20261213000400_x.sql supabase/migrations/20261214000200_x.sql");
    expect(text).toContain("supabase migration repair --status reverted 20261213000400");
    expect(text).toContain("supabase db push");
  });
});
