---
title: Labs
description: Opt-in pieces wired into assay and tested in the gate: Cloud Terraloop, Warden, lessons, Accrete isolates, and Spore grading.
order: 1
---

Labs features are opt-in. Each one is a field in the plan, an endpoint on `AssayDO`, or an env var, and each has a test in the gate.

- **[Cloud Terraloop](/labs/cloud-terraloop/)**: lock a contract (`goal`, `gate`, `scope`, `proof`) and let a Durable Object Alarm heartbeat drive attempts with Imprint, Accrete, and forked Spore boxes until the gate passes.
- **[Warden](/labs/warden/)**: a tiny guard model checks every tool call, across turns, in microseconds. Turn on with `"warden": true`.
- **[Lessons and cascade](/labs/lessons/)**: verified fixes become lessons. Cheap model first, strong model only on failure. Turn on with `"lessons": true` and `"cascade"`.
- **[Spore grading](/labs/spore/)**: grade attempts inside airgapped Linux Durable Objects, with no containers. Turn on with `"spore"`.
- **[AssayDO](/labs/assay-do/)**: the whole control plane as one SQLite Durable Object, with REST, WebSocket, DO Alarms, and MCP. Deploy `packages/do`.
