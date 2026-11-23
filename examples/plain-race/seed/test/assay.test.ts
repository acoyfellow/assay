import assert from "node:assert/strict";
import { test } from "node:test";
import { Assay, AssayError } from "../src/assay.ts";

const plan = (seat: string) => ({ seat, worstCaseMicroUsd: 100_000 });
const code = (run: () => unknown) => {
  try {
    run();
  } catch (error) {
    return error instanceof AssayError ? error.code : "other";
  }
  return "none";
};

test("start once", () => {
  const assay = new Assay();
  assay.start(250_000, [plan("s1"), plan("s2")]);
  assert.equal(assay.score.status, "running");
  assert.equal(code(() => assay.start(1, [plan("s1")])), "AlreadyStarted");
});

test("claim within budget", () => {
  const assay = new Assay();
  assay.start(250_000, [plan("s1"), plan("s2"), plan("s3")]);
  assert.equal(assay.claim("s1", "local"), 100_000);
  assert.equal(code(() => assay.claim("s1", "x")), "AlreadyClaimed");
  assay.claim("s2", "local");
  assert.equal(code(() => assay.claim("s3", "local")), "OverBudget");
});

test("settle and finish", () => {
  const assay = new Assay();
  assay.start(250_000, [plan("s1")]);
  assay.claim("s1", "local");
  assay.settle("s1", 40_000, true);
  assert.equal(assay.score.status, "finished");
  assert.equal(assay.score.passed, 1);
});
