const { parseCatalog, searchCatalog } = workspace.load("src/catalog.ts");

const catalog = parseCatalog(
  [
    "T2,Iced tea,3",
    "T1,Green tea,4",
    "C1,Café au lait,5",
    "C2,Cafe crème,6",
    "P1,Teapot (blue),30",
    "P0,Tea pot,25",
  ].join("\n"),
);
const skus = (q) => searchCatalog(catalog, q).map((p) => p.sku);

assert.deepEqual(skus("cafe"), ["C1", "C2"]);
assert.deepEqual(skus("CRÈME"), ["C2"]);
assert.deepEqual(skus("tea"), ["P0", "P1", "T2", "T1"]);
assert.deepEqual(skus("tea green"), ["T1"]);
assert.deepEqual(skus("pot tea"), ["P1", "P0"]);
assert.deepEqual(skus(""), []);
assert.deepEqual(skus("   "), []);
