import assert from "node:assert/strict";
import { Assay, AssayError } from "../src/assay.ts";

export const plan = (seat: string) => ({ seat, worstCaseMicroUsd: 100_000 });
export const fresh = (budget = 250_000, seats = ["s1", "s2", "s3"]) => {
  const assay = new Assay();
  assay.start(budget, seats.map(plan));
  return assay;
};
export const refuses = (run: () => unknown, code: string, detail?: Record<string, unknown>) => {
  try {
    run();
  } catch (error) {
    assert.ok(error instanceof AssayError, `expected AssayError ${code}, got ${String(error)}`);
    assert.equal(error.code, code);
    if (detail) assert.deepEqual(error.detail, detail);
    return;
  }
  assert.fail(`expected ${code}`);
};
