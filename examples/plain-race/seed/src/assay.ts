export type SeatPlan = { seat: string; worstCaseMicroUsd: number };

export type Slot = { plan: SeatPlan; stage: "open" | "claimed" | "settled"; runner: string; reservedMicroUsd: number };

export type AssayState =
  | { tag: "unstarted" }
  | { tag: "running"; budgetMicroUsd: number; committedMicroUsd: number; seats: Record<string, Slot> }
  | { tag: "finished"; budgetMicroUsd: number; committedMicroUsd: number; cancelled: boolean };

export type Score = { seats: number; graded: number; passed: number; spentMicroUsd: number; budgetMicroUsd: number; status: "unstarted" | "running" | "finished" | "cancelled" };

export class AssayError extends Error {
  readonly code: string;
  readonly detail: Record<string, unknown>;

  constructor(code: string, detail: Record<string, unknown> = {}) {
    super(code);
    this.code = code;
    this.detail = detail;
  }
}

export class Assay {
  state: AssayState = { tag: "unstarted" };
  score: Score = { seats: 0, graded: 0, passed: 0, spentMicroUsd: 0, budgetMicroUsd: 0, status: "unstarted" };

  private running() {
    if (this.state.tag !== "running") throw new AssayError("NotRunning");
    return this.state;
  }

  start(budgetMicroUsd: number, seats: ReadonlyArray<SeatPlan>) {
    if (this.state.tag !== "unstarted") throw new AssayError("AlreadyStarted");
    if (seats.length === 0) throw new AssayError("NoSeats");
    if (budgetMicroUsd <= 0) throw new AssayError("NoBudget");
    this.state = {
      tag: "running",
      budgetMicroUsd,
      committedMicroUsd: 0,
      seats: Object.fromEntries(seats.map((plan) => [plan.seat, { plan, stage: "open", runner: "", reservedMicroUsd: 0 }])),
    };
    this.score = { ...this.score, seats: seats.length, budgetMicroUsd, status: "running" };
  }

  claim(seat: string, runner: string): number {
    const running = this.running();
    const slot = running.seats[seat];
    if (slot === undefined) throw new AssayError("UnknownSeat", { seat, seats: Object.keys(running.seats) });
    if (slot.stage !== "open") throw new AssayError("AlreadyClaimed", { runner: slot.runner });
    const needed = slot.plan.worstCaseMicroUsd;
    const remaining = Math.max(0, running.budgetMicroUsd - running.committedMicroUsd);
    if (needed > remaining) throw new AssayError("OverBudget", { remainingMicroUsd: remaining, neededMicroUsd: needed });
    running.seats[seat] = { ...slot, stage: "claimed", runner, reservedMicroUsd: needed };
    running.committedMicroUsd += needed;
    return needed;
  }

  settle(seat: string, spentMicroUsd: number, passed: boolean) {
    const running = this.running();
    const slot = running.seats[seat];
    if (slot === undefined || slot.stage !== "claimed") throw new AssayError("NotClaimed", { seat });
    running.committedMicroUsd = running.committedMicroUsd - slot.reservedMicroUsd + spentMicroUsd;
    running.seats[seat] = { ...slot, stage: "settled", reservedMicroUsd: 0 };
    this.score = { ...this.score, graded: this.score.graded + 1, passed: this.score.passed + (passed ? 1 : 0), spentMicroUsd: this.score.spentMicroUsd + spentMicroUsd };
    if (Object.values(running.seats).every((s) => s.stage === "settled")) {
      this.state = { tag: "finished", budgetMicroUsd: running.budgetMicroUsd, committedMicroUsd: running.committedMicroUsd, cancelled: false };
      this.score = { ...this.score, status: "finished" };
    }
  }

  cancel() {
    const running = this.running();
    this.state = { tag: "finished", budgetMicroUsd: running.budgetMicroUsd, committedMicroUsd: running.committedMicroUsd, cancelled: true };
    this.score = { ...this.score, status: "cancelled" };
  }
}
