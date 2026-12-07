import { ProviderInstanceId, RunId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { deriveTetherRunSnapshot, isTerminalTetherRunStatus } from "./TetherBar.logic";

describe("TetherBar.logic", () => {
  it("classifies terminal and non-terminal run statuses", () => {
    for (const status of [
      "completed",
      "failed",
      "cancelled",
      "interrupted",
      "rolled_back",
    ] as const) {
      expect(isTerminalTetherRunStatus(status)).toBe(true);
    }
    for (const status of ["preparing", "queued", "starting", "running", "waiting"] as const) {
      expect(isTerminalTetherRunStatus(status)).toBe(false);
    }
  });

  it("reads active and terminal state from detail runs, including multi-run threads", () => {
    const run1 = RunId.make("run-1");
    const run2 = RunId.make("run-2");

    expect(deriveTetherRunSnapshot({ runs: [], shell: null })).toEqual({
      signal: "none:none:settled",
      isLatestRunTerminal: false,
    });

    expect(
      deriveTetherRunSnapshot({
        runs: [
          { id: run1, ordinal: 1, status: "completed" },
          { id: run2, ordinal: 2, status: "queued" },
        ],
        shell: null,
      }),
    ).toEqual({
      signal: "run-2:queued:active",
      isLatestRunTerminal: false,
    });

    expect(
      deriveTetherRunSnapshot({
        runs: [
          { id: run1, ordinal: 1, status: "completed" },
          { id: run2, ordinal: 2, status: "failed" },
        ],
        shell: null,
      }),
    ).toEqual({
      signal: "run-2:failed:settled",
      isLatestRunTerminal: true,
    });
  });

  it("falls back to shell state and keeps signals aligned with detail runs", () => {
    const run1 = RunId.make("run-1");
    const providerInstanceId = ProviderInstanceId.make("codex");

    const fromShellRunning = deriveTetherRunSnapshot({
      runs: null,
      shell: {
        latestRun: {
          runId: run1,
          status: "running",
          requestedAt: null,
          startedAt: null,
          completedAt: null,
          assistantMessageId: null,
        },
        runtime: {
          status: "running",
          activeRunId: run1,
          providerInstanceId,
          providerName: null,
          lastError: null,
          updatedAt: "2026-12-05T00:00:00.000Z",
        },
      },
    });
    const fromDetailRunning = deriveTetherRunSnapshot({
      runs: [{ id: run1, ordinal: 1, status: "running" }],
      shell: null,
    });
    expect(fromShellRunning).toEqual(fromDetailRunning);
    expect(fromShellRunning.isLatestRunTerminal).toBe(false);

    const fromShellDone = deriveTetherRunSnapshot({
      runs: null,
      shell: {
        latestRun: {
          runId: run1,
          status: "completed",
          requestedAt: null,
          startedAt: null,
          completedAt: "2026-12-05T00:01:00.000Z",
          assistantMessageId: null,
        },
        runtime: {
          status: "idle",
          activeRunId: null,
          providerInstanceId,
          providerName: null,
          lastError: null,
          updatedAt: "2026-12-05T00:01:00.000Z",
        },
      },
    });
    expect(fromShellDone).toEqual({
      signal: "run-1:completed:settled",
      isLatestRunTerminal: true,
    });
  });
});
