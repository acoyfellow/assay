import assert from "node:assert/strict";
import { test } from "node:test";
import { fresh } from "./common.ts";

test("passing seats, cheapest first; failures left out", () => {
  const assay = fresh();
  assay.claim("s1", "local");
  assay.claim("s2", "local");
  assay.settle("s2", 30_000, true);
  assay.settle("s1", 10_000, true);
  assert.deepEqual(assay.leaderboard, [{ seat: "s1", spentMicroUsd: 10_000 }, { seat: "s2", spentMicroUsd: 30_000 }]);
});
test("a tie is broken by seat name, a failure never appears", () => {
  const assay = fresh(400_000, ["b", "a", "c"]);
  assay.claim("b", "local");
  assay.claim("a", "local");
  assay.claim("c", "local");
  assay.settle("b", 5, true);
  assay.settle("c", 1, false);
  assay.settle("a", 5, true);
  assert.deepEqual(assay.leaderboard, [{ seat: "a", spentMicroUsd: 5 }, { seat: "b", spentMicroUsd: 5 }]);
});
