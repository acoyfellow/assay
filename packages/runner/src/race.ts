import {
  type BytecodeGradeResult,
  type CompiledBytecodeGrader,
  runBytecodeGrader,
} from "./bytecode-grader.ts";

export type RaceAbortHooks = {
  readonly abortRelaySeat: (seatId: string, reason: string) => void;
  readonly killSeatProcess: (seatId: string, reason: string) => void;
};

export type RaceEvent = {
  readonly at: string;
  readonly task: string;
  readonly seat: string;
  readonly kind: "shadow-fail" | "shadow-pass" | "sibling-aborted";
  readonly ms: number;
};

export type RaceSnapshot = {
  readonly winners: Record<string, string>;
  readonly abortedSeats: ReadonlyArray<string>;
  readonly shadowChecks: number;
  readonly events: ReadonlyArray<RaceEvent>;
  readonly leakedHiddenOutput: false;
};

export class RaceCoordinator {
  private readonly seatsByTask = new Map<string, Set<string>>();
  private readonly taskBySeat = new Map<string, string>();
  private readonly winners = new Map<string, string>();
  private readonly aborted = new Set<string>();
  private readonly events: RaceEvent[] = [];
  private shadowChecks = 0;

  constructor(private readonly hooks: RaceAbortHooks) {}

  registerSeat(task: string, seatId: string): void {
    this.taskBySeat.set(seatId, task);
    const set = this.seatsByTask.get(task) ?? new Set<string>();
    set.add(seatId);
    this.seatsByTask.set(task, set);
  }

  winnerFor(task: string): string | null {
    return this.winners.get(task) ?? null;
  }

  isAborted(seatId: string): boolean {
    return this.aborted.has(seatId);
  }

  recordExternalShadowGrade(seatId: string, passed: boolean, ms: number): boolean {
    const task = this.taskBySeat.get(seatId);
    if (!task || this.winners.has(task) || this.aborted.has(seatId)) return false;
    this.shadowChecks += 1;
    const roundedMs = Number(ms.toFixed(3));
    if (!passed) {
      this.events.push({
        at: new Date().toISOString(),
        task,
        seat: seatId,
        kind: "shadow-fail",
        ms: roundedMs,
      });
      return false;
    }
    this.declareWinner(task, seatId, roundedMs);
    return true;
  }

  private declareWinner(task: string, seatId: string, ms: number): void {
    this.winners.set(task, seatId);
    this.events.push({
      at: new Date().toISOString(),
      task,
      seat: seatId,
      kind: "shadow-pass",
      ms,
    });
    this.hooks.abortRelaySeat(seatId, "race-won-self");
    this.hooks.killSeatProcess(seatId, "race-won-self");

    const siblings = this.seatsByTask.get(task) ?? new Set<string>();
    for (const sibling of siblings) {
      if (sibling === seatId || this.aborted.has(sibling)) continue;
      this.aborted.add(sibling);
      this.hooks.abortRelaySeat(sibling, "race-won");
      this.hooks.killSeatProcess(sibling, "race-won");
      this.events.push({
        at: new Date().toISOString(),
        task,
        seat: sibling,
        kind: "sibling-aborted",
        ms,
      });
    }
  }

  shadowGradeSeat(
    seatId: string,
    grader: CompiledBytecodeGrader,
    files: Readonly<Record<string, string>>,
  ): BytecodeGradeResult {
    const task = this.taskBySeat.get(seatId);
    if (!task) {
      return { passed: false, output: "unregistered seat", ms: 0, bytecodeBytes: 0, portableQjs: true };
    }
    if (this.winners.has(task) || this.aborted.has(seatId)) {
      return { passed: false, output: "task already won", ms: 0, bytecodeBytes: 0, portableQjs: true };
    }
    this.shadowChecks += 1;
    const result = runBytecodeGrader(grader, files);
    if (!result.passed) {
      this.events.push({
        at: new Date().toISOString(),
        task,
        seat: seatId,
        kind: "shadow-fail",
        ms: result.ms,
      });
      return result;
    }
    this.declareWinner(task, seatId, result.ms);
    return result;
  }

  snapshot(): RaceSnapshot {
    return {
      winners: Object.fromEntries(this.winners.entries()),
      abortedSeats: [...this.aborted],
      shadowChecks: this.shadowChecks,
      events: [...this.events],
      leakedHiddenOutput: false,
    };
  }
}
