import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";
import { AssayId } from "./Assay.id.ts";
import { UnknownSeat } from "./ClaimSeat.command.ts";
import { NotRunning } from "./NotRunning.rejection.ts";

export class SeatReopened extends Domain.Event("SeatReopened", {
  seat: Schema.String,
  attempt: Schema.Int,
}) {}

export class NotFailed extends Domain.Rejection(
  "NotFailed",
  { seat: Schema.String },
  { description: "Only a seat that settled and did not pass can be retried." },
) {}
export class RetriesUsed extends Domain.Rejection("RetriesUsed", { seat: Schema.String }) {}

export class RetrySeat extends Domain.Command(
  "RetrySeat",
  {
    target: AssayId,
    input: { seat: Schema.String },
    events: [SeatReopened],
    rejects: [NotRunning, UnknownSeat, NotFailed, RetriesUsed],
  },
  { description: "Open a failed seat once more so a runner may claim it again." },
) {}
