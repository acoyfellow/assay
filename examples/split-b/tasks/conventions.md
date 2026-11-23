
Conventions:

- This repo is an @alchemy.run/domain model. Read src/Assay.model.ts, src/Assay/Assay.aggregate.ts and test/Assay.story.test.ts first.
- One concept per file: a command with its event and rejections in `src/Assay/<Name>.command.ts`, a view in `src/Assay/<Name>.view.ts`.
- A decide function may only return rejections listed in that command's `rejects`. If a new rule refuses an existing command, add the rejection to that command.
- When you add an event, every view that should change on it needs an `evolve` entry.
- Add your own story test in `test/<feature>.story.test.ts`. `npx vitest run` and `npx tsc --noEmit -p .` must both pass. Nothing else is installed; there is no internet.
- Other agents are adding other features to the same aggregate at the same time. Change only what your feature needs, and keep every existing line that does not have to change.
