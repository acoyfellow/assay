import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";
import { MicroUsd } from "../Money.ts";
import { Assay } from "./Assay.aggregate.ts";

const Entry = Schema.Struct({ seat: Schema.String, spentMicroUsd: MicroUsd });

const ranked = (entries: ReadonlyArray<typeof Entry.Type>) => [...entries];

export class SeatLeaderboard extends Domain.View(
  "SeatLeaderboard",
  {
    from: [Assay],
    key: Assay,
    state: Schema.Struct({ passed: Schema.Array(Entry) }),
    initial: { passed: [] },
    evolve: {
      SeatSettled: (board, event) =>
        event.passed ? { passed: ranked(board.passed) } : board,
    },
  },
  { description: "Seats that passed, cheapest first." },
) {}
