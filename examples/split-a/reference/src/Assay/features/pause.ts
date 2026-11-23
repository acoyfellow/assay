import { AlreadyPaused, AssayPaused, AssayResumed, NotPaused, type PauseAssay } from "../PauseAssay.command.ts";
import type { NotRunning } from "../NotRunning.rejection.ts";
import { type AssayState, runningFor } from "../AssayState.ts";

type Ctx = { readonly id: string };

export const decidePause = (assay: AssayState, cmd: PauseAssay, ctx: Ctx): ReadonlyArray<AssayPaused> | NotRunning | AlreadyPaused => {
  const running = runningFor(assay, ctx.id);
  if (running._tag !== "Running") return running;
  if (running.paused !== null) return new AlreadyPaused();
  return [new AssayPaused({ reason: cmd.reason })];
};

export const decideResume = (assay: AssayState, _cmd: unknown, ctx: Ctx): ReadonlyArray<AssayResumed> | NotRunning | NotPaused => {
  const running = runningFor(assay, ctx.id);
  if (running._tag !== "Running") return running;
  if (running.paused === null) return new NotPaused();
  return [new AssayResumed()];
};

export const evolvePaused = (state: AssayState, event: AssayPaused): AssayState =>
  state._tag === "Running" ? { ...state, paused: event.reason } : state;

export const evolveResumed = (state: AssayState): AssayState => (state._tag === "Running" ? { ...state, paused: null } : state);
