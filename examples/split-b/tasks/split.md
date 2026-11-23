
Merge-friendly layout:

- Put your feature's decide and evolve logic in its own file, `src/Assay/features/<feature>.ts`, as exported functions.
- In Assay.aggregate.ts add only the minimum: one import line, one entry in `commands`, one line per handler in `decide` and `evolve` that calls your functions, and any new state fields. Add each new line at the end of its list, so it doesn't share a line with other agents' additions.
