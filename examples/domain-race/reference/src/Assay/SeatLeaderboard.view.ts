import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";
import { MicroUsd } from "../Money.ts";
import { Assay } from "./Assay.aggregate.ts";

const Entry = Schema.Struct({ seat: Schema.String, spentMicroUsd: MicroUsd });

const ranked = (entries: ReadonlyArray<typeof Entry.Type>) =>
  [...entries].sort((a, b) => a.spentMicroUsd - b.spentMicroUsd || a.seat.localeCompare(b.seat));

export class SeatLeaderboard extends Domain.View(
  "SeatLeaderboard",
  {
    from: [Assay],
    key: Assay,
    state: Schema.Struct({ passed: Schema.Array(Entry) }),
    initial: { passed: [] },
    evolve: {
      SeatSettled: (board, event) =>
        event.passed
          ? { passed: ranked([...board.passed, { seat: event.seat, spentMicroUsd: event.spentMicroUsd }]) }
          : board,
    },
  },
  { description: "Seats that passed, cheapest first." },
) {}
