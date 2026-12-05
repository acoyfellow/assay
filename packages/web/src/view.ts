import type { Html, HtmlBuilder } from "foldkit/html";
import { astronaut, cloudflareLogo, dragon } from "./dragons.ts";
import { heroStage, phaseList } from "./hero.ts";
import { Message } from "./message.ts";
import type { Model } from "./model.ts";
import numbers from "./numbers.json";
import { cellsOf, type Drawing } from "./pixels.ts";

type H = HtmlBuilder<Message>;

const repo = "https://github.com/acoyfellow/assay";

const sectionLinks = [
  ["/docs/", "Docs"],
  ["/benchmarks/", "Benchmarks"],
  ["/labs/", "Labs"],
] as const;

const pixel = (h: H, drawing: Drawing, size: number, label = ""): Html =>
  h.svg(
    [
      h.ViewBox("0 0 12 12"),
      h.Width(String(size)),
      h.Height(String(size)),
      h.ShapeRendering("crispEdges"),
      h.Class("block shrink-0"),
      ...(label ? [h.Role("img"), h.AriaLabel(label)] : [h.AriaHidden(true)]),
    ],
    cellsOf(drawing).map(({ x, y, signal }) =>
      h.rect(
        [
          h.X(String(x)),
          h.Y(String(y)),
          h.Width("1"),
          h.Height("1"),
          h.Fill(signal ? "var(--color-signal)" : "var(--color-ink)"),
        ],
        [],
      ),
    ),
  );

const nav = (h: H): Html =>
  h.header(
    [h.Class("sticky top-0 z-10 bg-g2/85 backdrop-blur")],
    [
      h.div(
        [h.Class("mx-auto flex max-w-6xl items-center justify-between gap-4 px-5 py-4")],
        [
          h.a(
            [h.Href("/"), h.Class("flex items-center gap-2.5 text-lg tracking-tight text-k1 no-underline")],
            [pixel(h, "tube", 24), "assay"],
          ),
          h.nav(
            [h.Class("flex gap-1 rounded-full bg-g1 p-1 text-sm")],
            [...sectionLinks, [repo, "GitHub"] as const].map(([href, label]) =>
              h.a(
                [
                  h.Href(href),
                  h.Class("rounded-full px-2.5 py-1.5 text-k1 no-underline hover:bg-g0 sm:px-3.5"),
                ],
                [label],
              ),
            ),
          ),
        ],
      ),
    ],
  );

const playOverlay = (h: H, playing: boolean): Html =>
  h.span(
    [
      h.AriaHidden(true),
      h.Class(
        `pointer-events-none absolute inset-0 flex items-center justify-center transition-opacity duration-200 ${playing ? "opacity-0" : "opacity-100"}`,
      ),
    ],
    [
      h.span(
        [h.Class("button-light flex size-16 items-center justify-center rounded-full")],
        [
          h.svg(
            [h.ViewBox("0 0 12 12"), h.Width("24"), h.Height("24"), h.ShapeRendering("crispEdges")],
            [h.path([h.D("M4 2 L11 6 L4 10 Z"), h.Fill("var(--color-k1)")], [])],
          ),
        ],
      ),
    ],
  );

const hero = (h: H, model: Model): Html =>
  h.section(
    [h.Class("mx-auto max-w-6xl px-3 pt-6 pb-10 sm:px-5 sm:pt-10")],
    [
      h.div(
        [h.Class("rounded-[32px] bg-g0 p-3 shadow-shell sm:rounded-shell sm:p-4")],
        [
          h.div(
            [h.Class("grid gap-4 lg:grid-cols-[minmax(0,0.85fr)_minmax(0,1.15fr)] lg:gap-6")],
            [
              h.div(
                [h.Class("flex flex-col gap-6 px-5 pt-8 pb-4 sm:px-10 sm:pt-14 sm:pb-12")],
                [
                  h.h1(
                    [
                      h.Class(
                        "display m-0 text-[40px] leading-[1.05] font-normal text-balance sm:text-[52px]",
                      ),
                    ],
                    [h.span([h.Class("text-g5")], ["Coding agents, "]), "checked by tests they never see."],
                  ),
                  h.p(
                    [h.Class("m-0 max-w-[40ch] text-[16px] text-g6 text-pretty")],
                    [
                      "Run many coding agents on your repo. Each one is graded by a hidden test it cannot read or change. Only work that passes lands on your branch.",
                    ],
                  ),
                  h.ul(
                    [h.Class("m-0 flex list-none flex-wrap gap-2 p-0"), h.DataAttribute("facts", "hero")],
                    heroFacts.map((fact) =>
                      h.li([h.Class("rounded-full bg-g1 px-3.5 py-1.5 text-[13px] text-k1")], [fact]),
                    ),
                  ),
                  phaseList(h, model.clock),
                  h.div([h.Class("grow")], []),
                  h.div(
                    [h.Class("flex flex-wrap items-center gap-3")],
                    [
                      h.a(
                        [
                          h.Href("/docs/quick-start/"),
                          h.Class(
                            "button-dark rounded-full px-5 py-3 text-[15px] font-medium text-on-dark no-underline",
                          ),
                        ],
                        ["Quick start"],
                      ),
                      h.a(
                        [
                          h.Href("/benchmarks/"),
                          h.Class("text-[15px] text-k1 underline underline-offset-[5px]"),
                        ],
                        ["See the benchmarks"],
                      ),
                    ],
                  ),
                ],
              ),
              h.figure(
                [h.Class("m-0 min-w-0"), h.DataAttribute("figure", "fleet-run")],
                [
                  h.button(
                    [
                      h.Type("button"),
                      h.OnClick(Message.ToggledPlay()),
                      h.DataAttribute("control", "play"),
                      h.DataAttribute("playing", String(model.playing)),
                      h.AriaLabel(model.playing ? "Pause the replay" : "Play the replay"),
                      h.Class(
                        "dark-card relative block w-full cursor-pointer appearance-none overflow-hidden rounded-[24px] border-0 p-6 text-left sm:p-9 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-k1",
                      ),
                    ],
                    [
                      h.div(
                        [h.Class("mb-5 flex items-center justify-between gap-3")],
                        [
                          h.span([h.Class("display text-[22px] text-on-dark")], ["A real run"]),
                          h.span(
                            [
                              h.Class(
                                "inline-flex items-center gap-2 rounded-full bg-ok-deep px-3 py-1.5 font-mono text-[12px] text-ok",
                              ),
                            ],
                            [
                              h.span([h.Class("size-2 rotate-45 rounded-[2px] bg-ok")], []),
                              `${numbers.fleet.passed}/${numbers.fleet.agents} passed · ${numbers.fleet.usd}`,
                            ],
                          ),
                        ],
                      ),
                      h.div(
                        [
                          h.Class(
                            `transition-[filter,opacity] duration-300 ${model.playing ? "" : "opacity-35 grayscale"}`,
                          ),
                        ],
                        [heroStage(h, model.clock, false), heroStage(h, model.clock, true)],
                      ),
                      playOverlay(h, model.playing),
                    ],
                  ),
                ],
              ),
            ],
          ),
        ],
      ),
    ],
  );

const heroFacts = [
  "Tests hidden from agents",
  "Agents hold no keys",
  "Runs on your machine or a container",
] as const;

const rule = (h: H, drawing: Drawing, title: string, body: string): Html =>
  h.li(
    [h.Class("flex flex-col gap-4 rounded-[24px] bg-g0 p-7 sm:p-8")],
    [
      h.div([h.Class("self-start rounded-[14px] bg-g1 p-3")], [pixel(h, drawing, 32, title)]),
      h.h3([h.Class("m-0 mt-2 text-[18px] font-medium")], [title]),
      h.p([h.Class("m-0 text-[15px] text-g6")], [body]),
    ],
  );

const footer = (h: H): Html =>
  h.footer(
    [h.Class("mx-auto max-w-6xl px-5 pt-44 pb-12")],
    [
      h.div(
        [
          h.Class(
            "relative flex flex-wrap items-center justify-between gap-x-6 gap-y-3 rounded-[28px] bg-g1 px-6 py-4 text-[13px] text-g6",
          ),
        ],
        [
          astronaut(h),
          h.div(
            [h.Class("flex max-w-[480px] items-center gap-3.5")],
            [
              cloudflareLogo(h),
              h.p(
                [h.Class("m-0 leading-[1.45]")],
                [
                  h.strong(
                    [h.Class("font-medium text-k1")],
                    ["OSS experiment, not officially endorsed by Cloudflare."],
                  ),
                  " Here be dragons.",
                  dragon(h),
                ],
              ),
            ],
          ),
          h.div(
            [h.Class("flex items-center gap-5")],
            [
              h.span([h.Class("flex items-center gap-2 text-k1")], [pixel(h, "tube", 14), "assay · MIT"]),
              ...sectionLinks.map(([href, label]) =>
                h.a([h.Href(href), h.Class("text-g6 no-underline hover:text-k1")], [label]),
              ),
              h.a([h.Href("/llms.txt"), h.Class("text-g6 no-underline hover:text-k1")], ["llms.txt"]),
              h.a([h.Href(repo), h.Class("text-g6 no-underline hover:text-k1")], ["GitHub"]),
            ],
          ),
        ],
      ),
    ],
  );

const steps = [
  [
    "plan",
    "One command, zero config",
    'Run assay "fix X" in any git repo (or /assay inside Pi). Each attempt runs in an isolated worktree behind Sundog Warden and holds no API keys.',
  ],
  [
    "grader",
    "Verify at zero container-s",
    "Imprint maps the commit, Spore grades hidden tests inside airgapped Linux DOs, and Accrete runs tsc in a Worker isolate.",
  ],
  [
    "receipt",
    "Land & promote live",
    "Passing work lands on assay/<slug> without touching your working tree, promotes via Spore Rail, and closes with an AssayDO alarm receipt.",
  ],
] as const;

const threeSteps = (h: H): Html =>
  h.section(
    [h.Class("mx-auto max-w-6xl px-5 py-14 sm:py-16"), h.DataAttribute("band", "steps")],
    [
      h.div(
        [h.Class("rounded-[28px] bg-g0 p-5 shadow-shell sm:p-8")],
        [
          h.div(
            [h.Class("mb-5 flex flex-wrap items-end justify-between gap-4")],
            [
              h.div(
                [h.Class("flex flex-col gap-2")],
                [
                  h.h2(
                    [h.Class("display m-0 text-[28px] leading-[1.1] font-normal sm:text-[36px]")],
                    [h.span([h.Class("text-g5")], ["Uncut live run. "]), "All six pieces, zero containers."],
                  ),
                  h.p(
                    [h.Class("m-0 max-w-[68ch] text-[15px] text-g6")],
                    [
                      "45-second real capture ($0.04): Imprint map, Sundog Warden catching a live BLOCK_EXFIL, Spore airgapped DO grading, Spore Rail flipping the live Worker from broken to fixed, Accrete tsc (0 container-s), and an AssayDO alarm sealing the receipt.",
                    ],
                  ),
                ],
              ),
              h.a(
                [h.Href("/demo-live.mp4"), h.Class("text-[14px] text-k1 underline underline-offset-[5px]")],
                ["Download MP4"],
              ),
            ],
          ),
          h.div(
            [h.Class("overflow-hidden rounded-[20px] border border-g2 bg-[#09090b]")],
            [
              h.video(
                [
                  h.Controls(true),
                  h.Playsinline(true),
                  h.Preload("metadata"),
                  h.Poster("/demo-live-poster.png"),
                  h.Src("/demo-live.mp4"),
                  h.Class("block aspect-video w-full bg-[#09090b]"),
                ],
                [],
              ),
            ],
          ),
        ],
      ),
      h.ol(
        [h.Class("m-0 mt-8 grid list-none gap-4 p-0 md:grid-cols-3")],
        steps.map(([drawing, title, body]) => rule(h, drawing, title, body)),
      ),
    ],
  );

const doors = [
  {
    href: "/docs/quick-start/",
    kicker: "Docs",
    title: "Run your first fleet",
    body: "Clone, pick a model provider, run six agents on a sample repo, and land the passing work.",
  },
  {
    href: "/benchmarks/",
    kicker: "Benchmarks",
    title: "Receipts, not claims",
    body: "Every number comes from a real run, with the receipts in the repo and a list of what it does not show.",
  },
  {
    href: "/labs/",
    kicker: "Labs",
    title: "Guard, learn, grade on the edge",
    body: "A microsecond tool-call guard, lessons from verified fixes, and grading inside airgapped Durable Objects.",
  },
] as const;

const door = (h: H, entry: (typeof doors)[number]): Html =>
  h.li(
    [h.Class("flex")],
    [
      h.a(
        [
          h.Href(entry.href),
          h.DataAttribute("door", entry.kicker.toLowerCase()),
          h.Class(
            "group flex w-full flex-col gap-3 rounded-[24px] bg-g0 p-7 text-k1 no-underline transition-shadow hover:shadow-shell sm:p-8",
          ),
        ],
        [
          h.span([h.Class("text-[13px] text-g5")], [entry.kicker]),
          h.span([h.Class("display text-[24px] leading-[1.15]")], [entry.title]),
          h.span([h.Class("text-[15px] text-g6")], [entry.body]),
          h.span([h.Class("mt-auto pt-3 text-[15px] text-k1 group-hover:underline")], ["Open →"]),
        ],
      ),
    ],
  );

const doorBand = (h: H): Html =>
  h.section(
    [h.Class("mx-auto max-w-6xl px-5 pb-8"), h.DataAttribute("band", "doors")],
    [
      h.ul(
        [h.Class("m-0 grid list-none gap-4 p-0 md:grid-cols-3")],
        doors.map((entry) => door(h, entry)),
      ),
    ],
  );

export const view = (model: Model, h: H): Html =>
  h.div([], [nav(h), h.main([], [hero(h, model), threeSteps(h), doorBand(h)]), footer(h)]);
