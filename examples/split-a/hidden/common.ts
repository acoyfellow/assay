import { Story } from "@alchemy.run/domain/Story";
import { Assay } from "../src/Assay/Assay.aggregate.ts";
import { AssayId } from "../src/Assay/Assay.id.ts";
import { SeatClaimed } from "../src/Assay/ClaimSeat.command.ts";
import { SeatSettled } from "../src/Assay/SettleSeat.command.ts";
import { AssayStarted } from "../src/Assay/StartAssay.command.ts";
import { AssayHandlers, AssayModel } from "../src/Assay.model.ts";

export const story = Story.make(AssayModel, { layer: AssayHandlers });
export const id = AssayId.make("h-1");
export const run = Assay.ref(id);
export const plan = (seat: string, worstCaseMicroUsd = 100_000) => ({ seat, shape: "haiku-pi", goal: "g", worstCaseMicroUsd });
export const started = (budgetMicroUsd = 250_000, seats = ["s1", "s2", "s3"]) =>
  new AssayStarted({ planHash: "p1", budgetMicroUsd, seats: seats.map((seat) => plan(seat)) });
export const claimed = (seat: string, reservedMicroUsd = 100_000) => new SeatClaimed({ seat, runner: "local", reservedMicroUsd });
export const settled = (seat: string, passed: boolean, spentMicroUsd = 40_000, finished = false) =>
  new SeatSettled({ seat, spentMicroUsd, passed, finished });
