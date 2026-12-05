import assert from "node:assert/strict";
import test from "node:test";
import { mergeCart } from "../cart.js";

test("exports mergeCart function", () => {
  assert.equal(typeof mergeCart, "function");
});
