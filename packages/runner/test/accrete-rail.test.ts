import { describe, expect, test } from "bun:test";
import { listAccreteTools, runAccreteDemo, runAccreteTask } from "../src/accrete.ts";
import { decodePlan } from "../src/Plan.ts";

describe("Accrete isolate client and Rail-in-Spore plan schema", () => {
  test("Plan schema accepts accrete and spore.rail config", () => {
    const plan = decodePlan({
      name: "cloud-terraloop",
      repo: "./repo",
      model: "claude-haiku-5-5",
      worstCaseUsdPerSeat: 0.25,
      budgetUsd: 2,
      spore: {
        url: "https://spore.customer0.dev",
        gradeInSpore: true,
        rail: { box: "demo-land", healthPath: "/health" },
      },
      accrete: { url: "https://accrete.customer0.dev", tools: ["tsc", "json5"] },
      seats: [{ id: "t1", task: "tasks/t1.md", writable: ["src/a.ts"], grade: "qjs test.js" }],
    });
    expect(plan.spore?.rail?.box).toBe("demo-land");
    expect(plan.accrete?.url).toBe("https://accrete.customer0.dev");
  });

  test("Accrete client parses built-tool receipts and 0 container-seconds", async () => {
    const fakeFetch = (async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith("/api/tools")) {
        return Response.json([{ name: "tsc", version: "5.9.3", hash: "abc123", kind: "esm" }]);
      }
      return Response.json({
        ok: true,
        logs: [
          {
            op: "tool",
            placement: "built-tool",
            tool: "tsc@5.9.3",
            hash: "fe06d04c94",
            containerSeconds: 0,
            ms: 410,
            ok: true,
          },
        ],
        files: { "out.txt": "clean" },
      });
    }) as unknown as typeof fetch;

    const tools = await listAccreteTools("https://accrete.example", fakeFetch);
    expect(tools[0]?.name).toBe("tsc");

    const demo = await runAccreteDemo("https://accrete.example", "self", fakeFetch);
    expect(demo.ok).toBe(true);
    expect(demo.placement).toBe("built-tool");
    expect(demo.containerSeconds).toBe(0);
    expect(demo.hash).toBe("fe06d04c94");

    const task = await runAccreteTask(
      {
        url: "https://accrete.example",
        token: "tok",
        workspace: "w1",
        seed: { "a.ts": "export const x = 1;" },
        steps: [{ op: "tool", name: "tsc", args: ["--noEmit"], inputs: ["a.ts"] }],
      },
      fakeFetch,
    );
    expect(task.ok).toBe(true);
    expect(task.files["out.txt"]).toBe("clean");
  });
});
