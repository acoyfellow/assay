export type SeatPlan = { seat: string; worstCaseMicroUsd: number };

export type Slot = { plan: SeatPlan; stage: "open" | "claimed" | "settled"; runner: string; reservedMicroUsd: number; passed: boolean; attempt: number };

export type AssayState =
  | { tag: "unstarted" }
  | { tag: "running"; budgetMicroUsd: number; committedMicroUsd: number; seats: Record<string, Slot>; paused: string | null }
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

export type BoardEntry = { seat: string; spentMicroUsd: number };

export class Assay {
  state: AssayState = { tag: "unstarted" };
  leaderboard: BoardEntry[] = [];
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
      paused: null,
      seats: Object.fromEntries(seats.map((plan) => [plan.seat, { plan, stage: "open", runner: "", reservedMicroUsd: 0, passed: false, attempt: 1 }])),
    };
    this.score = { ...this.score, seats: seats.length, budgetMicroUsd, status: "running" };
  }

  claim(seat: string, runner: string): number {
    const running = this.running();
    if (running.paused !== null) throw new AssayError("Paused", { reason: running.paused });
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
    running.seats[seat] = { ...slot, stage: "settled", reservedMicroUsd: 0, passed };
    if (passed)
      this.leaderboard = [...this.leaderboard, { seat, spentMicroUsd }].sort((a, b) => a.spentMicroUsd - b.spentMicroUsd || a.seat.localeCompare(b.seat));
    this.score = { ...this.score, graded: this.score.graded + 1, passed: this.score.passed + (passed ? 1 : 0), spentMicroUsd: this.score.spentMicroUsd + spentMicroUsd };
    if (Object.values(running.seats).every((s) => s.stage === "settled")) {
      this.state = { tag: "finished", budgetMicroUsd: running.budgetMicroUsd, committedMicroUsd: running.committedMicroUsd, cancelled: false };
      this.score = { ...this.score, status: "finished" };
    }
  }

  pause(reason: string) {
    const running = this.running();
    if (running.paused !== null) throw new AssayError("AlreadyPaused");
    running.paused = reason;
  }

  resume() {
    const running = this.running();
    if (running.paused === null) throw new AssayError("NotPaused");
    running.paused = null;
  }

  topUp(addMicroUsd: number): number {
    const running = this.running();
    if (addMicroUsd <= 0) throw new AssayError("NothingToAdd");
    running.budgetMicroUsd += addMicroUsd;
    this.score = { ...this.score, budgetMicroUsd: running.budgetMicroUsd };
    return running.budgetMicroUsd;
  }

  retry(seat: string): number {
    const running = this.running();
    const slot = running.seats[seat];
    if (slot === undefined) throw new AssayError("UnknownSeat", { seat, seats: Object.keys(running.seats) });
    if (slot.stage !== "settled" || slot.passed) throw new AssayError("NotFailed", { seat });
    if (slot.attempt >= 2) throw new AssayError("RetriesUsed", { seat });
    running.seats[seat] = { ...slot, stage: "open", runner: "", passed: false, attempt: slot.attempt + 1 };
    return slot.attempt + 1;
  }

  cancel() {
    const running = this.running();
    this.state = { tag: "finished", budgetMicroUsd: running.budgetMicroUsd, committedMicroUsd: running.committedMicroUsd, cancelled: true };
    this.score = { ...this.score, status: "cancelled" };
  }
}
