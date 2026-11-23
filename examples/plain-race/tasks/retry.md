# Retry a failed seat once

Add `retry(seat: string): number` to `Assay`, returning the new attempt number.

Rules:
- Only a seat that settled with `passed: false` can be retried; any other seat (open, claimed, or passed) throws `NotFailed` with detail `{ seat }`. An unknown seat throws `UnknownSeat` with `{ seat, seats }`.
- Retry reopens the seat (it can be claimed again) and returns 2. A seat on attempt 2 cannot be retried again: `RetriesUsed` with `{ seat }`.
- The class has to remember per seat whether it passed and which attempt it is on.

Conventions:

- The model is the `Assay` class in src/assay.ts. Read it and test/assay.test.ts first.
- Refusals throw `AssayError(code, detail)`; tests check `code` and `detail`.
- Erasable TypeScript only (no enum, namespace or constructor parameter properties). Node strips the types and runs it; `node --test test/` runs the tests.
- Add your own test in `test/<feature>.test.ts`. `node --test test/` must pass. Nothing else is installed; there is no internet.
- Other agents are adding other features to the same class at the same time. Change only what your feature needs, and keep every existing line that does not have to change.
