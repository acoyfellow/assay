import type { UnknownSeat } from "../ClaimSeat.command.ts";
import type { NotRunning } from "../NotRunning.rejection.ts";
import { NotFailed, type RetriesUsed, type RetrySeat, type SeatReopened } from "../RetrySeat.command.ts";
import type { AssayState } from "../AssayState.ts";

type Ctx = { readonly id: string };

export const decideRetry = (
  _assay: AssayState,
  cmd: RetrySeat,
  _ctx: Ctx,
): ReadonlyArray<SeatReopened> | NotRunning | UnknownSeat | NotFailed | RetriesUsed => new NotFailed({ seat: cmd.seat });

export const evolveReopened = (state: AssayState, _event: SeatReopened): AssayState => state;
