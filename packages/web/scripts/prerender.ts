import { readFileSync, writeFileSync } from "node:fs";
import { Effect } from "effect";
import { renderToString } from "foldkit/experimental/server";
import { restMs } from "../src/timeline.ts";
import { view } from "../src/view.ts";
import { site } from "./head.ts";

const model = { surface: "pi" as const, copied: "", clock: restMs, playing: false };

const rendered = await Effect.runPromise(
  renderToString(
    {
      init: () => ({ model, commands: [] }) as never,
      view: (state: typeof model, h: Parameters<typeof view>[1]) => ({
        title: site.title,
        body: view(state, h),
      }),
    },
    { isHydratable: false },
  ),
);

const file = process.argv[2] ?? "dist/index.html";
const html = readFileSync(file, "utf8");
const start = html.indexOf('<div id="root">');
const end = html.indexOf("</div>\n    <script", start);
if (start < 0 || end < 0) throw new Error(`no #root in ${file}`);
writeFileSync(file, `${html.slice(0, start)}<div id="root">${rendered.html}${html.slice(end)}`);
console.log(`prerender: ${file} root ${rendered.html.length} bytes`);
