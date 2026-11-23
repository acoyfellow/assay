import { UnknownSeat } from "../ClaimSeat.command.ts";
import type { NotRunning } from "../NotRunning.rejection.ts";
import { NotFailed, RetriesUsed, type RetrySeat, SeatReopened } from "../RetrySeat.command.ts";
import { type AssayState, runningFor, withSlot } from "../AssayState.ts";

type Ctx = { readonly id: string };

export const decideRetry = (
  assay: AssayState,
  cmd: RetrySeat,
  ctx: Ctx,
): ReadonlyArray<SeatReopened> | NotRunning | UnknownSeat | NotFailed | RetriesUsed => {
  const running = runningFor(assay, ctx.id);
  if (running._tag !== "Running") return running;
  const slot = running.seats[cmd.seat];
  if (slot === undefined) return new UnknownSeat({ seat: cmd.seat, seats: Object.keys(running.seats) });
  if (slot.stage !== "settled" || slot.passed) return new NotFailed({ seat: cmd.seat });
  if (slot.attempt >= 2) return new RetriesUsed({ seat: cmd.seat });
  return [new SeatReopened({ seat: cmd.seat, attempt: slot.attempt + 1 })];
};

export const evolveReopened = (state: AssayState, event: SeatReopened): AssayState =>
  withSlot(state, event.seat, (slot) => ({ ...slot, stage: "open", runner: "", passed: false, attempt: event.attempt }));
