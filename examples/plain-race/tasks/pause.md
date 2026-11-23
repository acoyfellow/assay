# Pause and resume an assay

Add `pause(reason: string)` and `resume()` to `Assay`.

Rules:
- `pause` on a running assay; a second pause throws `AlreadyPaused`. Not running: `NotRunning`.
- While paused, `claim` throws `Paused` with detail `{ reason }`.
- A seat that was already claimed can still settle while paused.
- `resume` when not paused throws `NotPaused`. After resume, claims work again.

Conventions:

- The model is the `Assay` class in src/assay.ts. Read it and test/assay.test.ts first.
- Refusals throw `AssayError(code, detail)`; tests check `code` and `detail`.
- Erasable TypeScript only (no enum, namespace or constructor parameter properties). Node strips the types and runs it; `node --test test/` runs the tests.
- Add your own test in `test/<feature>.test.ts`. `node --test test/` must pass. Nothing else is installed; there is no internet.
- Other agents are adding other features to the same class at the same time. Change only what your feature needs, and keep every existing line that does not have to change.
