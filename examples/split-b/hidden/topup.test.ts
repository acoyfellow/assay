import { Story } from "@alchemy.run/domain/Story";
import * as Domain from "@alchemy.run/domain";
import { expect, it } from "@effect/vitest";
import { AssayScore } from "../src/Assay/AssayScore.view.ts";
import { ClaimSeat, OverBudget } from "../src/Assay/ClaimSeat.command.ts";
import { NotRunning } from "../src/Assay/NotRunning.rejection.ts";
import { BudgetToppedUp, NothingToAdd, TopUpBudget } from "../src/Assay/TopUpBudget.command.ts";
import { AssayModel } from "../src/Assay.model.ts";
import { claimed, run, started, story } from "./common.ts";

it("model verifies", () => expect(Domain.verify(AssayModel)).toEqual([]));

it.effect("a top-up lets a seat that did not fit be claimed", () =>
  story(
    Story.given(run, started(150_000), claimed("s1")),
    Story.when(run, new ClaimSeat({ seat: "s2", runner: "local" })),
    Story.rejected(new OverBudget({ remainingMicroUsd: 50_000, neededMicroUsd: 100_000 })),
    Story.when(run, new TopUpBudget({ addMicroUsd: 60_000 })),
    Story.then(run, new BudgetToppedUp({ addMicroUsd: 60_000, budgetMicroUsd: 210_000 })),
    Story.when(run, new ClaimSeat({ seat: "s2", runner: "local" })),
    Story.then(run, claimed("s2")),
  ),
);

it.effect("the score shows the new budget", () =>
  story(
    Story.given(run, started(150_000), new BudgetToppedUp({ addMicroUsd: 50_000, budgetMicroUsd: 200_000 })),
    Story.view(AssayScore, run, { budgetMicroUsd: 200_000, status: "running" }),
  ),
);

it.effect("zero is refused", () =>
  story(
    Story.given(run, started()),
    Story.when(run, new TopUpBudget({ addMicroUsd: 0 })),
    Story.rejected(new NothingToAdd()),
  ),
);

it.effect("no top-up before start", () =>
  story(
    Story.when(run, new TopUpBudget({ addMicroUsd: 5 })),
    Story.rejected(new NotRunning({ hint: 'No running assay "h-1". Start it with StartAssay first, or check the id.' })),
  ),
);
