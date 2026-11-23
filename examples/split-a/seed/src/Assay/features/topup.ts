import type { NotRunning } from "../NotRunning.rejection.ts";
import { type BudgetToppedUp, NothingToAdd, type TopUpBudget } from "../TopUpBudget.command.ts";
import type { AssayState } from "../AssayState.ts";

type Ctx = { readonly id: string };

export const decideTopUp = (_assay: AssayState, _cmd: TopUpBudget, _ctx: Ctx): ReadonlyArray<BudgetToppedUp> | NotRunning | NothingToAdd =>
  new NothingToAdd();

export const evolveToppedUp = (state: AssayState, _event: BudgetToppedUp): AssayState => state;
