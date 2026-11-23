import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";
import { MicroUsd } from "../Money.ts";
import { AssayId } from "./Assay.id.ts";
import { NotRunning } from "./NotRunning.rejection.ts";

export class BudgetToppedUp extends Domain.Event("BudgetToppedUp", {
  addMicroUsd: MicroUsd,
  budgetMicroUsd: MicroUsd,
}) {}

export class NothingToAdd extends Domain.Rejection("NothingToAdd", {}) {}

export class TopUpBudget extends Domain.Command(
  "TopUpBudget",
  {
    target: AssayId,
    input: { addMicroUsd: MicroUsd },
    events: [BudgetToppedUp],
    rejects: [NotRunning, NothingToAdd],
  },
  { description: "Raise a running assay's budget so more seats fit." },
) {}
