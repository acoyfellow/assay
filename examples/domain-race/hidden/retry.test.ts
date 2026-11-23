import { Story } from "@alchemy.run/domain/Story";
import * as Domain from "@alchemy.run/domain";
import { expect, it } from "@effect/vitest";
import { ClaimSeat, UnknownSeat } from "../src/Assay/ClaimSeat.command.ts";
import { NotFailed, RetriesUsed, RetrySeat, SeatReopened } from "../src/Assay/RetrySeat.command.ts";
import { AssayModel } from "../src/Assay.model.ts";
import { claimed, run, settled, started, story } from "./common.ts";

it("model verifies", () => expect(Domain.verify(AssayModel)).toEqual([]));

it.effect("a failed seat reopens once and can be claimed again", () =>
  story(
    Story.given(run, started(), claimed("s1"), settled("s1", false)),
    Story.when(run, new RetrySeat({ seat: "s1" })),
    Story.then(run, new SeatReopened({ seat: "s1", attempt: 2 })),
    Story.when(run, new ClaimSeat({ seat: "s1", runner: "local" })),
    Story.then(run, claimed("s1")),
  ),
);

it.effect("a second retry is refused", () =>
  story(
    Story.given(run, started(), claimed("s1"), settled("s1", false), new SeatReopened({ seat: "s1", attempt: 2 }), claimed("s1"), settled("s1", false)),
    Story.when(run, new RetrySeat({ seat: "s1" })),
    Story.rejected(new RetriesUsed({ seat: "s1" })),
  ),
);

it.effect("only failed, settled seats can be retried", () =>
  story(
    Story.given(run, started(), claimed("s1"), settled("s1", true), claimed("s2")),
    Story.when(run, new RetrySeat({ seat: "s1" })),
    Story.rejected(new NotFailed({ seat: "s1" })),
    Story.when(run, new RetrySeat({ seat: "s2" })),
    Story.rejected(new NotFailed({ seat: "s2" })),
    Story.when(run, new RetrySeat({ seat: "s3" })),
    Story.rejected(new NotFailed({ seat: "s3" })),
    Story.when(run, new RetrySeat({ seat: "zz" })),
    Story.rejected(new UnknownSeat({ seat: "zz", seats: ["s1", "s2", "s3"] })),
  ),
);
