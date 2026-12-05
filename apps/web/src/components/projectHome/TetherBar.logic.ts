import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import type { OrchestrationV2Run, OrchestrationV2RunStatus, RunId } from "@t3tools/contracts";

export function isTerminalTetherRunStatus(status: OrchestrationV2RunStatus): boolean {
  return (
    status === "completed" ||
    status === "failed" ||
    status === "cancelled" ||
    status === "interrupted" ||
    status === "rolled_back"
  );
}

export interface TetherRunSnapshot {
  readonly signal: string;
  readonly isLatestRunTerminal: boolean;
}

export function deriveTetherRunSnapshot(input: {
  readonly runs: ReadonlyArray<Pick<OrchestrationV2Run, "id" | "ordinal" | "status">> | null;
  readonly shell: Pick<EnvironmentThreadShell, "latestRun" | "runtime"> | null;
}): TetherRunSnapshot {
  if (input.runs !== null) {
    const hasActiveRun = input.runs.some((run) => !isTerminalTetherRunStatus(run.status));
    let latestRun: Pick<OrchestrationV2Run, "id" | "ordinal" | "status"> | null = null;
    for (const run of input.runs) {
      if (latestRun === null || run.ordinal > latestRun.ordinal) {
        latestRun = run;
      }
    }
    const latestId: RunId | "none" = latestRun?.id ?? "none";
    const latestStatus = latestRun?.status ?? "none";
    return {
      signal: `${latestId}:${latestStatus}:${hasActiveRun ? "active" : "settled"}`,
      isLatestRunTerminal:
        !hasActiveRun && latestRun !== null && isTerminalTetherRunStatus(latestRun.status),
    };
  }

  if (input.shell !== null) {
    const latestRun = input.shell.latestRun;
    const runtimeActive =
      input.shell.runtime !== null &&
      input.shell.runtime.status !== "idle" &&
      !isTerminalTetherRunStatus(input.shell.runtime.status);
    const latestActive = latestRun !== null && !isTerminalTetherRunStatus(latestRun.status);
    const hasActiveRun = runtimeActive || latestActive;
    const latestId: RunId | "none" = latestRun?.runId ?? "none";
    const latestStatus = latestRun?.status ?? "none";
    return {
      signal: `${latestId}:${latestStatus}:${hasActiveRun ? "active" : "settled"}`,
      isLatestRunTerminal:
        !hasActiveRun && latestRun !== null && isTerminalTetherRunStatus(latestRun.status),
    };
  }

  return {
    signal: "unknown",
    isLatestRunTerminal: false,
  };
}
