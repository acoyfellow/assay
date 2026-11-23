import { Story } from "@alchemy.run/domain/Story";
import * as Domain from "@alchemy.run/domain";
import { expect, it } from "@effect/vitest";
import { SeatLeaderboard } from "../src/Assay/SeatLeaderboard.view.ts";
import { AssayModel } from "../src/Assay.model.ts";
import { claimed, run, settled, started, story } from "./common.ts";

it("model verifies", () => expect(Domain.verify(AssayModel)).toEqual([]));

it.effect("passing seats, cheapest first; failures left out", () =>
  story(
    Story.given(run, started(), claimed("s1"), claimed("s2"), settled("s2", true, 30_000), settled("s1", true, 10_000)),
    Story.view(SeatLeaderboard, run, { passed: [{ seat: "s1", spentMicroUsd: 10_000 }, { seat: "s2", spentMicroUsd: 30_000 }] }),
  ),
);

it.effect("a tie is broken by seat name, a failure never appears", () =>
  story(
    Story.given(run, started(400_000, ["b", "a", "c"]), claimed("b"), claimed("a"), claimed("c"), settled("b", true, 5), settled("c", false, 1), settled("a", true, 5)),
    Story.view(SeatLeaderboard, run, { passed: [{ seat: "a", spentMicroUsd: 5 }, { seat: "b", spentMicroUsd: 5 }] }),
  ),
);
