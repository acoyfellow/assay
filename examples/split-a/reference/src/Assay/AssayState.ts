import * as Schema from "effect/Schema";
import { MicroUsd } from "../Money.ts";
import { NotRunning } from "./NotRunning.rejection.ts";
import { SeatPlan } from "./SeatPlan.ts";

export const SeatSlot = Schema.Struct({
  plan: SeatPlan,
  stage: Schema.Literals(["open", "claimed", "settled"]),
  runner: Schema.String,
  reservedMicroUsd: MicroUsd,
  passed: Schema.Boolean,
  attempt: Schema.Int,
});
export type SeatSlot = typeof SeatSlot.Type;

export const Running = Schema.TaggedStruct("Running", {
  planHash: Schema.String,
  budgetMicroUsd: MicroUsd,
  committedMicroUsd: MicroUsd,
  seats: Schema.Record(Schema.String, SeatSlot),
  paused: Schema.NullOr(Schema.String),
});

export const AssayStateSchema = Schema.Union([
  Schema.TaggedStruct("Unstarted", {}),
  Running,
  Schema.TaggedStruct("Finished", {
    planHash: Schema.String,
    budgetMicroUsd: MicroUsd,
    committedMicroUsd: MicroUsd,
    cancelled: Schema.Boolean,
  }),
]);
export type AssayState = typeof AssayStateSchema.Type;
export type RunningState = Extract<AssayState, { _tag: "Running" }>;

export const hintFor = (assayId: string): string =>
  assayId.includes("/")
    ? `"${assayId}" is a seat id. Send this command to the assay id "${assayId.split("/")[0]}" and name the seat in the input.`
    : `No running assay "${assayId}". Start it with StartAssay first, or check the id.`;

export const runningFor = (state: AssayState, assayId: string): RunningState | NotRunning =>
  state._tag === "Running" ? state : new NotRunning({ hint: hintFor(assayId) });

export const firstDuplicate = (seats: ReadonlyArray<SeatPlan>): string | null => {
  const seen = new Set<string>();
  for (const { seat } of seats) {
    if (seen.has(seat)) return seat;
    seen.add(seat);
  }
  return null;
};

export const allSettled = (seats: Readonly<Record<string, SeatSlot>>) =>
  Object.values(seats).every((slot) => slot.stage === "settled");

export const withSlot = (state: AssayState, seat: string, change: (slot: SeatSlot) => SeatSlot): AssayState => {
  if (state._tag !== "Running") return state;
  const slot = state.seats[seat];
  if (slot === undefined) return state;
  return { ...state, seats: { ...state.seats, [seat]: change(slot) } };
};

