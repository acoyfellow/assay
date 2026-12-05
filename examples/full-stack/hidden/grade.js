import { mergeCart } from "/workspace/cart.js";

const assert = (cond, msg) => {
  if (!cond) {
    console.log("FAIL: " + msg);
    std.exit(1);
  }
};

const input = [
  { sku: "A", qty: 2 },
  { sku: "B", qty: 1 },
  { sku: "A", qty: 3 },
  { sku: "C", qty: 0 },
  { sku: "D", qty: 4 },
  { sku: "D", qty: -4 },
];
const snapshot = JSON.stringify(input);
const out = mergeCart(input);

assert(JSON.stringify(input) === snapshot, "input array was mutated");
assert(Array.isArray(out), "output must be an array");
assert(out.length === 2, "expected 2 items after merge/prune, got " + JSON.stringify(out));
assert(out[0].sku === "A" && out[0].qty === 5, "expected first item A:5, got " + JSON.stringify(out[0]));
assert(out[1].sku === "B" && out[1].qty === 1, "expected second item B:1, got " + JSON.stringify(out[1]));
assert(mergeCart([]).length === 0, "empty cart should stay empty");

console.log("PASS: hidden Spore grader verified " + JSON.stringify(out));
