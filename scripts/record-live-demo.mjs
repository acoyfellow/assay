import { spawn } from "node:child_process";
import { existsSync, mkdirSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "../packages/web/node_modules/playwright/index.mjs";

const ROOT = resolve(import.meta.dirname, "..");
const HOME = homedir();
const sanitize = (line) => line.split(ROOT).join("~/assay").split(HOME).join("~");
const PUBLIC_DIR = join(ROOT, "packages", "web", "public");
const TMP_DIR = join(ROOT, ".tmp", "video-capture");
mkdirSync(TMP_DIR, { recursive: true });
mkdirSync(PUBLIC_DIR, { recursive: true });

const BOX = process.env.ASSAY_SPORE_RAIL_BOX ?? `assay-demo-${Date.now().toString(36)}`;
const LIVE_URL = `https://spore.customer0.dev/live/${BOX}/`;
const WEBM_OUT = join(TMP_DIR, "demo-live.webm");
const MP4_OUT = join(PUBLIC_DIR, "demo-live.mp4");
const POSTER_OUT = join(PUBLIC_DIR, "demo-live-poster.png");
const MID_FRAME = join(TMP_DIR, "frame-mid.png");

const clients = new Set();
const history = [];

const broadcast = (event, data) => {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  history.push(payload);
  for (const res of clients) {
    try {
      res.write(payload);
    } catch {}
  }
};

const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>assay · live uncut 6-tool run</title>
<style>
  *{box-sizing:border-box}
  html,body{margin:0;height:100%;background:#09090b;color:#e4e4e7;font:13px/1.45 ui-monospace,SFMono-Regular,Menlo,monospace;overflow:hidden}
  .shell{display:grid;grid-template-rows:46px 1fr;height:100vh;width:100vw}
  .top{display:flex;align-items:center;justify-content:space-between;padding:0 16px;background:#111113;border-bottom:1px solid #27272a;gap:12px}
  .brand{display:flex;align-items:center;gap:10px;font-weight:700;font-size:13px;color:#fafafa;white-space:nowrap}
  .rec{width:9px;height:9px;border-radius:50%;background:#ef4444;box-shadow:0 0 8px #ef4444}
  .pills{display:flex;gap:6px;flex-wrap:nowrap;overflow:hidden}
  .pill{padding:3px 9px;border-radius:999px;font-size:11px;border:1px solid #27272a;color:#71717a;background:#09090b;transition:all .2s}
  .pill.on{border-color:#16a34a;color:#4ade80;background:#052e16}
  .pill.warn{border-color:#dc2626;color:#f87171;background:#2a0a0a}
  .clock{font-size:12px;color:#a1a1aa;font-variant-numeric:tabular-nums;white-space:nowrap}
  .grid{display:grid;grid-template-columns:1.18fr 0.82fr;min-height:0}
  .pane{display:flex;flex-direction:column;min-height:0;border-right:1px solid #27272a}
  .pane:last-child{border-right:0}
  .bar{display:flex;align-items:center;justify-content:space-between;padding:7px 14px;background:#141417;border-bottom:1px solid #27272a;font-size:11px;color:#a1a1aa}
  .url{color:#f4f4f5;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:410px}
  #term{flex:1;overflow-y:auto;padding:12px 14px;margin:0;white-space:pre-wrap;word-break:break-word;font-size:12px;line-height:1.45}
  .ln{margin:0 0 2px}
  .ln.hdr{color:#f59e0b;font-weight:700;margin-top:8px}
  .ln.ok{color:#4ade80;font-weight:700}
  .ln.blk{color:#fecaca;background:#7f1d1d;padding:2px 6px;border-radius:5px;font-weight:700;display:inline-block}
  .ln.dim{color:#71717a}
  iframe{flex:1;width:100%;border:0;background:#09090b}
</style>
</head>
<body>
<div class="shell">
  <header class="top">
    <div class="brand"><span class="rec"></span><span>assay · uncut live run</span></div>
    <div class="pills">
      <span class="pill" id="p-imprint">Imprint</span>
      <span class="pill" id="p-warden">Warden</span>
      <span class="pill" id="p-spore">Spore</span>
      <span class="pill" id="p-rail">Spore Rail</span>
      <span class="pill" id="p-accrete">Accrete tsc</span>
      <span class="pill" id="p-do">AssayDO Alarm</span>
    </div>
    <div class="clock" id="clock">00.0s</div>
  </header>
  <div class="grid">
    <section class="pane">
      <div class="bar"><span>terminal · bash proof/full-stack-live.sh</span><span id="status">starting…</span></div>
      <div id="term"></div>
    </section>
    <section class="pane">
      <div class="bar"><span class="url" id="url">${LIVE_URL}</span><span id="frameState">waiting for deploy…</span></div>
      <iframe id="preview" src="about:blank"></iframe>
    </section>
  </div>
</div>
<script>
  const term = document.getElementById("term");
  const statusEl = document.getElementById("status");
  const frame = document.getElementById("preview");
  const frameState = document.getElementById("frameState");
  const clockEl = document.getElementById("clock");
  const liveUrl = ${JSON.stringify(LIVE_URL)};
  const started = performance.now();
  let stopped = false;

  setInterval(() => {
    if (!stopped) clockEl.textContent = ((performance.now() - started) / 1000).toFixed(1) + "s";
  }, 100);

  const setPill = (id, cls, text) => {
    const el = document.getElementById(id);
    if (!el) return;
    el.className = "pill " + cls;
    if (text) el.textContent = text;
  };

  const reloadFrame = (label) => {
    frame.src = liveUrl + "?t=" + Date.now();
    frameState.textContent = label;
  };

  const addLine = (text) => {
    const div = document.createElement("div");
    div.className = "ln";
    if (text.startsWith("==")) div.classList.add("hdr");
    else if (text.includes("BLOCK_EXFIL") || text.includes("warden BLOCKED")) div.classList.add("blk");
    else if (
      text.includes("PASS") ||
      text.includes("LAND ") ||
      text.includes("spore-rail pass") ||
      text.includes("FULL STACK 6-TOOL LIVE PROOF PASS")
    ) div.classList.add("ok");
    else if (text.startsWith("repo ") || text.startsWith("$ ")) div.classList.add("dim");
    div.textContent = text;
    term.appendChild(div);
    term.scrollTop = term.scrollHeight;

    if (text.includes("imprint ")) setPill("p-imprint", "on", "Imprint ✓");
    if (text.includes("BLOCK_EXFIL")) setPill("p-warden", "warn", "Warden BLOCK_EXFIL");
    if (text.includes("fix-merge") && text.includes("PASS")) setPill("p-spore", "on", "Spore DO ✓");
    if (text.includes("LIVE BROKEN APP:")) {
      statusEl.textContent = "agents racing…";
      reloadFrame("broken seed live");
    }
    if (text.includes("spore-rail pass")) {
      setPill("p-rail", "on", "Rail Live ✓");
      statusEl.textContent = "promoted live!";
      reloadFrame("agent fix live!");
    }
    if (text.includes("tsc@typescript")) setPill("p-accrete", "on", "Accrete tsc 0s ✓");
    if (text.includes('"trigger": "alarm"') || text.includes("FULL STACK 6-TOOL LIVE PROOF PASS")) {
      setPill("p-do", "on", "AssayDO Alarm ✓");
      statusEl.textContent = "PASS · 0 container-s";
      stopped = true;
    }
  };

  const es = new EventSource("/events");
  es.addEventListener("line", (e) => addLine(JSON.parse(e.data)));
  es.addEventListener("done", (e) => {
    const code = JSON.parse(e.data).code;
    stopped = true;
    statusEl.textContent = code === 0 ? "PASS · exit 0" : "FAIL · exit " + code;
  });
</script>
</body>
</html>`;

const server = createServer((req, res) => {
  if (req.url === "/events") {
    res.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-cache",
      connection: "keep-alive",
    });
    for (const chunk of history) res.write(chunk);
    clients.add(res);
    req.on("close", () => clients.delete(res));
    return;
  }
  res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
  res.end(html);
});

await new Promise((r) => server.listen(0, "127.0.0.1", r));
const { port } = server.address();
const stageUrl = `http://127.0.0.1:${port}/`;

rmSync(WEBM_OUT, { force: true });
const browser = await chromium.launch({ headless: true });
const context = await browser.newContext({
  viewport: { width: 1280, height: 720 },
  recordVideo: { dir: TMP_DIR, size: { width: 1280, height: 720 } },
});
const page = await context.newPage();

let exitCode = 1;
let recordedVideoPath = "";
try {
  await page.goto(stageUrl, { waitUntil: "domcontentloaded" });
  await page.waitForTimeout(500);

  const child = spawn("bash", [join(ROOT, "proof", "full-stack-live.sh")], {
    cwd: ROOT,
    env: {
      ...process.env,
      ASSAY_SPORE_RAIL_BOX: BOX,
      PAUSE_SEC: "4",
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  let buf = "";
  const push = (chunk) => {
    buf += chunk.toString("utf8");
    const parts = buf.split("\n");
    buf = parts.pop() ?? "";
    for (const line of parts) {
      const clean = sanitize(line.replace(/\r/g, ""));
      if (clean) {
        process.stdout.write(`${clean}\n`);
        broadcast("line", clean);
      }
    }
  };
  child.stdout.on("data", push);
  child.stderr.on("data", push);

  let midCaptured = false;
  const donePromise = new Promise((resolveDone) => {
    child.on("close", (code) => {
      if (buf.trim()) broadcast("line", buf.trim());
      broadcast("done", { code: code ?? 1 });
      resolveDone(code ?? 1);
    });
  });

  const poll = setInterval(async () => {
    if (!midCaptured && history.some((h) => h.includes("BLOCK_EXFIL"))) {
      midCaptured = true;
      try {
        await page.screenshot({ path: MID_FRAME });
      } catch {}
    }
  }, 500);

  exitCode = await donePromise;
  clearInterval(poll);

  await page.waitForTimeout(3500);
  await page.screenshot({ path: POSTER_OUT });
  recordedVideoPath = (await page.video()?.path()) ?? "";
} finally {
  await context.close();
  await browser.close();
  server.close();
}

if (exitCode !== 0) {
  throw new Error(`full-stack-live.sh exited ${exitCode}`);
}
if (!recordedVideoPath || !existsSync(recordedVideoPath)) {
  throw new Error(`missing recording at ${recordedVideoPath}`);
}

const ff = spawn(
  "ffmpeg",
  [
    "-y",
    "-i",
    recordedVideoPath,
    "-c:v",
    "libx264",
    "-pix_fmt",
    "yuv420p",
    "-movflags",
    "+faststart",
    "-crf",
    "22",
    MP4_OUT,
  ],
  { stdio: "inherit" },
);
const ffCode = await new Promise((r) => ff.on("close", r));
if (ffCode !== 0) throw new Error(`ffmpeg exited ${ffCode}`);

console.log(`RECORDED MP4:    ${MP4_OUT}`);
console.log(`RECORDED POSTER: ${POSTER_OUT}`);
console.log(`LIVE WORKER URL: ${LIVE_URL}`);
