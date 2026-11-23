
Contract-first layout:

- The commands, events, rejections, state shape and aggregate wiring already exist. The aggregate already calls your feature's functions.
- Your job is only the body of your feature's file. Do not edit Assay.aggregate.ts, AssayState.ts or any *.command.ts file.
- Your own story test goes in `test/<feature>.story.test.ts`.
