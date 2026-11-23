# Pause and resume an assay

Add `src/Assay/PauseAssay.command.ts` exporting:
- `PauseAssay` (input `{ reason: string }`, emits `AssayPaused { reason }`, rejects `NotRunning`, `AlreadyPaused {}`)
- `ResumeAssay` (input `{}`, emits `AssayResumed {}`, rejects `NotRunning`, `NotPaused {}`)
- the rejection `Paused { reason: string }`

Rules:
- While paused, `ClaimSeat` is refused with `Paused { reason }` carrying the pause reason.
- A seat that was already claimed can still settle while paused.
- After resume, claims work again.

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
