import * as Schema from "effect/Schema";

export const Seat = Schema.Struct({
  id: Schema.String,
  task: Schema.String.annotate({ description: "Path to the task prompt, relative to the plan file." }),
  writable: Schema.Array(Schema.String).annotate({
    description: "Paths the agent may write, relative to the repo. A trailing / allows a whole folder.",
  }),
  grade: Schema.String.annotate({
    description:
      "Shell command run in the agent's copy after it stops. Exit 0 means pass. The agent never sees it.",
  }),
  bytecodeGrade: Schema.optional(Schema.String).annotate({
    description:
      "Optional path (relative to plan) to a JS/TS hidden grader compiled to bytecode for sub-millisecond shadow grading.",
  }),
  model: Schema.optional(Schema.String),
});
export type Seat = typeof Seat.Type;

export const Plan = Schema.Struct({
  name: Schema.String,
  repo: Schema.String.annotate({
    description: "Folder copied into each agent's workspace, relative to the plan file.",
  }),
  model: Schema.String,
  provider: Schema.optional(Schema.String),
  parallel: Schema.optional(Schema.Number),
  minutesPerSeat: Schema.optional(Schema.Number),
  worstCaseUsdPerSeat: Schema.Number,
  budgetUsd: Schema.Number,
  repeat: Schema.optional(Schema.Number).annotate({ description: "Run every seat this many times." }),
  rounds: Schema.optional(Schema.Number).annotate({
    description:
      "Rounds to try. After a round, tasks with no passing agent run again, while the budget allows. Default 1.",
  }),
  hidden: Schema.optional(Schema.Array(Schema.String)).annotate({
    description: "Folders, relative to the plan, that agents can never read. Put graders and answers here.",
  }),
  board: Schema.optional(Schema.Boolean).annotate({
    description:
      "Give every agent a shared message board (board_post and board_read). The runner names each sender; messages are logged to board.jsonl in the run folder.",
  }),
  boardPrompt: Schema.optional(Schema.String).annotate({
    description:
      "Path, relative to the plan, to board instructions appended to every seat prompt when board is true.",
  }),
  boardSeed: Schema.optional(
    Schema.Array(
      Schema.Struct({
        from: Schema.String,
        kind: Schema.optional(Schema.String),
        text: Schema.String,
      }),
    ),
  ).annotate({
    description: "Posts placed on the board before any seat starts.",
  }),
  deps: Schema.optional(Schema.String).annotate({
    description:
      "Folder, relative to the plan, holding an installed node_modules. It is linked read-only into every agent's workspace and every grade, so agents can run the repo's own tests offline.",
  }),
  imprint: Schema.optional(
    Schema.Union([
      Schema.Boolean,
      Schema.Struct({
        enabled: Schema.optional(Schema.Boolean),
        map: Schema.optional(Schema.Boolean),
        slice: Schema.optional(Schema.Boolean),
        targetedSlice: Schema.optional(Schema.Boolean),
        depth: Schema.optional(Schema.Number),
        maxMapBytes: Schema.optional(Schema.Number),
        maxSliceBytes: Schema.optional(Schema.Number),
      }),
    ]),
  ).annotate({
    description:
      "Prime every seat with a commit-bound @acoyfellow/imprint AST symbol/import map and scoped writable-file neighborhood (filtering out hidden paths).",
  }),
  warden: Schema.optional(
    Schema.Union([
      Schema.Boolean,
      Schema.Struct({
        maxSteps: Schema.optional(Schema.Number),
        mode: Schema.optional(Schema.Literals(["enforce", "audit"])),
      }),
    ]),
  ).annotate({
    description:
      "Guard every seat tool call (bash, read, write, edit) with Sundog's 16.6 KB INT8 HandwiredHybridGuard and 32-byte cross-turn state.",
  }),
  lessons: Schema.optional(Schema.Union([Schema.Boolean, Schema.String])).annotate({
    description:
      "Attach verified Sundog lessons to matching seats, inject Round 2+ first-divergence diagnostics, and promote newly verified FAIL->PASS fixes.",
  }),
  cascade: Schema.optional(
    Schema.Struct({
      fast: Schema.String,
      strong: Schema.String,
    }),
  ).annotate({
    description:
      "Run Round 1 seats on the fast model and escalate only failing tasks to the strong model on Round 2+.",
  }),
  spore: Schema.optional(
    Schema.Struct({
      url: Schema.String,
      gradeInSpore: Schema.optional(Schema.Boolean),
      shadow: Schema.optional(Schema.Boolean),
      timeoutMs: Schema.optional(Schema.Number),
      rail: Schema.optional(
        Schema.Struct({
          box: Schema.optional(Schema.String),
          healthPath: Schema.optional(Schema.String),
        }),
      ),
    }),
  ).annotate({
    description:
      "Grade attempts inside isolated airgapped Spore Durable Objects (Linux 7.x Wasm, 0 container-seconds) with kernel-trace scoring and optional Rail-in-Spore preview verification.",
  }),
  accrete: Schema.optional(
    Schema.Struct({
      url: Schema.String,
      tokenEnv: Schema.optional(Schema.String),
      tools: Schema.optional(Schema.Array(Schema.String)),
    }),
  ).annotate({
    description:
      "Offload repeated npm/JS tools (tsc, eslint, custom scripts) to an Accrete Worker isolate with 0 container-seconds on repeat calls.",
  }),
  raceToGreen: Schema.optional(Schema.Boolean).annotate({
    description:
      "Enable speculative per-edit bytecode shadow grading and first-pass-wins mid-flight relay abort across competing seats for the same task.",
  }),
  graft: Schema.optional(Schema.Boolean).annotate({
    description: "Enable zero-dollar speculative hunk grafting across partial failing seats during land.",
  }),
  test: Schema.optional(Schema.String).annotate({
    description: "Full test command run on the landed branch. Exit 0 means the branch is good.",
  }),
  seats: Schema.Array(Seat),
});
export type Plan = typeof Plan.Type;

export const decodePlan = Schema.decodeUnknownSync(Plan);

export type ExpandedSeat = Seat & { readonly runId: string; readonly round: number };

export const expandRound = (plan: Plan, round: number): ReadonlyArray<ExpandedSeat> => {
  const copies = plan.repeat ?? 1;
  const prefix = round === 1 ? "" : `r${round}-`;
  return plan.seats.flatMap((seat) =>
    Array.from({ length: copies }, (_, index) => ({
      ...seat,
      round,
      runId: copies === 1 && round === 1 ? seat.id : `${seat.id}-${prefix}${index + 1}`,
    })),
  );
};

export const roundsOf = (plan: Plan) => Math.max(1, Math.floor(plan.rounds ?? 1));

export const expandSeats = (plan: Plan): ReadonlyArray<ExpandedSeat> =>
  Array.from({ length: roundsOf(plan) }, (_, index) => expandRound(plan, index + 1)).flat();
