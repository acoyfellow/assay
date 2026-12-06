import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright";

const base = process.env.WEB_URL ?? "http://localhost:4174";
const shots = new URL("../../../.tmp/shots/", import.meta.url).pathname;
const routes = [
  "/",
  "/docs/",
  "/docs/quick-start/",
  "/docs/model/",
  "/docs/cli-and-mcp/",
  "/benchmarks/",
  "/benchmarks/imprint/",
  "/benchmarks/speed-and-cost/",
  "/labs/",
  "/labs/cloud-terraloop/",
  "/labs/warden/",
  "/labs/lessons/",
  "/labs/spore/",
  "/labs/assay-do/",
];
const widths = [375, 1280];
const internal = [/cfdata/i, /opencode/i, /assay(-do)?\.coey\.dev/i, /jcoeyman/i];
const problems: Array<string> = [];

mkdirSync(shots, { recursive: true });

for (const route of [...routes, "/llms.txt", "/docs/bench/"]) {
  const response = await fetch(`${base}${route}`);
  const body = await response.text();
  console.log(`route ${route} ${response.status}`);
  if (response.status !== 200) problems.push(`${route} returned ${response.status}`);
  for (const pattern of internal) if (pattern.test(body)) problems.push(`${route} contains ${pattern}`);
}

const browser = await chromium.launch();
try {
  for (const width of widths) {
    const page = await browser.newPage({ viewport: { width, height: 900 } });
    for (const route of routes) {
      await page.goto(`${base}${route}`, { waitUntil: "networkidle" });
      if (route === "/") await page.waitForSelector('[data-band="doors"]');
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      const name = `${width}${route === "/" ? "-home" : route.replaceAll("/", "-").replace(/-$/, "")}.png`;
      await page.screenshot({ path: join(shots, name), fullPage: true });
      console.log(`shot ${width} ${route} overflow=${overflow}px`);
      if (overflow > 0) problems.push(`${route} at ${width}px scrolls sideways by ${overflow}px`);
    }
    if (width === 375) {
      await page.goto(base, { waitUntil: "networkidle" });
      const doors = await page.$$eval("[data-door]", (links) =>
        links.map((link) => link.getAttribute("href")),
      );
      const ok = doors.join(",") === "/docs/quick-start/,/benchmarks/,/labs/";
      console.log(`home doors ${doors.join(",")} ok=${ok}`);
      if (!ok) problems.push("the home page does not link to docs, benchmarks and labs");
      const bands = await page.$$eval("main > section", (sections) => sections.length);
      console.log(`home bands ${bands}`);
      if (bands > 3) problems.push(`the home page has ${bands} bands, keep it to 3`);
      await page.goto(`${base}/docs/bench/`, { waitUntil: "networkidle" });
      const movedBench = new URL(page.url()).pathname === "/benchmarks/";
      console.log(`old /docs/bench/ redirects=${movedBench}`);
      if (!movedBench) problems.push("/docs/bench/ does not redirect to /benchmarks/");

      await page.goto(`${base}/benchmarks/cli-vs-mcp/`, { waitUntil: "networkidle" });
      const movedCliVsMcp = new URL(page.url()).pathname === "/benchmarks/";
      console.log(`old /benchmarks/cli-vs-mcp/ redirects=${movedCliVsMcp}`);
      if (!movedCliVsMcp) problems.push("/benchmarks/cli-vs-mcp/ does not redirect to /benchmarks/");
    }
    await page.close();
  }
} finally {
  await browser.close();
}

console.log(`problems ${problems.length}`);
for (const problem of problems) console.log(`PROBLEM ${problem}`);
process.exit(problems.length === 0 ? 0 : 1);
