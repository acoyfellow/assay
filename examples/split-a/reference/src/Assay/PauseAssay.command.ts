import * as Domain from "@alchemy.run/domain";
import * as Schema from "effect/Schema";
import { AssayId } from "./Assay.id.ts";
import { NotRunning } from "./NotRunning.rejection.ts";

export class AssayPaused extends Domain.Event("AssayPaused", { reason: Schema.String }) {}
export class AssayResumed extends Domain.Event("AssayResumed", {}) {}

export class AlreadyPaused extends Domain.Rejection("AlreadyPaused", {}) {}
export class NotPaused extends Domain.Rejection("NotPaused", {}) {}
export class Paused extends Domain.Rejection(
  "Paused",
  { reason: Schema.String },
  { description: "The assay is paused. Resume it before claiming seats." },
) {}

export class PauseAssay extends Domain.Command(
  "PauseAssay",
  {
    target: AssayId,
    input: { reason: Schema.String },
    events: [AssayPaused],
    rejects: [NotRunning, AlreadyPaused],
  },
  { description: "Stop new seats from being claimed. Claimed seats still settle." },
) {}

export class ResumeAssay extends Domain.Command(
  "ResumeAssay",
  {
    target: AssayId,
    input: {},
    events: [AssayResumed],
    rejects: [NotRunning, NotPaused],
  },
  { description: "Let seats be claimed again after a pause." },
) {}
