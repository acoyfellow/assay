import { Story } from "@alchemy.run/domain/Story";
import * as Domain from "@alchemy.run/domain";
import { expect, it } from "@effect/vitest";
import { ClaimSeat } from "../src/Assay/ClaimSeat.command.ts";
import { NotRunning } from "../src/Assay/NotRunning.rejection.ts";
import { AlreadyPaused, AssayPaused, AssayResumed, NotPaused, PauseAssay, Paused, ResumeAssay } from "../src/Assay/PauseAssay.command.ts";
import { SettleSeat } from "../src/Assay/SettleSeat.command.ts";
import { AssayModel } from "../src/Assay.model.ts";
import { claimed, run, settled, started, story } from "./common.ts";

it("model verifies", () => expect(Domain.verify(AssayModel)).toEqual([]));

it.effect("a paused assay refuses claims and says why", () =>
  story(
    Story.given(run, started()),
    Story.when(run, new PauseAssay({ reason: "quota" })),
    Story.then(run, new AssayPaused({ reason: "quota" })),
    Story.when(run, new ClaimSeat({ seat: "s1", runner: "local" })),
    Story.rejected(new Paused({ reason: "quota" })),
    Story.when(run, new PauseAssay({ reason: "again" })),
    Story.rejected(new AlreadyPaused()),
  ),
);

it.effect("a claimed seat still settles while paused", () =>
  story(
    Story.given(run, started(), claimed("s1"), new AssayPaused({ reason: "quota" })),
    Story.when(run, new SettleSeat({ seat: "s1", spentMicroUsd: 1, passed: true })),
    Story.then(run, settled("s1", true, 1, false)),
  ),
);

it.effect("resume lets claims through again", () =>
  story(
    Story.given(run, started(), new AssayPaused({ reason: "quota" })),
    Story.when(run, new ResumeAssay({})),
    Story.then(run, new AssayResumed()),
    Story.when(run, new ClaimSeat({ seat: "s1", runner: "local" })),
    Story.then(run, claimed("s1")),
    Story.when(run, new ResumeAssay({})),
    Story.rejected(new NotPaused()),
  ),
);

it.effect("pause needs a running assay", () =>
  story(
    Story.when(run, new PauseAssay({ reason: "x" })),
    Story.rejected(new NotRunning({ hint: 'No running assay "h-1". Start it with StartAssay first, or check the id.' })),
  ),
);
