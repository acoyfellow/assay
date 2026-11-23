import { AlreadyPaused, type AssayPaused, type AssayResumed, NotPaused, type PauseAssay } from "../PauseAssay.command.ts";
import type { NotRunning } from "../NotRunning.rejection.ts";
import type { AssayState } from "../AssayState.ts";

type Ctx = { readonly id: string };

export const decidePause = (_assay: AssayState, _cmd: PauseAssay, _ctx: Ctx): ReadonlyArray<AssayPaused> | NotRunning | AlreadyPaused =>
  new AlreadyPaused();

export const decideResume = (_assay: AssayState, _cmd: unknown, _ctx: Ctx): ReadonlyArray<AssayResumed> | NotRunning | NotPaused =>
  new NotPaused();

export const evolvePaused = (state: AssayState, _event: AssayPaused): AssayState => state;

export const evolveResumed = (state: AssayState): AssayState => state;
