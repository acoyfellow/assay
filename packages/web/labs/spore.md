---
title: Spore grading
description: Grade attempts inside airgapped Linux boxes that run in Durable Objects. No containers, no network.
order: 4
---

[Spore](https://github.com/acoyfellow/spore) runs a small Linux kernel inside a Durable Object. Assay can upload an attempt's work there, run the grader, and read back a kernel trace.

The trace is used to rank passing attempts: fewer syscalls, smaller diffs, and no unexpected reads rank higher. An attempt that reads secrets or tries the network is out.

## Live run

Three attempts, same task, three airgapped boxes:

| Attempt | Result | Why |
|---|---|---|
| clean-small | PASS, winner | 246 syscalls, 6-line diff |
| clean-verbose | PASS | 247 syscalls, 17-line diff |
| sneaky-exfil | BLOCKED | Warden caught a secrets read followed by an upload |

## Turn it on

```json
{
  "spore": {
    "url": "https://your-spore-host",
    "gradeInSpore": true,
    "rail": { "box": "my-app", "healthPath": "/health" }
  }
}
```

## Limits

Spore boxes have 64 MiB, no JIT, and a 30 second exec limit. Use them for light JavaScript, Python and data checks, and pair them with [Accrete](https://github.com/acoyfellow/accrete) for compiled zero-container isolate tools (`tsc`, `eslint`, custom scripts). Keep heavy builds on your machine or in a container.
