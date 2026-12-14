import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { type Agent, startAgent } from "./agent.ts";
import { type BoardServer, startBoard } from "./board.ts";
import {
  type CompiledBytecodeGrader,
  compileBytecodeGrader,
  readWorktreeFilesForGrader,
} from "./bytecode-grader.ts";
import { type SeatView, startControl } from "./control.ts";
import { addWorktree, commitSeat, diffStat, git, repoPath, seedRepo } from "./git.ts";
import { type BaseImprint, type ImprintPlanConfig, prepareBaseImprint } from "./imprint.ts";
import {
  createAssayLessonStore,
  type DistilledLessonReceipt,
  firstDivergencePrompt,
  matchLessonsForTask,
  promoteVerifiedTaskLesson,
} from "./lessons.ts";
import { RaceCoordinator, type RaceSnapshot } from "./race.ts";
import { inScope } from "./scope-guard.ts";
import { linkWorkspaceDeps } from "./shared.ts";
import { gradeDirectoryInSpore, type SporeGradeReceipt } from "./spore.ts";
import { summarizeWardenLog, type WardenReceipt } from "./warden.ts";

const dropOutOfScope = async (worktree: string, base: string, writable: ReadonlyArray<string>) => {
  await git(worktree, ["add", "-A", "--", ".", ":(exclude)node_modules", ":(exclude)**/node_modules/**"]);
  const touched = (await git(worktree, ["diff", "--cached", "--name-only", base])).out
    .split("\n")
    .filter(Boolean);
  const outside = touched.filter((path) => !inScope(path, writable));
  for (const path of outside) {
    const existed = (await git(worktree, ["cat-file", "-e", `${base}:${path}`])).code === 0;
    if (existed) await git(worktree, ["checkout", base, "--", path]);
    else await git(worktree, ["rm", "-q", "--cached", "-f", "--", path]);
  }
  return outside;
};

import { decodePlan, type ExpandedSeat, expandSeats, type Plan, roundsOf } from "./Plan.ts";
import { type Relay, startRelay, upstreamFromEnv } from "./relay.ts";
import { isolation, sandboxed } from "./sandbox.ts";

export type Receipt = {
  seat: string;
  task: string;
  round: number;
  outcome: "stopped" | "died" | "killed" | "skipped";
  killedBy: string;
  passed: boolean;
  gradeOutput: string;
  turns: number;
  toolCalls: number;
  steers: number;
  usd: number;
  ms: number;
  branch: string;
  sha: string;
  changedLines: number;
  droppedOutOfScope?: ReadonlyArray<string>;
  warden?: WardenReceipt;
  spore?: SporeGradeReceipt;
  lessonsMatched?: ReadonlyArray<string>;
  modelUsed?: string;
  lastText: string;
};

export type FleetSummary = {
  assayId: string;
  planHash: string;
  base: string;
  runDir: string;
  score: unknown;
  receipts: Receipt[];
  imprint?: BaseImprint["summary"];
  race?: RaceSnapshot;
  lessonsPromoted?: ReadonlyArray<DistilledLessonReceipt>;
};

const here = dirname(new URL(import.meta.url).pathname);
const root = resolve(here, "../../..");
const cliEntry = join(root, "packages/server/src/cli.ts");
const serveEntry = join(root, "packages/server/src/serve.ts");
const scopeGuard = join(here, "scope-guard.ts");
const wardenGuard = join(here, "warden-guard.ts");
const boardTool = join(here, "board-tool.ts");
const BOARD_NOTE = (others: ReadonlyArray<string>) => `

Shared board:

- These agents work on this repo at the same time, each in its own copy: ${others.join(", ")}. Their work and yours are merged afterwards.
- board_post sends a message every one of them can read; board_read shows posts you have not seen. New posts also appear after your tool calls.
- Use it when it helps the merged result. You decide what to say and whether to say anything.
`;

const microUsd = (usd: number) => Math.round(usd * 1_000_000);

const startLedger = async (port: number) => {
  const server = Bun.spawn(["bun", serveEntry], {
    env: { ...process.env, ASSAY_PORT: String(port) },
    stdout: "ignore",
    stderr: "ignore",
  });
  for (let tries = 0; tries < 80; tries++) {
    const up = await fetch(`http://localhost:${port}/health`).then(
      (response) => response.ok,
      () => false,
    );
    if (up) return server;
    await Bun.sleep(100);
  }
  server.kill();
  throw new Error(`ledger on port ${port} did not start`);
};

type LedgerReply = { ok: true; body: unknown } | { ok: false; error: string };

const ledgerCall = async (api: string, args: ReadonlyArray<string>): Promise<LedgerReply> => {
  const child = Bun.spawn(["bun", cliEntry, ...args], {
    env: { ...process.env, ASSAY_URL: api },
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  return code === 0
    ? { ok: true, body: JSON.parse(out) }
    : { ok: false, error: `${out}${err}`.slice(0, 400) };
};

const ledgerMust = async (api: string, args: ReadonlyArray<string>) => {
  const reply = await ledgerCall(api, args);
  if (!reply.ok) throw new Error(`assay ${args[0]}: ${reply.error}`);
  return reply.body;
};

const shell = async (command: string, cwd: string, env: Record<string, string>, minutes: number) => {
  const child = Bun.spawn(["sh", "-c", command], {
    cwd,
    env: { ...process.env, ...env },
    stdout: "pipe",
    stderr: "pipe",
  });
  const killer = setTimeout(() => child.kill(), minutes * 60_000);
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  clearTimeout(killer);
  return { out, err, code };
};

const secretShaped = /(key|token|secret|password|credential|auth|cookie|session)/i;

export const agentEnv = (extra: Record<string, string>): Record<string, string> => {
  const keep = Object.entries(process.env).filter(
    (entry): entry is [string, string] =>
      typeof entry[1] === "string" &&
      !secretShaped.test(entry[0]) &&
      !entry[0].startsWith("ASSAY_UPSTREAM") &&
      entry[0] !== process.env.ASSAY_UPSTREAM_TOKEN_ENV,
  );
  return { ...Object.fromEntries(keep), ...extra };
};

type ModelAccess = { provider: string; extensions: ReadonlyArray<string>; relay: Relay | null };

const relayProvider = "assay-relay";

const isGoogleModel = (id: string) => /^gemini-/i.test(id);

const writeRelayModels = (
  agentDir: string,
  relay: Relay,
  seatKey: string,
  models: ReadonlyArray<string>,
  price: { input: number; output: number },
) => {
  const google = models.every(isGoogleModel);
  writeFileSync(
    join(agentDir, "models.json"),
    JSON.stringify({
      providers: {
        [relayProvider]: {
          baseUrl: relay.url,
          api: google ? "google-generative-ai" : "anthropic-messages",
          apiKey: seatKey,
          models: models.map((id) => ({
            id,
            api: isGoogleModel(id) ? "google-generative-ai" : "anthropic-messages",
            reasoning: isGoogleModel(id),
            contextWindow: isGoogleModel(id) ? 1048576 : 200000,
            maxTokens: 32000,
            cost: {
              input: price.input,
              output: price.output,
              cacheRead: price.input / 10,
              cacheWrite: price.input * 1.25,
            },
          })),
        },
      },
    }),
  );
};

const modelForSeat = (plan: Plan, seat: ExpandedSeat): string => {
  if (seat.model) return seat.model;
  if (plan.cascade) return seat.round === 1 ? plan.cascade.fast : plan.cascade.strong;
  return plan.model;
};

const piCommand = (plan: Plan, seat: ExpandedSeat, access: ModelAccess, wardenEnabled: boolean) => {
  const { provider } = access;
  const extensions = [
    ...access.extensions,
    ...(plan.board ? [boardTool] : []),
    ...(wardenEnabled ? [wardenGuard] : []),
  ];
  return [
    process.env.ASSAY_PI_BIN ?? "pi",
    "--mode",
    "rpc",
    "--no-skills",
    "--no-session",
    "--approve",
    ...extensions.flatMap((extension) => ["-e", extension]),
    "-e",
    scopeGuard,
    "--provider",
    provider,
    "--model",
    modelForSeat(plan, seat),
    "--tools",
    plan.board ? "read,write,edit,bash,board_post,board_read" : "read,write,edit,bash",
  ];
};

type Live = { view: SeatView; agent?: Agent };

const pool = async <T>(jobs: ReadonlyArray<() => Promise<T>>, width: number): Promise<T[]> => {
  const results: T[] = new Array(jobs.length);
  let next = 0;
  const worker = async () => {
    while (next < jobs.length) {
      const index = next++;
      const job = jobs[index];
      if (job) results[index] = await job();
    }
  };
  await Promise.all(Array.from({ length: Math.min(width, jobs.length) }, worker));
  return results;
};

const verdictOf = (receipt: Receipt) => {
  if (receipt.outcome === "skipped") return "SKIP";
  return receipt.passed ? "PASS" : "FAIL";
};

const line = (receipt: Receipt) =>
  [
    receipt.seat.padEnd(24),
    verdictOf(receipt),
    `${String(receipt.turns).padStart(3)} turns`,
    `$${receipt.usd.toFixed(4)}`,
    `${Math.round(receipt.ms / 1000)}s`,
    receipt.steers ? `steered ${receipt.steers}` : "",
    receipt.warden && receipt.warden.blocked > 0
      ? `warden BLOCKED ${receipt.warden.blocked} (${Object.keys(receipt.warden.verdicts)
          .filter((v) => v !== "ALLOW")
          .join(",")})`
      : "",
    receipt.killedBy ? `killed by ${receipt.killedBy}` : "",
    receipt.outcome === "skipped" ? receipt.gradeOutput : "",
  ]
    .filter(Boolean)
    .join("  ");

export const isImprintEnabled = (imprint: Plan["imprint"]): boolean =>
  imprint === true ||
  (typeof imprint === "object" &&
    imprint !== null &&
    (imprint as { readonly enabled?: boolean }).enabled !== false) ||
  process.env.ASSAY_IMPRINT === "1";

export const runFleet = async (
  planPath: string,
  outRoot: string,
  options: { readonly imprintOnly?: boolean } = {},
): Promise<FleetSummary> => {
  const planFile = resolve(planPath);
  const planDir = dirname(planFile);
  const planText = readFileSync(planFile, "utf8");
  const decoded = decodePlan(JSON.parse(planText));
  const plan: Plan = process.env.ASSAY_MODEL ? { ...decoded, model: process.env.ASSAY_MODEL } : decoded;
  const seats = expandSeats(plan);
  const planHash = new Bun.CryptoHasher("sha256").update(planText).digest("hex").slice(0, 12);
  const assayId = `${plan.name}-${new Date().toISOString().replace(/[-:.]/g, "").slice(0, 17)}`;
  const runDir = resolve(outRoot, assayId);
  mkdirSync(runDir, { recursive: true });
  const hidden = (plan.hidden ?? []).map((path) => resolve(planDir, path));
  const depsRoot = plan.deps === undefined ? null : resolve(planDir, plan.deps);
  const linkDeps = (into: string) => {
    if (depsRoot === null) return;
    linkWorkspaceDeps(depsRoot, into);
  };
  if (!upstreamFromEnv() && process.env.ASSAY_DIRECT_PROVIDER !== "1") {
    throw new Error(
      "no model relay: set ASSAY_UPSTREAM_URL and ASSAY_UPSTREAM_TOKEN_COMMAND so assay holds the key and agents never do. To let agents use their own provider login instead, set ASSAY_DIRECT_PROVIDER=1.",
    );
  }
  if (hidden.length > 0 && isolation() === "none") {
    const fix =
      process.platform === "linux" ? "install bubblewrap (apt install bubblewrap)" : "run on macOS or Linux";
    if (process.env.ASSAY_ALLOW_READABLE_TESTS !== "1") {
      throw new Error(
        `hidden tests cannot be hidden on this machine: no sandbox-exec or bwrap found. To fix, ${fix}. To run anyway with tests the agents can read, set ASSAY_ALLOW_READABLE_TESTS=1.`,
      );
    }
    console.log("WARNING: agents can read the hidden tests on this machine (ASSAY_ALLOW_READABLE_TESTS=1)");
  }
  const repo = repoPath(runDir);
  const sourceRepoDir = resolve(planDir, plan.repo);
  const base = await seedRepo(sourceRepoDir, repo);
  const imprintEnabled = isImprintEnabled(plan.imprint);
  const imprintConfig: ImprintPlanConfig =
    typeof plan.imprint === "object" && plan.imprint !== null ? plan.imprint : {};
  let baseImprint: BaseImprint | null = null;
  if (imprintEnabled) {
    baseImprint = await prepareBaseImprint(repo, base, sourceRepoDir, hidden);
    const imprintBasePath = join(runDir, "imprint-base.json");
    const imprintTmpPath = `${imprintBasePath}.${process.pid}.tmp`;
    writeFileSync(imprintTmpPath, JSON.stringify(baseImprint.summary, null, 2));
    renameSync(imprintTmpPath, imprintBasePath);
    if (!existsSync(imprintBasePath) || statSync(imprintBasePath).size === 0) {
      throw new Error(`imprint build failed closed: ${imprintBasePath} was not written`);
    }
  }
  if (options.imprintOnly) {
    if (imprintEnabled && !existsSync(join(runDir, "imprint-base.json"))) {
      throw new Error(`imprint-only check failed closed: missing imprint-base.json in ${runDir}`);
    }
    return {
      assayId,
      planHash,
      base,
      runDir,
      score: {
        planHash,
        seats: 0,
        graded: 0,
        passed: 0,
        skipped: 0,
        spentMicroUsd: 0,
        budgetMicroUsd: Math.round(plan.budgetUsd * 1_000_000),
        status: "finished",
      },
      receipts: [],
      ...(baseImprint ? { imprint: baseImprint.summary } : {}),
    };
  }
  const wardenEnabled = Boolean(plan.warden) || process.env.ASSAY_WARDEN === "1";
  const wardenMaxSteps =
    typeof plan.warden === "object" && plan.warden !== null ? (plan.warden.maxSteps ?? 64) : 64;
  const wardenMode =
    typeof plan.warden === "object" && plan.warden !== null ? (plan.warden.mode ?? "enforce") : "enforce";
  const lessonsEnabled = Boolean(plan.lessons) || process.env.ASSAY_LESSONS === "1";
  const lessonsPath =
    typeof plan.lessons === "string"
      ? resolve(planDir, plan.lessons)
      : lessonsEnabled
        ? join(planDir, ".assay-lessons.jsonl")
        : null;
  const lessonStore = lessonsEnabled ? createAssayLessonStore(lessonsPath) : null;
  const sporeUrl = plan.spore?.url ?? process.env.ASSAY_SPORE_URL;
  const sporeGradeEnabled = Boolean(sporeUrl && (plan.spore?.gradeInSpore ?? true));
  const priorFailures = new Map<string, string>();
  const lessonsPromoted: DistilledLessonReceipt[] = [];

  const live = new Map<string, Live>(
    seats.map((seat) => [
      seat.runId,
      {
        view: {
          seat: seat.runId,
          task: seat.id,
          stage: "queued",
          turns: 0,
          usd: 0,
          steers: 0,
          lastTool: "",
          passed: null,
        },
      },
    ]),
  );
  const setStage = (seat: string, stage: string, passed: boolean | null = null) => {
    const entry = live.get(seat);
    if (entry) entry.view = { ...entry.view, stage, passed };
  };

  const control = startControl({
    fleet: assayId,
    seats: () =>
      [...live.values()].map(({ view, agent }) => {
        if (!agent) return view;
        const usage = agent.usage();
        return {
          ...view,
          stage: view.stage === "working" ? agent.state() : view.stage,
          turns: usage.turns,
          usd: Math.round(usage.usd * 10000) / 10000,
          steers: agent.steers(),
          lastTool: usage.lastTool,
        };
      }),
    agent: (seat) => live.get(seat)?.agent,
    stop: (seat, by) => {
      const agent = live.get(seat)?.agent;
      if (!agent || agent.state() !== "working") return false;
      agent.kill(by);
      return true;
    },
  });

  const port = 9300 + Math.floor(Math.random() * 400);
  const api = `http://localhost:${port}/api`;
  const ledger = await startLedger(port);
  const upstream = upstreamFromEnv();
  const relayPrice = {
    input: Number(process.env.ASSAY_USD_PER_M_INPUT ?? 1),
    output: Number(process.env.ASSAY_USD_PER_M_OUTPUT ?? 5),
  };
  const cardModels = [
    ...new Set([
      ...seats.map((seat) => modelForSeat(plan, seat)),
      ...(plan.cascade ? [plan.cascade.fast, plan.cascade.strong] : []),
    ]),
  ];
  const boardServer: BoardServer | null = plan.board ? startBoard(join(runDir, "board.jsonl")) : null;
  if (boardServer && plan.boardSeed) {
    for (const seed of plan.boardSeed) boardServer.board.post(seed.from, seed.text, seed.kind ?? "note");
  }
  const boardPromptTemplate =
    plan.board && plan.boardPrompt ? readFileSync(resolve(planDir, plan.boardPrompt), "utf8") : null;
  const relay = upstream
    ? startRelay(
        upstream,
        {
          models: cardModels,
          maxTokens: Number(process.env.ASSAY_MAX_TOKENS ?? 16000),
          budgetUsd: plan.budgetUsd,
          usdPerMillion: relayPrice,
        },
        join(runDir, "relay.jsonl"),
      )
    : null;
  const access: ModelAccess = relay
    ? { provider: relayProvider, extensions: [], relay }
    : {
        provider: plan.provider ?? process.env.ASSAY_PI_PROVIDER ?? "anthropic",
        extensions: (process.env.ASSAY_PI_EXTENSIONS ?? "").split(",").filter(Boolean),
        relay: null,
      };
  const raceEnabled = Boolean(plan.raceToGreen) || process.env.ASSAY_RACE_TO_GREEN === "1";
  const raceCoordinator = raceEnabled
    ? new RaceCoordinator({
        abortRelaySeat: (seatId, reason) => {
          relay?.abortSeat(seatId, reason);
        },
        killSeatProcess: (seatId, reason) => {
          live.get(seatId)?.agent?.kill(reason);
        },
      })
    : null;
  const bytecodeGraders = new Map<string, CompiledBytecodeGrader>();
  if (raceEnabled) {
    for (const s of plan.seats) {
      const explicit = s.bytecodeGrade ? resolve(planDir, s.bytecodeGrade) : null;
      const autoPath = resolve(planDir, "hidden", `${s.id}.bc.js`);
      const target = explicit && existsSync(explicit) ? explicit : existsSync(autoPath) ? autoPath : null;
      if (target) {
        bytecodeGraders.set(
          s.id,
          compileBytecodeGrader(readFileSync(target, "utf8"), {
            id: s.id,
            loader: target.endsWith(".ts") ? "ts" : "js",
          }),
        );
      }
    }
  }

  let claims: Promise<unknown> = Promise.resolve();
  const claimInOrder = (seat: ExpandedSeat) => {
    const claimed = claims.then(() =>
      ledgerCall(api, ["claim-seat", "--target", assayId, "--seat", seat.runId, "--runner", "local"]),
    );
    claims = claimed;
    return claimed;
  };

  const blank = (seat: ExpandedSeat): Receipt => ({
    seat: seat.runId,
    task: seat.id,
    round: seat.round,
    outcome: "skipped",
    killedBy: "",
    passed: false,
    gradeOutput: "",
    turns: 0,
    toolCalls: 0,
    steers: 0,
    usd: 0,
    ms: 0,
    branch: "",
    sha: base,
    changedLines: 0,
    lastText: "",
  });

  const skipSeat = async (seat: ExpandedSeat, reason: string): Promise<Receipt> => {
    await ledgerCall(api, ["skip-seat", "--target", assayId, "--seat", seat.runId, "--reason", reason]);
    setStage(seat.runId, "skipped");
    const seatDir = join(runDir, seat.runId);
    mkdirSync(seatDir, { recursive: true });
    const receipt = { ...blank(seat), gradeOutput: reason };
    writeFileSync(join(seatDir, "receipt.json"), JSON.stringify(receipt, null, 2));
    if (!reason.startsWith("not needed")) console.log(line(receipt));
    return receipt;
  };

  const runSeat = async (seat: ExpandedSeat): Promise<Receipt> => {
    const started = Date.now();
    const seatDir = join(runDir, seat.runId);
    const worktree = join(seatDir, "repo");
    const branch = `seat/${seat.runId}`;
    const empty = blank(seat);
    mkdirSync(seatDir, { recursive: true });

    const claim = await claimInOrder(seat);
    if (!claim.ok) {
      const reason = claim.error.includes("OverBudget")
        ? "not started: over budget"
        : claim.error.slice(0, 120);
      await ledgerCall(api, ["skip-seat", "--target", assayId, "--seat", seat.runId, "--reason", reason]);
      setStage(seat.runId, "skipped");
      const receipt = { ...empty, gradeOutput: reason, ms: Date.now() - started };
      writeFileSync(join(seatDir, "receipt.json"), JSON.stringify(receipt, null, 2));
      console.log(line(receipt));
      return receipt;
    }

    await addWorktree(repo, worktree, base, branch);
    linkDeps(worktree);
    mkdirSync(join(seatDir, "agent"), { recursive: true });
    writeFileSync(join(seatDir, "agent", "settings.json"), JSON.stringify({ packages: [], extensions: [] }));
    if (relay)
      writeRelayModels(join(seatDir, "agent"), relay, relay.seatKey(seat.runId), cardModels, relayPrice);
    const peers = seats.map((other) => other.runId).filter((id) => id !== seat.runId);
    const boardSection = !plan.board
      ? ""
      : boardPromptTemplate !== null
        ? `\n\n${boardPromptTemplate
            .replaceAll("{seat}", seat.runId)
            .replaceAll("{peers}", peers.join(", "))
            .replaceAll("{peerCount}", String(peers.length))}`
        : BOARD_NOTE(peers);
    const imprintSection = baseImprint ? await baseImprint.promptForSeat(seat.writable, imprintConfig) : "";
    const baseTaskPrompt = readFileSync(resolve(planDir, seat.task), "utf8");
    const matchedLessons = lessonStore
      ? matchLessonsForTask(lessonStore, seat.id, baseTaskPrompt, seat.writable)
      : null;
    const priorFailureOutput = seat.round > 1 ? priorFailures.get(seat.id) : undefined;
    const divergenceSection =
      lessonsEnabled && priorFailureOutput
        ? (firstDivergencePrompt(priorFailureOutput, hidden)?.promptBlock ?? "")
        : "";
    const prompt = `${baseTaskPrompt}${boardSection}${imprintSection}${matchedLessons?.promptBlock ?? ""}${divergenceSection}`;
    const wardenLogPath = join(seatDir, "warden.jsonl");
    const seatModel = modelForSeat(plan, seat);
    const agent = startAgent({
      command: sandboxed(piCommand(plan, seat, access, wardenEnabled), hidden),
      cwd: worktree,
      env: agentEnv({
        PI_CODING_AGENT_DIR: join(seatDir, "agent"),
        ASSAY_WORKSPACE: worktree,
        ASSAY_WRITABLE: seat.writable.join(","),
        ...(wardenEnabled
          ? {
              ASSAY_WARDEN_LOG: wardenLogPath,
              ASSAY_WARDEN_MAX_STEPS: String(wardenMaxSteps),
              ASSAY_WARDEN_MODE: wardenMode,
            }
          : {}),
        ...(boardServer
          ? { ASSAY_BOARD_URL: boardServer.url, ASSAY_BOARD_KEY: boardServer.keyFor(seat.runId) }
          : {}),
      }),
      prompt,
      eventsFile: join(seatDir, "events.jsonl"),
      capUsd: plan.worstCaseUsdPerSeat,
      minutes: plan.minutesPerSeat ?? 10,
    });
    const entry = live.get(seat.runId);
    if (entry) entry.agent = agent;
    setStage(seat.runId, "working");

    let shadowChain: Promise<void> = Promise.resolve();
    let shadowQueued = false;
    let seatDone = false;

    const runShellShadowCheck = async () => {
      if (!raceCoordinator || seatDone) return;
      if (raceCoordinator.winnerFor(seat.id) || raceCoordinator.isAborted(seat.runId)) return;
      const diffRes = await git(worktree, ["diff", "--binary", "HEAD"]);
      const untrackedRes = await git(worktree, ["ls-files", "--others", "--exclude-standard"]);
      const untrackedFiles = untrackedRes.code === 0 ? untrackedRes.out.split("\n").filter(Boolean) : [];
      if (!diffRes.out && untrackedFiles.length === 0) return;

      const shadowDir = join(seatDir, "shadow");
      const t0 = performance.now();
      if (!existsSync(shadowDir)) {
        await addWorktree(repo, shadowDir, base, `shadow/${seat.runId}`);
        linkDeps(shadowDir);
      } else {
        await git(shadowDir, ["reset", "--hard", base]);
        await git(shadowDir, ["clean", "-fdx", "-e", "node_modules", "-e", "**/node_modules"]);
      }
      if (diffRes.out) {
        const patchFile = join(seatDir, "shadow.patch");
        writeFileSync(patchFile, `${diffRes.out}\n`);
        const applied = await git(shadowDir, ["apply", "--whitespace=nowarn", patchFile]);
        if (applied.code !== 0) return;
      }
      for (const rel of untrackedFiles) {
        const src = join(worktree, rel);
        const dst = join(shadowDir, rel);
        if (!existsSync(src)) continue;
        mkdirSync(resolve(dst, ".."), { recursive: true });
        writeFileSync(dst, readFileSync(src));
      }
      if (seatDone || raceCoordinator.winnerFor(seat.id) || raceCoordinator.isAborted(seat.runId)) return;
      const gradedShadow = await shell(seat.grade, shadowDir, { ASSAY_PLAN_DIR: planDir }, 1);
      const ms = performance.now() - t0;
      raceCoordinator.recordExternalShadowGrade(seat.runId, gradedShadow.code === 0, ms);
    };

    if (raceCoordinator) {
      raceCoordinator.registerSeat(seat.id, seat.runId);
      const compiledGrader = bytecodeGraders.get(seat.id);
      if (compiledGrader) {
        agent.onEvent((rawEvent) => {
          const ev = rawEvent as { type?: string; toolName?: string };
          if (
            ev.type === "tool_execution_end" &&
            (ev.toolName === "write" ||
              ev.toolName === "edit" ||
              ev.toolName === "hashline" ||
              ev.toolName === "bash")
          ) {
            const files = readWorktreeFilesForGrader(worktree, seat.writable);
            raceCoordinator.shadowGradeSeat(seat.runId, compiledGrader, files);
          }
        });
      } else {
        agent.onEvent((rawEvent) => {
          const ev = rawEvent as { type?: string; toolName?: string };
          if (
            ev.type === "tool_execution_end" &&
            (ev.toolName === "write" || ev.toolName === "edit" || ev.toolName === "hashline")
          ) {
            if (shadowQueued || seatDone) return;
            shadowQueued = true;
            shadowChain = shadowChain
              .then(async () => {
                shadowQueued = false;
                await runShellShadowCheck();
              })
              .catch(() => {
                shadowQueued = false;
              });
          }
        });
      }
    }

    const end = await agent.done;
    seatDone = true;
    await shadowChain;
    const usage = agent.usage();
    const dropped = await dropOutOfScope(worktree, base, seat.writable);
    const { sha } = await commitSeat(worktree, seat.runId);
    const changedLines = await diffStat(worktree, base);
    setStage(seat.runId, end.state);

    const raceSelfWinEnd = end.state === "killed" && end.killedBy === "race-won-self";
    const ledgerOutcome = raceSelfWinEnd ? "stopped" : end.state;
    await ledgerMust(api, [
      "record-receipt",
      "--target",
      `${assayId}/${seat.runId}`,
      "--assay-id",
      assayId,
      "--seat",
      seat.runId,
      "--plan-hash",
      planHash,
      "--outcome",
      ledgerOutcome,
      "--turns",
      String(usage.turns),
      "--steers",
      String(agent.steers()),
      "--spent-micro-usd",
      String(microUsd(usage.usd)),
    ]);

    const gradeDir = join(seatDir, "grade");
    await addWorktree(repo, gradeDir, sha, `grade/${seat.runId}`);
    linkDeps(gradeDir);
    let sporeReceipt: SporeGradeReceipt | undefined;
    let graded: { out: string; err: string; code: number };
    if (end.state === "died") {
      graded = { out: "", err: "agent died", code: 1 };
    } else if (end.state === "killed" && end.killedBy === "race-won") {
      graded = { out: "", err: "aborted: sibling won race", code: 1 };
    } else if (sporeGradeEnabled && sporeUrl) {
      sporeReceipt = await gradeDirectoryInSpore({
        url: sporeUrl,
        box: `assay-${assayId}-${seat.runId}`.replace(/[^a-zA-Z0-9_-]/g, "-").slice(0, 60),
        dirPath: gradeDir,
        cmd: seat.grade,
        hiddenDirs: hidden,
        diffLines: changedLines,
        expectedFiles: seat.writable,
        ...(plan.spore?.shadow !== undefined ? { shadow: plan.spore.shadow } : {}),
        ...(plan.spore?.timeoutMs !== undefined ? { timeoutMs: plan.spore.timeoutMs } : {}),
      });
      graded = {
        out: sporeReceipt.stdout,
        err: sporeReceipt.stderr,
        code: sporeReceipt.passed ? 0 : Math.max(1, sporeReceipt.exitCode),
      };
    } else {
      graded = await shell(seat.grade, gradeDir, { ASSAY_PLAN_DIR: planDir }, 5);
    }
    const raceSelfWin = end.state === "killed" && end.killedBy === "race-won-self";
    const passed = (end.state === "stopped" || raceSelfWin) && graded.code === 0;
    if (passed && raceCoordinator && !raceCoordinator.winnerFor(seat.id)) {
      for (const [siblingId, siblingLive] of live.entries()) {
        if (siblingId === seat.runId) continue;
        const siblingDef = seats.find((s) => s.runId === siblingId);
        if (siblingDef?.id !== seat.id) continue;
        relay?.abortSeat(siblingId, "race-won");
        siblingLive.agent?.kill("race-won");
      }
    }
    const gradeOutput = `${graded.out}${graded.err}`.trim().slice(-400);
    if (!passed && gradeOutput) priorFailures.set(seat.id, gradeOutput);
    const wardenSummary = wardenEnabled ? (summarizeWardenLog(wardenLogPath) ?? undefined) : undefined;
    if (end.state !== "died") {
      const reason =
        end.state === "killed"
          ? `killed by ${end.killedBy}`
          : gradeOutput.split("\n").slice(-3).join(" ").slice(0, 200) || (passed ? "pass" : "fail");
      await ledgerMust(api, [
        "record-grade",
        "--target",
        `${assayId}/${seat.runId}`,
        "--passed",
        String(passed),
        "--reason",
        reason,
      ]);
    }
    setStage(seat.runId, passed ? "passed" : "failed", passed);

    const receipt: Receipt = {
      ...empty,
      outcome: end.state,
      killedBy: end.killedBy,
      passed,
      gradeOutput,
      turns: usage.turns,
      toolCalls: usage.toolCalls,
      steers: agent.steers(),
      usd: Math.round(usage.usd * 10000) / 10000,
      ms: Date.now() - started,
      branch,
      sha,
      changedLines,
      droppedOutOfScope: dropped,
      modelUsed: seatModel,
      ...(wardenSummary ? { warden: wardenSummary } : {}),
      ...(sporeReceipt ? { spore: sporeReceipt } : {}),
      ...(matchedLessons && matchedLessons.matched.length > 0
        ? { lessonsMatched: matchedLessons.matched.map((item) => item.id) }
        : {}),
      lastText: usage.lastText,
    };
    writeFileSync(join(seatDir, "receipt.json"), JSON.stringify(receipt, null, 2));
    console.log(line(receipt));
    return receipt;
  };

  try {
    await ledgerMust(api, [
      "start-assay",
      "--target",
      assayId,
      "--plan-hash",
      planHash,
      "--budget-micro-usd",
      String(microUsd(plan.budgetUsd)),
      "--seats",
      JSON.stringify(
        seats.map((seat) => ({
          seat: seat.runId,
          shape: seat.model ?? plan.model,
          goal: seat.id,
          worstCaseMicroUsd: microUsd(plan.worstCaseUsdPerSeat),
        })),
      ),
    ]);
    const imprintBanner = baseImprint
      ? `, imprint ${baseImprint.summary.mappedFiles}/${baseImprint.summary.trackedFiles} files (${(baseImprint.summary.mapBytes / 1024).toFixed(1)}KB map)`
      : "";
    console.log(
      `assay ${assayId}: ${seats.length} agents, hidden tests blocked by ${isolation()}, model calls via ${relay ? "relay (agents hold no key)" : "agent provider"}, ${plan.parallel ?? 4} at a time, model ${plan.model}${imprintBanner}, control ${control.url}`,
    );
    const receipts: Receipt[] = [];
    const passedTasks = new Set<string>();
    for (let round = 1; round <= roundsOf(plan); round++) {
      const inRound = seats.filter((seat) => seat.round === round);
      const needed = inRound.filter((seat) => !passedTasks.has(seat.id));
      for (const seat of inRound.filter((each) => passedTasks.has(each.id))) {
        receipts.push(await skipSeat(seat, "not needed: task already passed"));
      }
      if (needed.length === 0) continue;
      if (round > 1)
        console.log(`round ${round}: retrying ${[...new Set(needed.map((seat) => seat.id))].join(", ")}`);
      const results = await pool(
        needed.map((seat) => () => runSeat(seat)),
        plan.parallel ?? 4,
      );
      receipts.push(...results);
      for (const receipt of results) if (receipt.passed) passedTasks.add(receipt.task);
      if (lessonStore) {
        for (const receipt of results) {
          const priorFailure = priorFailures.get(receipt.task);
          if (receipt.passed && priorFailure) {
            const seatDef = plan.seats.find((s) => s.id === receipt.task);
            const promoted = await promoteVerifiedTaskLesson(lessonStore, {
              task: receipt.task,
              writable: seatDef?.writable ?? [],
              failureOutput: priorFailure,
              hiddenPaths: hidden,
              passedSummary: receipt.lastText,
              model: receipt.modelUsed ?? plan.model,
              verifiedPass: true,
            });
            lessonsPromoted.push(promoted);
            priorFailures.delete(receipt.task);
          }
        }
      }
      const broke = results.every((receipt) => receipt.gradeOutput === "not started: over budget");
      if (broke && round < roundsOf(plan)) {
        console.log(`stopped after round ${round}: budget spent`);
        for (const seat of seats.filter((each) => each.round > round)) {
          receipts.push(await skipSeat(seat, "not needed: budget spent"));
        }
        break;
      }
    }
    await Bun.sleep(300);
    const score = await ledgerMust(api, ["assay-score", "get", "--key", assayId]);
    const summary: FleetSummary = {
      assayId,
      planHash,
      base,
      runDir,
      score,
      receipts,
      ...(baseImprint ? { imprint: baseImprint.summary } : {}),
      ...(raceCoordinator ? { race: raceCoordinator.snapshot() } : {}),
      ...(lessonsPromoted.length > 0 ? { lessonsPromoted } : {}),
    };
    writeFileSync(
      join(runDir, "assay.json"),
      JSON.stringify(
        { ...summary, planDir, test: plan.test ?? "", ...(depsRoot ? { depsRoot } : {}) },
        null,
        2,
      ),
    );
    const ran = receipts.filter((receipt) => !receipt.gradeOutput.startsWith("not needed"));
    const passed = ran.filter((receipt) => receipt.passed).length;
    const spent = receipts.reduce((total, receipt) => total + receipt.usd, 0);
    const tasks = new Set(receipts.map((receipt) => receipt.task));
    const tasksPassed = new Set(receipts.filter((receipt) => receipt.passed).map((receipt) => receipt.task));
    console.log(
      `done: ${tasksPassed.size}/${tasks.size} tasks passed, ${passed}/${ran.length} agents passed, $${spent.toFixed(4)} spent, run in ${runDir}`,
    );
    return summary;
  } finally {
    control.stop();
    relay?.stop();
    boardServer?.stop();
    ledger.kill();
  }
};
