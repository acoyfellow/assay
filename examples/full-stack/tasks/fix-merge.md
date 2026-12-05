Fix `mergeCart(items)` in `cart.js`.

Requirements:
- Combine entries that have the same `sku` by summing their `qty` values.
- Preserve the order in which each `sku` first appeared.
- Drop any SKU whose final combined `qty` is `<= 0`.
- Do not mutate the input array or input objects.
- Keep it clean plain ES module JavaScript (compatible with both Node, QuickJS, and Cloudflare Workers) with no external dependencies and no comments.
