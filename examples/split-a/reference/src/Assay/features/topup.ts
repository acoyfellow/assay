import type { NotRunning } from "../NotRunning.rejection.ts";
import { BudgetToppedUp, NothingToAdd, type TopUpBudget } from "../TopUpBudget.command.ts";
import { type AssayState, runningFor } from "../AssayState.ts";

type Ctx = { readonly id: string };

export const decideTopUp = (assay: AssayState, cmd: TopUpBudget, ctx: Ctx): ReadonlyArray<BudgetToppedUp> | NotRunning | NothingToAdd => {
  const running = runningFor(assay, ctx.id);
  if (running._tag !== "Running") return running;
  if (cmd.addMicroUsd <= 0) return new NothingToAdd();
  return [new BudgetToppedUp({ addMicroUsd: cmd.addMicroUsd, budgetMicroUsd: running.budgetMicroUsd + cmd.addMicroUsd })];
};

export const evolveToppedUp = (state: AssayState, event: BudgetToppedUp): AssayState =>
  state._tag === "Running" ? { ...state, budgetMicroUsd: event.budgetMicroUsd } : state;
