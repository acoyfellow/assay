import { readFileSync, writeFileSync } from "node:fs";
import { Effect } from "effect";
import { renderToString } from "foldkit/experimental/server";
import { view } from "../src/view.ts";
import { site } from "./head.ts";

const model = { surface: "pi" as const, copied: "", clock: 0, playing: true };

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
const marker = '<div id="root"></div>';
if (!html.includes(marker)) throw new Error(`no empty #root in ${file}`);
writeFileSync(file, html.replace(marker, `<div id="root">${rendered.html}</div>`));
console.log(`prerender: ${file} root ${rendered.html.length} bytes`);
