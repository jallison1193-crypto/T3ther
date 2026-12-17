import type {
  OrchestrationV2AppThread,
  OrchestrationV2ProviderFailure,
  OrchestrationV2Run,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import { derive } from "@t3tools/provider-core/server/IdAllocator";
import * as DateTime from "effect/DateTime";

export function usageLimitReport(
  run: OrchestrationV2Run,
  thread: OrchestrationV2AppThread | null,
  failure: OrchestrationV2ProviderFailure,
  autoResume: boolean,
) {
  const { resetAt } = failure;
  const recovery = thread?.limitRecovery;
  const canResume =
    resetAt != null &&
    Date.parse(resetAt) > DateTime.toEpochMillis(run.completedAt ?? run.requestedAt) &&
    thread?.archivedAt === null &&
    thread.deletedAt === null &&
    thread.settledOverride !== "settled" &&
    thread.providerInstanceId === run.providerInstanceId &&
    (recovery?.runId === run.id && recovery.resetAt === resetAt ? recovery.autoResume : autoResume);
  const reset =
    resetAt == null
      ? " The reset time is unknown."
      : canResume
        ? ` Automatic resume is set for ${resetAt}.`
        : ` The quota resets at ${resetAt}.`;
  return `Stopped at the provider usage limit (${run.providerInstanceId}).${reset}`;
}

export function processLossReport(
  run: OrchestrationV2Run,
  turnItems: ReadonlyArray<OrchestrationV2TurnItem>,
) {
  if (run.status !== "cancelled") return undefined;
  const noticeId = derive.runSignalTurnItem({ runId: run.id, signal: "server-recovery" });
  const notice = turnItems.find((item) => item.type === "system_notice" && item.id === noticeId);
  return notice === undefined
    ? undefined
    : notice.title === "Server shut down"
      ? "Interrupted when the server shut down."
      : "Interrupted when the server restarted.";
}
