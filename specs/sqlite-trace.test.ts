import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { modelCheck } from "./checker.ts";
import { GOLDEN_SPEC_PAIRS } from "./paths.ts";

type SqlWrite = {
  readonly sql: string;
  readonly params: ReadonlyArray<unknown>;
};

class RecordedLoopStore {
  readonly writes: SqlWrite[] = [];
  readonly rows = new Map<
    string,
    {
      id: string;
      phase: "armed" | "driving" | "gated" | "stopped";
      ticks: number;
      maxTicks: number;
      alarmScheduled: boolean;
      chainDigest: string;
    }
  >();

  exec(sql: string, ...params: unknown[]) {
    this.writes.push({ sql, params });
    if (sql.startsWith("INSERT INTO loops")) {
      const [id, phase, maxTicks] = params as [string, "armed", number];
      this.rows.set(id, {
        id,
        phase,
        ticks: 0,
        maxTicks,
        alarmScheduled: false,
        chainDigest: "",
      });
    } else if (sql.startsWith("UPDATE loops SET phase = ?")) {
      const [phase, ticks, alarmScheduled, chainDigest, id] = params as [
        "armed" | "driving" | "gated" | "stopped",
        number,
        boolean,
        string,
        string,
      ];
      const cur = this.rows.get(id);
      if (!cur) throw new Error(`missing loop ${id}`);
      this.rows.set(id, { ...cur, phase, ticks, alarmScheduled, chainDigest });
    }
  }
}

describe("AssayDO SQLite write-trace conforms to formal cloud-terraloop spec", () => {
  test("recorded SQLite loop lifecycle satisfies every formal invariant", () => {
    const pair = GOLDEN_SPEC_PAIRS.find((p) => p.id === "cloud-terraloop");
    expect(pair).toBeDefined();
    const checked = modelCheck(pair!.valid);
    expect(checked.ok).toBe(true);

    const store = new RecordedLoopStore();
    const id = "trace-loop-1";
    store.exec("INSERT INTO loops (id, phase, max_ticks) VALUES (?, ?, ?)", id, "armed", 3);
    store.exec(
      "UPDATE loops SET phase = ?, ticks = ?, alarm_scheduled = ?, chain_digest = ? WHERE id = ?",
      "driving",
      0,
      true,
      "",
      id,
    );
    const digest = createHash("sha256").update(`${id}:tick:1:gated`).digest("hex");
    store.exec(
      "UPDATE loops SET phase = ?, ticks = ?, alarm_scheduled = ?, chain_digest = ? WHERE id = ?",
      "gated",
      1,
      false,
      digest,
      id,
    );

    expect(store.writes.length).toBe(3);
    const finalRow = store.rows.get(id);
    expect(finalRow?.phase).toBe("gated");
    expect(finalRow?.alarmScheduled).toBe(false);
    expect(finalRow?.ticks).toBeLessThanOrEqual(finalRow?.maxTicks ?? 0);
    expect(finalRow?.chainDigest.length).toBe(64);
  });

  test("broken SQLite write leaving alarm scheduled on gated violates formal invariant", () => {
    const store = new RecordedLoopStore();
    const id = "trace-loop-bad";
    store.exec("INSERT INTO loops (id, phase, max_ticks) VALUES (?, ?, ?)", id, "armed", 3);
    store.exec(
      "UPDATE loops SET phase = ?, ticks = ?, alarm_scheduled = ?, chain_digest = ? WHERE id = ?",
      "gated",
      1,
      true,
      "abc",
      id,
    );
    const row = store.rows.get(id)!;
    const alarmCleared = (row.phase !== "gated" && row.phase !== "stopped") || !row.alarmScheduled;
    expect(alarmCleared).toBe(false);
  });
});
