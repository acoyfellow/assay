import assert from "node:assert/strict";
import { test } from "node:test";
import { fresh, refuses } from "./common.ts";

test("a failed seat reopens once and can be claimed again", () => {
  const assay = fresh();
  assay.claim("s1", "local");
  assay.settle("s1", 40_000, false);
  assert.equal(assay.retry("s1"), 2);
  assert.equal(assay.claim("s1", "local"), 100_000);
});
test("a second retry is refused", () => {
  const assay = fresh();
  assay.claim("s1", "local");
  assay.settle("s1", 40_000, false);
  assay.retry("s1");
  assay.claim("s1", "local");
  assay.settle("s1", 40_000, false);
  refuses(() => assay.retry("s1"), "RetriesUsed", { seat: "s1" });
});
test("only failed, settled seats can be retried", () => {
  const assay = fresh();
  assay.claim("s1", "local");
  assay.settle("s1", 40_000, true);
  assay.claim("s2", "local");
  refuses(() => assay.retry("s1"), "NotFailed", { seat: "s1" });
  refuses(() => assay.retry("s2"), "NotFailed", { seat: "s2" });
  refuses(() => assay.retry("s3"), "NotFailed", { seat: "s3" });
  refuses(() => assay.retry("zz"), "UnknownSeat", { seat: "zz", seats: ["s1", "s2", "s3"] });
});
