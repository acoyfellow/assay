import assert from "node:assert/strict";
import { test } from "node:test";
import { Assay } from "../src/assay.ts";
import { fresh, refuses } from "./common.ts";

test("a top-up lets a seat that did not fit be claimed", () => {
  const assay = fresh(150_000);
  assay.claim("s1", "local");
  refuses(() => assay.claim("s2", "local"), "OverBudget", { remainingMicroUsd: 50_000, neededMicroUsd: 100_000 });
  assert.equal(assay.topUp(60_000), 210_000);
  assert.equal(assay.claim("s2", "local"), 100_000);
});
test("the score shows the new budget", () => {
  const assay = fresh(150_000);
  assay.topUp(50_000);
  assert.equal(assay.score.budgetMicroUsd, 200_000);
  assert.equal(assay.score.status, "running");
});
test("zero is refused", () => refuses(() => fresh().topUp(0), "NothingToAdd"));
test("no top-up before start", () => refuses(() => new Assay().topUp(5), "NotRunning"));
