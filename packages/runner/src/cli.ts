import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { controlDir, type SeatView } from "./control.ts";
import { land } from "./land.ts";
import { runQuickAssay } from "./quick.ts";
import { runFleet } from "./run.ts";
import { findVerdict, verdictExitCode } from "./verdict.ts";

const usage = `usage:
  assay "<prompt>" [--cwd path] [--n 2] [--budget 0.50] [--model ...] [--test "<cmd>"] [--scope a,b] [--branch name]
                                       run guarded parallel attempts in a git repo and land a clean branch
  assay run <plan.json> [--out runs]   start a plan file
  assay status [--run <id>]            every agent: stage, turns, spend, last tool
  assay watch <seat>                   stream one agent's events
  assay steer <seat> "<message>"       send a message to one agent mid-task
  assay steer --all "<message>"        send a message to every working agent
  assay stop <seat>                    stop one agent; the others keep going
  assay land <run-dir>                 put one passing diff per task on branch assay/<run> and run the tests
  assay verdict <sha> [--runs runs] [--json]   print the stored verdict for a commit (exit 0 pass, 1 fail, 2 none)`;

const SUBCOMMANDS = new Set(["run", "land", "verdict", "status", "ps", "watch", "steer", "stop", "kill"]);

const argv = process.argv.slice(2);
const [command, ...args] = argv;

const flag = (name: string) => {
  const index = args.indexOf(name);
  return index >= 0 ? args[index + 1] : undefined;
};

const controlUrl = () => {
  const fleet = flag("--run") ?? flag("--fleet");
  const file = join(controlDir(), fleet ? `${fleet}.json` : "current.json");
  if (!existsSync(file)) throw new Error("no assay is running; start one with assay run");
  return (JSON.parse(readFileSync(file, "utf8")) as { url: string }).url;
};

const call = async (path: string, init?: RequestInit) => {
  const response = await fetch(`${controlUrl()}${path}`, init).catch(() => {
    throw new Error("the assay is not running any more");
  });
  const body = await response.json();
  if (!response.ok) {
    console.error(JSON.stringify(body));
    process.exit(1);
  }
  return body;
};

const post = (path: string, message?: string) =>
  call(path, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(message ? { message } : {}),
  });

const table = (seats: ReadonlyArray<SeatView>) => {
  console.log(
    ["seat".padEnd(22), "stage".padEnd(9), "turns", "spend".padStart(8), "steers", "last tool"].join("  "),
  );
  for (const seat of seats) {
    console.log(
      [
        seat.seat.padEnd(22),
        seat.stage.padEnd(9),
        String(seat.turns).padStart(5),
        `$${seat.usd.toFixed(4)}`.padStart(8),
        String(seat.steers).padStart(6),
        seat.lastTool,
      ].join("  "),
    );
  }
};

const parseQuickArgs = (tokens: ReadonlyArray<string>) => {
  const promptParts: string[] = [];
  let cwd: string | undefined;
  let attempts: number | undefined;
  let budgetUsd: number | undefined;
  let model: string | undefined;
  let test: string | undefined;
  let scope: string[] | undefined;
  let branch: string | undefined;
  let noLand = false;
  for (let i = 0; i < tokens.length; i++) {
    const token = tokens[i] ?? "";
    if (token === "--cwd" || token === "-C") cwd = tokens[++i];
    else if (token === "--n" || token === "--attempts") attempts = Number(tokens[++i]);
    else if (token === "--budget") budgetUsd = Number(tokens[++i]);
    else if (token === "--model") model = tokens[++i];
    else if (token === "--test") test = tokens[++i];
    else if (token === "--scope") {
      scope = (tokens[++i] ?? "")
        .split(",")
        .map((s) => s.trim())
        .filter(Boolean);
    } else if (token === "--branch") branch = tokens[++i];
    else if (token === "--no-land") noLand = true;
    else if (!token.startsWith("--")) promptParts.push(token);
  }
  return {
    prompt: promptParts.join(" ").trim(),
    ...(cwd !== undefined ? { cwd } : {}),
    ...(attempts !== undefined ? { attempts } : {}),
    ...(budgetUsd !== undefined ? { budgetUsd } : {}),
    ...(model !== undefined ? { model } : {}),
    ...(test !== undefined ? { test } : {}),
    ...(scope !== undefined ? { scope } : {}),
    ...(branch !== undefined ? { branch } : {}),
    noLand,
  };
};

const main = async () => {
  if (command && !command.startsWith("-") && !SUBCOMMANDS.has(command)) {
    const parsed = parseQuickArgs(argv);
    const result = await runQuickAssay(parsed.prompt, parsed);
    console.log("");
    if (result.branch && result.commit) {
      console.log(`branch  ${result.branch} (${result.commit.slice(0, 10)}) in ${result.repoName}`);
      if (result.diffStat) console.log(result.diffStat);
      console.log(`inspect git -C ${result.repoRoot} diff HEAD..${result.branch}`);
    } else {
      console.log(
        `no branch landed in ${result.repoName} (${result.passed}/${result.attempts} attempts passed)`,
      );
      const bestNote = result.notes.find((n) => n.passed && n.text) ?? result.notes.find((n) => n.text);
      if (bestNote) {
        const excerpt = bestNote.text.split("\n").slice(0, 24).join("\n").slice(0, 1400);
        console.log(`\n--- ${bestNote.seat} report ---\n${excerpt}`);
      }
    }
    if (result.previewUrl) console.log(`preview ${result.previewUrl}`);
    if (result.accrete) {
      console.log(
        `accrete ${result.accrete.tool} (${result.accrete.containerSeconds} container-s, ${result.accrete.ok ? "ok" : "fail"})`,
      );
    }
    console.log(
      `summary ${result.passed}/${result.attempts} passed · $${result.usd.toFixed(4)} · warden blocked ${result.wardenBlocked}`,
    );
    process.exit(result.ok ? 0 : 1);
  }
  if (command === "run" && args[0]) {
    const summary = await runFleet(args[0], flag("--out") ?? "runs", {
      imprintOnly: args.includes("--imprint-only"),
    });
    if (args.includes("--imprint-only")) {
      console.log(
        `imprint-only ok: ${summary.runDir}/imprint-base.json (${summary.imprint?.trackedFiles ?? 0} files, fromBinaryCache=${Boolean(summary.imprint?.fromBinaryCache)})`,
      );
    }
    process.exit(0);
  }
  if (command === "land" && args[0]) {
    const receipt = await land(args[0]);
    process.exit(receipt.test.passed ? 0 : 1);
  }
  if (command === "verdict" && args[0]) {
    const runsRoot = flag("--runs") ?? "runs";
    const asJson = args.includes("--json");
    const verdict = findVerdict(args[0], runsRoot);
    if (asJson) {
      console.log(JSON.stringify(verdict, null, 2));
    } else if (!verdict) {
      console.error(`${args[0]} has no verdict under ${runsRoot}`);
    } else if (verdict.kind === "land") {
      console.log(
        `${verdict.passed ? "PASS" : "FAIL"}  land ${verdict.sha.slice(0, 10)} (${verdict.branch}): ${verdict.landed}/${verdict.total} tasks`,
      );
    } else {
      console.log(
        `${verdict.passed ? "PASS" : "FAIL"}  seat ${verdict.sha.slice(0, 10)} (${verdict.fleet}/${verdict.seat}, task ${verdict.task})`,
      );
    }
    process.exit(verdictExitCode(verdict));
  }
  if (command === "status" || command === "ps") {
    const body = (await call("/seats")) as { fleet: string; seats: SeatView[] };
    console.log(`assay ${body.fleet}`);
    return table(body.seats);
  }
  if (command === "steer" && args[0] === "--all" && args[1])
    return console.log(JSON.stringify(await post("/steer", args[1])));
  if (command === "steer" && args[0] && args[1]) {
    return console.log(JSON.stringify(await post(`/seats/${encodeURIComponent(args[0])}/steer`, args[1])));
  }
  if ((command === "stop" || command === "kill") && args[0])
    return console.log(JSON.stringify(await post(`/seats/${encodeURIComponent(args[0])}/kill`)));
  if (command === "watch" && args[0]) {
    const response = await fetch(`${controlUrl()}/seats/${encodeURIComponent(args[0])}/events`);
    if (!response.ok || !response.body) {
      console.error(await response.text());
      process.exit(1);
    }
    const decoder = new TextDecoder();
    for await (const chunk of response.body) process.stdout.write(decoder.decode(chunk));
    return;
  }
  console.error(usage);
  process.exit(2);
};

main().catch((error: Error) => {
  console.error(error.message);
  process.exit(1);
});
