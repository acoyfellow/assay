import { mergeCart } from "./cart.js";

const SAMPLE = [
  { sku: "A", qty: 2 },
  { sku: "B", qty: 1 },
  { sku: "A", qty: 3 },
  { sku: "C", qty: 0 },
  { sku: "D", qty: 4 },
  { sku: "D", qty: -4 },
];

const renderPage = (watch) => {
  const out = mergeCart(SAMPLE.map((row) => ({ sku: row.sku, qty: row.qty })));
  const fixed =
    Array.isArray(out) &&
    out.length === 2 &&
    out[0]?.sku === "A" &&
    out[0]?.qty === 5 &&
    out[1]?.sku === "B" &&
    out[1]?.qty === 1;
  const accent = fixed ? "#16a34a" : "#dc2626";
  const bg = fixed ? "#052e16" : "#2a0a0a";
  const badge = fixed ? "LIVE & VERIFIED" : "BROKEN BUILD";
  const headline = fixed
    ? "Agent-fixed Worker promoted live via Spore Rail"
    : "Buggy seed Worker: duplicate SKUs not merged";
  const refresh = watch ? '<meta http-equiv="refresh" content="2">' : "";
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
${refresh}
<title>full-stack-cart · ${badge}</title>
<style>
  body{margin:0;background:#09090b;color:#f4f4f5;font:15px/1.5 ui-monospace,SFMono-Regular,Menlo,monospace;padding:32px}
  .card{max-width:680px;margin:0 auto;border:1px solid #27272a;border-radius:16px;padding:28px;background:#111113}
  .pill{display:inline-flex;align-items:center;gap:8px;padding:6px 14px;border-radius:999px;font-weight:700;font-size:13px;letter-spacing:.04em;background:${bg};color:${accent};border:1px solid ${accent}}
  .dot{width:9px;height:9px;border-radius:50%;background:${accent}}
  h1{margin:18px 0 8px;font-size:22px;font-weight:600}
  .sub{color:#a1a1aa;margin:0 0 22px}
  pre{background:#09090b;border:1px solid #27272a;border-radius:12px;padding:16px;overflow:auto;margin:10px 0 18px}
  .label{font-size:12px;text-transform:uppercase;letter-spacing:.08em;color:#71717a}
  .foot{display:flex;justify-content:space-between;color:#71717a;font-size:12px;margin-top:20px;border-top:1px solid #27272a;padding-top:14px}
</style>
</head>
<body>
  <main class="card">
    <span class="pill"><span class="dot"></span>${badge}</span>
    <h1>${headline}</h1>
    <p class="sub">Zero containers · Cloudflare Dynamic Worker Loader (env.LOADER) · globalOutbound: null</p>
    <div class="label">Input cart (6 rows)</div>
    <pre>${JSON.stringify(SAMPLE)}</pre>
    <div class="label">Live mergeCart() output (${Array.isArray(out) ? out.length : 0} rows · expected 2)</div>
    <pre style="border-color:${accent}">${JSON.stringify(out, null, 2)}</pre>
    <div class="foot"><span>service: full-stack-cart</span><span>expected: [{"sku":"A","qty":5},{"sku":"B","qty":1}]</span></div>
  </main>
</body>
</html>`;
};

export default {
  async fetch(request) {
    const url = new URL(request.url);
    if (url.pathname === "/health") {
      return Response.json({ ok: true, service: "full-stack-cart" });
    }
    if (url.pathname === "/merge" && request.method === "POST") {
      const body = await request.json();
      const items = mergeCart(Array.isArray(body) ? body : body.items || []);
      return Response.json({ ok: true, items });
    }
    if (url.pathname === "/" && request.headers.get("accept")?.includes("text/html")) {
      return new Response(renderPage(url.searchParams.get("watch") === "1"), {
        headers: { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" },
      });
    }
    return Response.json({
      ok: true,
      service: "full-stack-cart",
      routes: ["GET /health", "POST /merge"],
    });
  },
};
