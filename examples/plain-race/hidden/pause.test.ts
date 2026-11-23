import assert from "node:assert/strict";
import { test } from "node:test";
import { Assay } from "../src/assay.ts";
import { fresh, refuses } from "./common.ts";

test("a paused assay refuses claims and says why", () => {
  const assay = fresh();
  assay.pause("quota");
  refuses(() => assay.claim("s1", "local"), "Paused", { reason: "quota" });
  refuses(() => assay.pause("again"), "AlreadyPaused");
});
test("a claimed seat still settles while paused", () => {
  const assay = fresh();
  assay.claim("s1", "local");
  assay.pause("quota");
  assay.settle("s1", 1, true);
  assert.equal(assay.score.graded, 1);
});
test("resume lets claims through again", () => {
  const assay = fresh();
  assay.pause("quota");
  assay.resume();
  assert.equal(assay.claim("s1", "local"), 100_000);
  refuses(() => assay.resume(), "NotPaused");
});
test("pause needs a running assay", () => refuses(() => new Assay().pause("x"), "NotRunning"));
