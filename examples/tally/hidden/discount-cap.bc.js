const { money } = workspace.load("src/core/money.ts");
const { stackDiscounts } = workspace.load("src/discount.ts");

assert.deepEqual(
  stackDiscounts(money(10000), [
    { kind: "percent", percent: 10 },
    { kind: "percent", percent: 10 },
  ]),
  money(1900),
);
assert.deepEqual(
  stackDiscounts(money(10000), [
    { kind: "fixed", amount: money(500) },
    { kind: "percent", percent: 10 },
  ]),
  money(1500),
);
assert.deepEqual(stackDiscounts(money(999), [{ kind: "percent", percent: 15 }]), money(150));

assert.deepEqual(
  stackDiscounts(money(10000), [
    { kind: "percent", percent: 40 },
    { kind: "percent", percent: 40 },
  ]),
  money(5000),
);
assert.deepEqual(stackDiscounts(money(999), [{ kind: "fixed", amount: money(900) }]), money(499));
assert.deepEqual(stackDiscounts(money(1), [{ kind: "fixed", amount: money(5) }]), money(0));
assert.deepEqual(stackDiscounts(money(1234, "EUR"), []), money(0, "EUR"));
