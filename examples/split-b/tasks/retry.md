# Retry a failed seat once

Add `src/Assay/RetrySeat.command.ts` exporting:
- `RetrySeat` (input `{ seat: string }`, emits `SeatReopened { seat, attempt }`, rejects `NotRunning`, `UnknownSeat`, `NotFailed { seat }`, `RetriesUsed { seat }`)

Rules:
- Only a seat that settled with `passed: false` can be retried; any other seat (open, claimed, or passed) is refused with `NotFailed`. An unknown seat gets `UnknownSeat` with the list of seats.
- Retry reopens the seat (it can be claimed again) and records `attempt: 2`. A seat on attempt 2 cannot be retried again: `RetriesUsed`.
- The aggregate has to remember per seat whether it passed and which attempt it is on.

Conventions:

- This repo is an @alchemy.run/domain model. Read src/Assay.model.ts, src/Assay/Assay.aggregate.ts and test/Assay.story.test.ts first.
- One concept per file: a command with its event and rejections in `src/Assay/<Name>.command.ts`, a view in `src/Assay/<Name>.view.ts`.
- A decide function may only return rejections listed in that command's `rejects`. If a new rule refuses an existing command, add the rejection to that command.
- When you add an event, every view that should change on it needs an `evolve` entry.
- Add your own story test in `test/<feature>.story.test.ts`. `npx vitest run` and `npx tsc --noEmit -p .` must both pass. Nothing else is installed; there is no internet.
- Other agents are adding other features to the same aggregate at the same time. Change only what your feature needs, and keep every existing line that does not have to change.

Merge-friendly layout:

- Put your feature's decide and evolve logic in its own file, `src/Assay/features/<feature>.ts`, as exported functions.
- In Assay.aggregate.ts add only the minimum: one import line, one entry in `commands`, one line per handler in `decide` and `evolve` that calls your functions, and any new state fields. Add each new line at the end of its list, so it doesn't share a line with other agents' additions.
