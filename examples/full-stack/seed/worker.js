import { mergeCart } from "./cart.js";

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
    return Response.json({
      ok: true,
      service: "full-stack-cart",
      routes: ["GET /health", "POST /merge"],
    });
  },
};
