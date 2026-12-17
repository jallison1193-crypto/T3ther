import {
  CommandId,
  type EnvironmentId,
  isBotProject,
  isDelegatedAppThread,
  MessageId,
  ProjectId,
  type OrchestrationV2AppThread,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2Run,
  type OrchestrationV2RunStatus,
  RunId,
  type ServerSettings,
  ThreadId,
  ThreadTetherError,
  type ThreadTetherSetInput,
  type ThreadTetherStatus,
} from "@t3tools/contracts";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import {
  latestExecutedRun,
  latestRootProviderFailure,
  runRanAfter,
} from "@t3tools/shared/orchestrationV2ThreadError";
import { formatThreadLink } from "@t3tools/shared/threadLinks";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as FiberMap from "effect/FiberMap";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettingsService from "../serverSettings.ts";
import * as EventSink from "./EventSink.ts";
import * as Orchestrator from "./Orchestrator.ts";
import { processLossReport, usageLimitReport } from "./runRecoveryReport.ts";
import {
  ACTIVE_RUN_STATUSES,
  isTerminalRunStatus,
  ThreadManagementService,
} from "./ThreadManagementService.ts";

export interface CompletionWakeLinkInput {
  readonly childThreadId: ThreadId;
  readonly notifyThreadId: ThreadId;
}

export interface RegisterCompletionWakeInput extends CompletionWakeLinkInput {
  readonly label?: string | undefined;
}

interface RegisterCoordinatorTetherInput {
  readonly childThreadId: ThreadId;
  readonly projectId?: ProjectId | undefined;
  readonly label?: string | undefined;
  /** Reports here instead of the child's project coordinator, for a thread launched into another project. */
  readonly notifyThreadId?: ThreadId | undefined;
  /** The launching project: its current coordinator takes over the reports from `notifyThreadId`. */
  readonly notifyProjectId?: ProjectId | undefined;
  readonly deliverIfTerminal?: boolean | undefined;
  readonly reattach?: boolean | undefined;
}

type DirectiveCaller = Pick<OrchestrationV2AppThread, "id" | "projectId">;

const PendingWake = Schema.Struct({
  kind: Schema.optional(Schema.Literal("once")),
  childThreadId: ThreadId,
  notifyThreadId: ThreadId,
  label: Schema.optional(Schema.String),
});
type PendingWake = typeof PendingWake.Type;

const CoordinatorTether = Schema.Struct({
  kind: Schema.Literal("coordinator"),
  childThreadId: ThreadId,
  projectId: Schema.optional(ProjectId),
  label: Schema.optional(Schema.String),
  notifyThreadId: Schema.optional(ThreadId),
  notifyProjectId: Schema.optional(ProjectId),
  deliveredRunIds: Schema.optional(Schema.Array(RunId)),
});
type CoordinatorTether = typeof CoordinatorTether.Type;

const CoordinatorUntether = Schema.Struct({
  kind: Schema.Literal("coordinator-untether"),
  childThreadId: ThreadId,
});

const StoredWakeEntry = Schema.Union([CoordinatorTether, CoordinatorUntether, PendingWake]);
type StoredWakeEntry = typeof StoredWakeEntry.Type;
const StoredWakesJson = Schema.fromJsonString(Schema.Array(StoredWakeEntry));
const decodeStoredWakes = Schema.decodeUnknownEffect(StoredWakesJson);
const encodeStoredWakes = Schema.encodeEffect(StoredWakesJson);

const MAX_DELIVERED_KEYS = 10_000;
const MAX_PENDING_WAKES = 500;
const MAX_DELIVERED_RUNS_PER_TETHER = 50;
const MAX_COORDINATOR_UNTETHERS = 10_000;
const MAX_RECOVERED_RUNS_PER_TETHER = 5;
const currentRunFilter = {
  includeLatestExecutedRun: true,
  runStatuses: [...ACTIVE_RUN_STATUSES, "queued"],
} as const;
const terminalRunFilter = {
  runStatuses: ["completed", "failed", "cancelled", "interrupted", "rolled_back"],
} as const;
const latestWakeRun = (runs: ReadonlyArray<OrchestrationV2Run>) =>
  latestExecutedRun(runs) ?? runs.toSorted((a, b) => b.ordinal - a.ordinal)[0];

export class CompletionWakeService extends Context.Service<
  CompletionWakeService,
  {
    readonly registerWake: (input: RegisterCompletionWakeInput) => Effect.Effect<void>;
    readonly registerCoordinatorTether: (
      input: RegisterCoordinatorTetherInput,
    ) => Effect.Effect<void>;
    readonly withCoordinatorDirective: <A, E, R>(
      caller: DirectiveCaller,
      target: OrchestrationV2AppThread,
      operation: Effect.Effect<A, E, R>,
    ) => Effect.Effect<A, E, R>;
    readonly optOutCoordinatorTether: (
      childThreadId: ThreadId,
      notifyThreadId?: ThreadId,
    ) => Effect.Effect<void>;
    readonly isWakePending: (input: CompletionWakeLinkInput) => Effect.Effect<boolean>;
    readonly getTetherStatus: (input: CompletionWakeLinkInput) => Effect.Effect<ThreadTetherStatus>;
    readonly cancelWake: (input: CompletionWakeLinkInput) => Effect.Effect<void>;
    readonly setCoordinatorWake: (
      input: ThreadTetherSetInput,
    ) => Effect.Effect<ThreadTetherStatus, ThreadTetherError>;
    readonly handle: (event: OrchestrationV2DomainEvent) => Effect.Effect<void>;
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
  }
>()("t3/orchestration-v2/CompletionWakeService") {}

export const withCoordinatorDirective = Effect.fn(
  "CompletionWakeService.withCoordinatorDirectiveIfAvailable",
)(function* <A, E, R>(
  caller: DirectiveCaller | undefined,
  target: OrchestrationV2AppThread,
  operation: Effect.Effect<A, E, R>,
) {
  if (caller === undefined) return yield* operation;
  const service = yield* Effect.serviceOption(CompletionWakeService);
  return yield* Option.isSome(service)
    ? service.value.withCoordinatorDirective(caller, target, operation)
    : operation;
});

const tetherRecipientId = (
  tether: CoordinatorTether,
  settings: ServerSettings | undefined,
  childProjectId: ProjectId | undefined,
) => {
  const coordinatorOf = (projectId: ProjectId | undefined) =>
    projectId === undefined
      ? undefined
      : settings?.projectSettingsOverrides[projectId]?.coordinatorThreadId;
  if (tether.notifyThreadId === undefined) return coordinatorOf(childProjectId);
  // Only a tether stored without its launching project names the thread itself.
  return tether.notifyProjectId === undefined
    ? tether.notifyThreadId
    : coordinatorOf(tether.notifyProjectId);
};

const deliveredKeyFor = (childThreadId: ThreadId, notifyThreadId: ThreadId, runId: RunId) =>
  `${childThreadId}\u0000${notifyThreadId}\u0000${runId}`;

const describeRunStarter = (input: {
  readonly run?: OrchestrationV2Run | undefined;
  readonly childMessages: ReadonlyArray<OrchestrationV2ConversationMessage>;
  readonly coordinatorThreadId?: ThreadId | undefined;
}): string | undefined => {
  if (input.run === undefined) return undefined;
  if (
    input.run.usageLimitContinuationOfRunId !== undefined ||
    input.run.restartContinuationOfRunId !== undefined
  ) {
    return "automatic";
  }
  const triggerMessage = input.childMessages.find(
    (message) => message.id === input.run?.userMessageId,
  );
  if (triggerMessage === undefined) return undefined;
  if (
    triggerMessage.scheduledTaskId !== undefined ||
    triggerMessage.idleCompaction !== undefined ||
    triggerMessage.createdBy === "system" ||
    triggerMessage.creationSource === "server"
  ) {
    return "automatic";
  }
  if (triggerMessage.createdBy === "user") {
    return "the user";
  }
  if (triggerMessage.senderThreadId !== undefined) {
    if (
      input.coordinatorThreadId !== undefined &&
      triggerMessage.senderThreadId === input.coordinatorThreadId
    ) {
      return "the coordinator";
    }
    return `another thread (${triggerMessage.senderThreadId})`;
  }
  if (triggerMessage.createdBy === "agent") {
    return "an agent";
  }
  return undefined;
};

const formatWakeText = (input: {
  readonly childThreadId: ThreadId;
  readonly environmentId?: EnvironmentId | undefined;
  readonly label?: string | undefined;
  readonly childTitle?: string | undefined;
  readonly outcome: OrchestrationV2RunStatus;
  readonly startedBy?: string | undefined;
  readonly limitNote?: string | undefined;
}) => {
  const labelText = input.childTitle?.trim() || input.label?.trim() || "";
  const subject =
    input.environmentId !== undefined
      ? `Thread ${formatThreadLink(
          { environmentId: input.environmentId, threadId: input.childThreadId },
          labelText.length > 0 ? labelText : undefined,
        )}`
      : labelText.length > 0
        ? `Thread "${labelText}" (${input.childThreadId})`
        : `Thread ${input.childThreadId}`;
  const summary = `${subject} finished with status "${input.outcome}".`;
  const inspect = `Inspect its result with t3_thread_read (threadId: "${input.childThreadId}") if needed.`;
  const limit = input.limitNote === undefined ? "" : `\n${input.limitNote}`;
  if (input.startedBy === undefined) {
    return `${summary}${limit}${input.limitNote === undefined ? " " : "\n"}${inspect}`;
  }
  return `${summary}${limit}\nStarted by: ${input.startedBy}.\n${inspect}`;
};

const make = Effect.gen(function* () {
  const eventSink = yield* EventSink.EventSinkV2;
  const threads = yield* ThreadManagementService;
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const serverSettings = yield* ServerSettingsService.ServerSettingsService;
  const environmentIdentity = yield* Effect.serviceOption(
    ServerEnvironment.ServerEnvironmentIdentity,
  );
  const environmentId = Option.isSome(environmentIdentity)
    ? yield* environmentIdentity.value.getEnvironmentId
    : undefined;
  const childReactions = yield* KeyedLock.makeRunner<ThreadId>();
  const restartWakes = yield* FiberMap.make<RunId>();
  const wakes = new Map<ThreadId, Map<ThreadId, PendingWake>>();
  const coordinatorTethers = new Map<ThreadId, CoordinatorTether>();
  const coordinatorUntethers = new Set<ThreadId>();
  const deliveredKeys = new Set<string>();
  const rememberUntether = (threadId: ThreadId) => {
    if (coordinatorUntethers.has(threadId)) return false;
    if (coordinatorUntethers.size >= MAX_COORDINATOR_UNTETHERS) {
      const oldest = coordinatorUntethers.values().next().value;
      if (oldest !== undefined) coordinatorUntethers.delete(oldest);
    }
    coordinatorUntethers.add(threadId);
    return true;
  };

  // Pending links and persistent coordinator tethers outlive a restart.
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const { stateDir } = yield* ServerConfig.ServerConfig;
  const storePath = path.join(stateDir, "coordinator", "completion-wakes.json");
  const writes = yield* Semaphore.make(1);

  const persist = writes.withPermit(
    Effect.gen(function* () {
      const entries: Array<StoredWakeEntry> = [
        ...coordinatorTethers.values(),
        ...Array.from(coordinatorUntethers, (childThreadId) => ({
          kind: "coordinator-untether" as const,
          childThreadId,
        })),
        ...[...wakes.values()]
          .flatMap((byNotify) => [...byNotify.values()])
          .slice(-MAX_PENDING_WAKES),
      ];
      const content = yield* encodeStoredWakes(entries);
      const staging = `${storePath}.staging`;
      yield* fs.makeDirectory(path.dirname(storePath), { recursive: true });
      yield* fs.writeFileString(staging, content);
      yield* fs.rename(staging, storePath);
    }).pipe(
      Effect.catchCause((cause) => Effect.logWarning("saving completion wakes failed", { cause })),
    ),
  );

  const stored = yield* fs.readFileString(storePath).pipe(
    Effect.flatMap(decodeStoredWakes),
    Effect.catchCause(() => Effect.succeed<ReadonlyArray<StoredWakeEntry>>([])),
  );
  const startupSettings = yield* serverSettings.getSettings.pipe(
    Effect.catchCause(() => Effect.undefined),
  );
  const startupCoordinatorIds = new Set<ThreadId>();
  if (startupSettings !== undefined) {
    for (const override of Object.values(startupSettings.projectSettingsOverrides)) {
      if (override.coordinatorThreadId !== undefined) {
        startupCoordinatorIds.add(override.coordinatorThreadId);
      }
    }
  }

  let migrated = false;
  for (const entry of stored) {
    if (entry.kind === "coordinator") {
      coordinatorTethers.set(entry.childThreadId, entry);
    } else if (entry.kind === "coordinator-untether") {
      if (coordinatorUntethers.size >= MAX_COORDINATOR_UNTETHERS) migrated = true;
      rememberUntether(entry.childThreadId);
    }
  }

  for (const entry of stored) {
    if (entry.kind === "coordinator" || entry.kind === "coordinator-untether") continue;
    if (entry.childThreadId === entry.notifyThreadId) {
      migrated = true;
      continue;
    }
    if (startupCoordinatorIds.has(entry.notifyThreadId)) {
      const child = yield* threads
        .getThreadRecords(entry.childThreadId, [])
        .pipe(Effect.catchCause(() => Effect.undefined));
      if (child !== undefined && child.thread.deletedAt !== null) {
        migrated = true;
        continue;
      }
      const matchesProjectCoordinator =
        child === undefined ||
        startupSettings?.projectSettingsOverrides[child.thread.projectId]?.coordinatorThreadId ===
          entry.notifyThreadId;
      if (matchesProjectCoordinator) {
        migrated = true;
        if (coordinatorUntethers.has(entry.childThreadId)) continue;
        const existing = coordinatorTethers.get(entry.childThreadId);
        const projectId = child?.thread.projectId ?? existing?.projectId;
        const label = existing?.label ?? entry.label;
        coordinatorTethers.set(entry.childThreadId, {
          kind: "coordinator",
          childThreadId: entry.childThreadId,
          ...(projectId === undefined ? {} : { projectId }),
          ...(label === undefined ? {} : { label }),
          ...(existing?.deliveredRunIds === undefined
            ? {}
            : { deliveredRunIds: existing.deliveredRunIds }),
        });
        continue;
      }
    }
    const byNotify = wakes.get(entry.childThreadId) ?? new Map<ThreadId, PendingWake>();
    byNotify.set(entry.notifyThreadId, entry);
    wakes.set(entry.childThreadId, byNotify);
  }
  if (migrated) {
    yield* persist;
  }

  // The runner queues work without awaiting it; RPCs need the completed reaction's result.
  const runChildReaction = Effect.fn("CompletionWakeService.runChildReaction")(function* <A, E, R>(
    childThreadId: ThreadId,
    effect: Effect.Effect<A, E, R>,
  ) {
    const result = yield* Deferred.make<A, E>();
    yield* childReactions.run(childThreadId, Deferred.complete(result, effect).pipe(Effect.asVoid));
    return yield* Deferred.await(result);
  });

  const recordDelivered = (key: string): boolean => {
    if (deliveredKeys.has(key)) return false;
    if (deliveredKeys.size >= MAX_DELIVERED_KEYS) {
      const oldest = deliveredKeys.values().next().value;
      if (oldest !== undefined) deliveredKeys.delete(oldest);
    }
    deliveredKeys.add(key);
    return true;
  };

  // Untraced internal helper shared by handle, isWakePending, and cancelWake spans.
  const resolveCurrentCoordinatorId = Effect.fnUntraced(function* (
    projectId: ProjectId | undefined,
  ) {
    if (projectId === undefined) return undefined;
    const settings = yield* serverSettings.getSettings.pipe(
      Effect.catchCause(() => Effect.undefined),
    );
    return settings?.projectSettingsOverrides[projectId]?.coordinatorThreadId;
  });

  // Undefined pauses reports. A cross-project tether stays stored, so a later coordinator gets them.
  const resolveTetherRecipientId = Effect.fnUntraced(function* (
    tether: CoordinatorTether,
    childProjectId: ProjectId | undefined,
    known?: ServerSettings,
  ) {
    const settings =
      known ?? (yield* serverSettings.getSettings.pipe(Effect.catchCause(() => Effect.undefined)));
    const recipient = tetherRecipientId(tether, settings, childProjectId);
    if (tether.notifyThreadId === undefined || recipient === undefined) return recipient;
    const found = yield* threads
      .getThreadRecords(recipient, [])
      .pipe(Effect.catchCause(() => Effect.undefined));
    // Settings can still name a deleted coordinator. A thread that cannot be read may still exist.
    return found === undefined || found.thread.deletedAt === null ? recipient : undefined;
  });

  // Untraced internal helper shared by deliverOneShotWake and deliverCoordinatorTether.
  const sendWakeMessage = Effect.fnUntraced(function* (input: {
    readonly childThreadId: ThreadId;
    readonly notifyThreadId: ThreadId;
    readonly notifyProjectId: ProjectId;
    readonly label?: string | undefined;
    readonly childTitle?: string | undefined;
    readonly outcome: OrchestrationV2RunStatus;
    readonly runId: RunId;
    readonly startedBy?: string | undefined;
    readonly limitNote?: string | undefined;
    readonly coordinator?: boolean | undefined;
  }) {
    const suffix = `${input.childThreadId}:${input.notifyThreadId}:${input.runId}`;
    // The receipt key must survive a coordinator change after the message commits.
    const commandSuffix = input.coordinator
      ? `coordinator:${input.childThreadId}:${input.runId}`
      : suffix;
    return yield* threads
      .sendToThread({
        projectId: input.notifyProjectId,
        commandId: CommandId.make(`server:completion-wake:${commandSuffix}`),
        threadId: input.notifyThreadId,
        messageId: MessageId.make(`message:completion-wake:${suffix}`),
        senderThreadId: input.childThreadId,
        text: formatWakeText({
          childThreadId: input.childThreadId,
          environmentId,
          label: input.label,
          childTitle: input.childTitle,
          outcome: input.outcome,
          startedBy: input.startedBy,
          limitNote: input.limitNote,
        }),
        attachments: [],
        mode: "queue",
        createdBy: "agent",
        creationSource: "server",
      })
      .pipe(
        Effect.as(true),
        Effect.catchTags({
          OrchestratorCommandIdConflictError: (error) =>
            input.coordinator ? Effect.succeed(true) : Effect.fail(error),
        }),
        Effect.catchCause((cause) =>
          Effect.logWarning("waking thread after launched thread completion failed", {
            childThreadId: input.childThreadId,
            notifyThreadId: input.notifyThreadId,
            runId: input.runId,
            cause,
          }).pipe(Effect.as(false)),
        ),
      );
  });

  // Shared by the two delivery paths while handling a terminal run.
  const describeRunEnd = Effect.fnUntraced(function* (
    childThread: OrchestrationV2AppThread | null,
    run: OrchestrationV2Run,
  ) {
    if (run.status !== "failed" && run.status !== "cancelled") return undefined;
    const records = yield* threads
      .getThreadRecords(run.threadId, ["turnItems"], {
        turnItemTypes: [run.status === "failed" ? "error" : "system_notice"],
        turnItemRunIds: [run.id],
      })
      .pipe(Effect.catchCause(() => Effect.undefined));
    const turnItems = records?.turnItems ?? [];
    if (run.status === "cancelled") {
      const note = processLossReport(run, turnItems);
      return note === undefined ? undefined : { status: "interrupted" as const, note };
    }
    const failure = latestRootProviderFailure(run, turnItems);
    if (failure?.class !== "usage_limit") return undefined;
    const settings = yield* serverSettings.getSettings.pipe(Effect.orElseSucceed(() => undefined));
    const branch = childThread?.branch == null ? "" : ` Branch: ${childThread.branch}.`;
    const note = usageLimitReport(
      run,
      childThread,
      failure,
      settings?.autoResumeLimitedThreads === true,
    );
    return { status: "failed" as const, note: note + branch };
  });

  const restartDisposition = Effect.fn("CompletionWakeService.restartDisposition")(function* (
    run: OrchestrationV2Run,
  ): Effect.fn.Return<"ended" | "pending" | "continued"> {
    if (run.status !== "cancelled") return "ended";
    if (yield* orchestrator.restartContinuationPending(run)) {
      yield* FiberMap.run(restartWakes, run.id, { onlyIfMissing: true })(
        orchestrator
          .awaitRestartContinuation(run)
          .pipe(
            Effect.andThen(Effect.suspend(() => recoverCoordinatorTethers(run.threadId))),
            Effect.andThen(Effect.suspend(() => recoverOneShotWakes(run.threadId))),
          ),
      );
      return "pending";
    }
    const child = yield* threads.getThreadRecords(run.threadId, ["runs"]).pipe(Effect.option);
    return Option.isSome(child) &&
      child.value.runs.some((next) => next.restartContinuationOfRunId === run.id)
      ? "continued"
      : "ended";
  });

  // Untraced per-event delivery helper inside handle/registerWake spans.
  const deliverOneShotWake = Effect.fnUntraced(function* (input: {
    readonly childThread: OrchestrationV2AppThread;
    readonly childMessages: ReadonlyArray<OrchestrationV2ConversationMessage>;
    readonly entry: PendingWake;
    readonly run: OrchestrationV2Run;
    readonly end: Effect.Success<ReturnType<typeof describeRunEnd>>;
  }) {
    const key = deliveredKeyFor(
      input.entry.childThreadId,
      input.entry.notifyThreadId,
      input.run.id,
    );
    if (deliveredKeys.has(key)) return true;

    const notify = yield* threads
      .getThreadRecords(input.entry.notifyThreadId, [])
      .pipe(Effect.catchCause(() => Effect.undefined));
    if (
      notify === undefined ||
      notify.thread.deletedAt !== null ||
      notify.thread.archivedAt !== null
    ) {
      return false;
    }

    const sent = yield* sendWakeMessage({
      childThreadId: input.entry.childThreadId,
      notifyThreadId: input.entry.notifyThreadId,
      notifyProjectId: notify.thread.projectId,
      label: input.entry.label,
      childTitle: input.childThread.title,
      outcome: input.end?.status ?? input.run.status,
      runId: input.run.id,
      startedBy: describeRunStarter({
        run: input.run,
        childMessages: input.childMessages,
      }),
      limitNote: input.end?.note,
    });
    if (sent) recordDelivered(key);
    return sent;
  });

  // Untraced per-event delivery helper inside handle/registerCoordinatorTether spans.
  const deliverCoordinatorTether = Effect.fnUntraced(function* (input: {
    readonly childThread: OrchestrationV2AppThread | null;
    readonly tether: CoordinatorTether;
    readonly run: OrchestrationV2Run;
  }) {
    const { id: runId, status } = input.run;
    if (input.tether.deliveredRunIds?.includes(runId) === true) {
      return false;
    }
    const restart = yield* restartDisposition(input.run);
    if (restart === "pending") return false;

    const projectId = input.childThread?.projectId ?? input.tether.projectId;
    const settings = yield* serverSettings.getSettings.pipe(Effect.option);
    if (Option.isNone(settings)) return false;
    const crossProject = input.tether.notifyThreadId !== undefined;
    const coordinatorId = yield* resolveTetherRecipientId(input.tether, projectId, settings.value);
    if (coordinatorId === input.tether.childThreadId) {
      return coordinatorTethers.delete(input.tether.childThreadId);
    }

    const recordRun = () => {
      const deliveredRunIds = [...(input.tether.deliveredRunIds ?? []), runId].slice(
        -MAX_DELIVERED_RUNS_PER_TETHER,
      );
      coordinatorTethers.set(input.tether.childThreadId, {
        ...input.tether,
        ...(projectId === undefined ? {} : { projectId }),
        deliveredRunIds,
      });
      return true;
    };
    if (restart === "continued" || coordinatorId === undefined) return recordRun();

    const notify = yield* threads
      .getThreadRecords(coordinatorId, [])
      .pipe(Effect.catchCause(() => Effect.undefined));
    if (crossProject && notify === undefined) return false;
    if (
      notify === undefined ||
      notify.thread.deletedAt !== null ||
      (input.tether.notifyThreadId === undefined &&
        projectId !== undefined &&
        notify.thread.projectId !== projectId)
    ) {
      return recordRun();
    }
    // Held, not lost: the run stays undelivered until the coordinator is unarchived.
    if (notify.thread.archivedAt !== null) return false;

    const key = deliveredKeyFor(input.tether.childThreadId, coordinatorId, runId);
    if (deliveredKeys.has(key)) {
      return recordRun();
    }

    const childMessages = yield* readRunMessages(input.tether.childThreadId, input.run);
    const end = yield* describeRunEnd(input.childThread, input.run);
    const sent = yield* sendWakeMessage({
      childThreadId: input.tether.childThreadId,
      notifyThreadId: coordinatorId,
      notifyProjectId: notify.thread.projectId,
      label: input.tether.label,
      childTitle: input.childThread?.title,
      outcome: end?.status ?? status,
      runId,
      coordinator: true,
      startedBy: describeRunStarter({
        run: input.run,
        childMessages,
        coordinatorThreadId: coordinatorId,
      }),
      limitNote: end?.note,
    });
    if (!sent) return false;

    recordDelivered(key);
    return recordRun();
  });

  const registerWake: CompletionWakeService["Service"]["registerWake"] = Effect.fn(
    "CompletionWakeService.registerWake",
  )(function* (input) {
    if (input.childThreadId === input.notifyThreadId) return;
    yield* runChildReaction(
      input.childThreadId,
      Effect.gen(function* () {
        const entry: PendingWake = {
          childThreadId: input.childThreadId,
          notifyThreadId: input.notifyThreadId,
          ...(input.label === undefined ? {} : { label: input.label }),
        };
        const byNotify = wakes.get(input.childThreadId) ?? new Map<ThreadId, PendingWake>();
        byNotify.set(input.notifyThreadId, entry);
        wakes.set(input.childThreadId, byNotify);
        yield* recoverPendingWake(input.childThreadId);
        yield* persist;
      }),
    );
  });

  const readRunMessages = Effect.fn("CompletionWakeService.readRunMessages")(function* (
    childThreadId: ThreadId,
    run: OrchestrationV2Run,
  ) {
    return yield* threads
      .getThreadRecords(childThreadId, ["messages"], { messageIds: [run.userMessageId] })
      .pipe(
        Effect.map((records) => records.messages),
        Effect.catchCause(() => Effect.succeed([])),
      );
  });

  const deliverPendingWakes = Effect.fn("CompletionWakeService.deliverPendingWakes")(function* (
    child: {
      readonly thread: OrchestrationV2AppThread;
      readonly runs: ReadonlyArray<OrchestrationV2Run>;
    },
    run: OrchestrationV2Run,
  ) {
    const byNotify = wakes.get(child.thread.id);
    if (byNotify === undefined || byNotify.size === 0) return false;
    const pendingRuns = child.runs.filter((candidate) => !isTerminalRunStatus(candidate.status));
    if (pendingRuns.some((candidate) => candidate.status !== "queued")) return false;
    const end = yield* describeRunEnd(child.thread, run);
    // The limit holds queued work until a new run can proceed.
    if (pendingRuns.length > 0 && end?.status !== "failed") return false;
    if ((yield* restartDisposition(run)) !== "ended") return false;
    const childMessages = yield* readRunMessages(child.thread.id, run);
    let dirty = false;
    for (const entry of byNotify.values()) {
      const sent = yield* deliverOneShotWake({
        childThread: child.thread,
        childMessages,
        entry,
        run,
        end,
      });
      if (sent) dirty = byNotify.delete(entry.notifyThreadId) || dirty;
    }
    if (byNotify.size === 0) wakes.delete(child.thread.id);
    return dirty;
  });

  const recoverPendingWake = Effect.fn("CompletionWakeService.recoverPendingWake")(function* (
    childThreadId: ThreadId,
  ) {
    const child = yield* threads.getThreadRecords(childThreadId, ["runs"]).pipe(Effect.option);
    if (Option.isNone(child)) return false;
    if (child.value.thread.deletedAt !== null) return wakes.delete(childThreadId);
    const latest = latestWakeRun(child.value.runs);
    return latest !== undefined && isTerminalRunStatus(latest.status)
      ? yield* deliverPendingWakes(child.value, latest)
      : false;
  });

  const recoverOneShotWakes = Effect.fn("CompletionWakeService.recoverOneShotWakes")(function* (
    onlyChild?: ThreadId,
  ) {
    for (const childThreadId of onlyChild === undefined ? [...wakes.keys()] : [onlyChild]) {
      if (!wakes.has(childThreadId)) continue;
      yield* runChildReaction(
        childThreadId,
        Effect.gen(function* () {
          if (yield* recoverPendingWake(childThreadId)) yield* persist;
        }),
      );
    }
  });

  const registerTether = Effect.fn("CompletionWakeService.registerTether")(function* (
    input: RegisterCoordinatorTetherInput,
  ) {
    const deliverIfTerminal = input.deliverIfTerminal ?? true;
    if (coordinatorUntethers.has(input.childThreadId) && !input.reattach) return false;
    const existing = coordinatorTethers.get(input.childThreadId);
    // The child's own coordinator taking a thread back drops another project's claim on it.
    const reclaims = input.reattach === true && existing?.notifyThreadId !== undefined;
    // A replayed launch must not undo a takeover, so only reclaiming changes a stored tether.
    if (existing !== undefined && !reclaims) return false;
    const child = yield* threads
      .getThreadRecords(input.childThreadId, ["runs"], terminalRunFilter)
      .pipe(Effect.catchCause(() => Effect.undefined));
    if (child !== undefined && child.thread.deletedAt !== null) {
      if (coordinatorTethers.delete(input.childThreadId)) yield* persist;
      return false;
    }

    const projectId = child?.thread.projectId ?? input.projectId;
    if ((yield* resolveCurrentCoordinatorId(projectId)) === input.childThreadId) return false;
    const terminalRuns = (child?.runs ?? [])
      .filter((run) => isTerminalRunStatus(run.status))
      .toSorted((a, b) => a.ordinal - b.ordinal);
    const existingDelivered = existing?.deliveredRunIds ?? [];
    const deliveredRunIds = deliverIfTerminal
      ? existingDelivered
      : Array.from(new Set([...existingDelivered, ...terminalRuns.map((run) => run.id)])).slice(
          -MAX_DELIVERED_RUNS_PER_TETHER,
        );
    const label = input.label ?? existing?.label;
    const tether: CoordinatorTether = {
      kind: "coordinator",
      childThreadId: input.childThreadId,
      ...(projectId === undefined ? {} : { projectId }),
      ...(label === undefined ? {} : { label }),
      ...(input.notifyThreadId === undefined ? {} : { notifyThreadId: input.notifyThreadId }),
      ...(input.notifyProjectId === undefined ? {} : { notifyProjectId: input.notifyProjectId }),
      ...(deliveredRunIds.length === 0 ? {} : { deliveredRunIds }),
    };
    if (input.reattach) coordinatorUntethers.delete(input.childThreadId);
    coordinatorTethers.set(input.childThreadId, tether);

    const latest = terminalRuns.at(-1);
    if (deliverIfTerminal && child !== undefined && latest !== undefined) {
      yield* deliverCoordinatorTether({ childThread: child.thread, tether, run: latest });
    }
    yield* persist;
    return existing === undefined;
  });

  const registerCoordinatorTether: CompletionWakeService["Service"]["registerCoordinatorTether"] =
    Effect.fn("CompletionWakeService.registerCoordinatorTether")((input) =>
      runChildReaction(input.childThreadId, registerTether(input)).pipe(Effect.asVoid),
    );

  const withCoordinatorDirective: CompletionWakeService["Service"]["withCoordinatorDirective"] =
    Effect.fn("CompletionWakeService.withCoordinatorDirective")(function* <A, E, R>(
      caller: DirectiveCaller,
      target: OrchestrationV2AppThread,
      operation: Effect.Effect<A, E, R>,
    ) {
      if (
        caller.id === target.id ||
        caller.projectId !== target.projectId ||
        target.archivedAt !== null ||
        isDelegatedAppThread(target)
      ) {
        return yield* operation;
      }
      const settings = yield* serverSettings.getSettings.pipe(
        Effect.catchCause(() => Effect.undefined),
      );
      if (
        settings === undefined ||
        settings.projectSettingsOverrides[target.projectId]?.coordinatorThreadId !== caller.id ||
        isBotProject(settings, target.projectId)
      ) {
        return yield* operation;
      }
      // Serialize the provisional tether with later directives and completion reactions for this child.
      return yield* runChildReaction(
        target.id,
        Effect.gen(function* () {
          const created = yield* registerTether({
            childThreadId: target.id,
            projectId: target.projectId,
            label: target.title,
            deliverIfTerminal: false,
          });
          return yield* operation.pipe(
            Effect.onError(() =>
              Effect.suspend(() =>
                created && coordinatorTethers.delete(target.id) ? persist : Effect.void,
              ),
            ),
          );
        }),
      );
    });

  const isTetheredTo = Effect.fnUntraced(function* (input: CompletionWakeLinkInput) {
    const tether = coordinatorTethers.get(input.childThreadId);
    if (tether === undefined || input.childThreadId === input.notifyThreadId) {
      return false;
    }
    const child = yield* threads
      .getThreadRecords(input.childThreadId, [])
      .pipe(Effect.catchCause(() => Effect.undefined));
    if (child !== undefined && child.thread.deletedAt !== null) {
      return false;
    }
    const projectId = child?.thread.projectId ?? tether.projectId;
    return (yield* resolveTetherRecipientId(tether, projectId)) === input.notifyThreadId;
  });

  const isWakePending: CompletionWakeService["Service"]["isWakePending"] = Effect.fn(
    "CompletionWakeService.isWakePending",
  )(function* (input) {
    return yield* runChildReaction(
      input.childThreadId,
      Effect.suspend(() =>
        wakes.get(input.childThreadId)?.has(input.notifyThreadId) === true
          ? Effect.succeed(true)
          : isTetheredTo(input),
      ),
    );
  });

  const getTetherStatus: CompletionWakeService["Service"]["getTetherStatus"] = Effect.fn(
    "CompletionWakeService.getTetherStatus",
  )(function* (input) {
    // A pending one-shot wake is not a tether: it cannot be detached and reports once.
    const tethered = yield* runChildReaction(input.childThreadId, isTetheredTo(input));
    const tether = coordinatorTethers.get(input.childThreadId);
    if (tether?.notifyThreadId === undefined) return { tethered };
    const recipient = yield* resolveTetherRecipientId(tether, tether.projectId);
    return { tethered, ...(recipient === undefined ? {} : { reportsToThreadId: recipient }) };
  });

  const cancelWake: CompletionWakeService["Service"]["cancelWake"] = Effect.fn(
    "CompletionWakeService.cancelWake",
  )(function* (input) {
    const removed = yield* runChildReaction(
      input.childThreadId,
      Effect.gen(function* () {
        let changed = false;
        const byNotify = wakes.get(input.childThreadId);
        if (byNotify !== undefined && byNotify.delete(input.notifyThreadId)) {
          if (byNotify.size === 0) wakes.delete(input.childThreadId);
          changed = true;
        }
        const tether = coordinatorTethers.get(input.childThreadId);
        if (tether !== undefined) {
          const child = yield* threads
            .getThreadRecords(input.childThreadId, [])
            .pipe(Effect.catchCause(() => Effect.undefined));
          const projectId = child?.thread.projectId ?? tether.projectId;
          if ((yield* resolveTetherRecipientId(tether, projectId)) === input.notifyThreadId) {
            coordinatorTethers.delete(input.childThreadId);
            changed = true;
          }
        }
        return changed;
      }),
    );
    if (removed) {
      yield* persist;
    }
  });

  const optOutCoordinatorTether: CompletionWakeService["Service"]["optOutCoordinatorTether"] =
    Effect.fn("CompletionWakeService.optOutCoordinatorTether")(
      function* (childThreadId, notifyThreadId) {
        const changed = yield* runChildReaction(
          childThreadId,
          Effect.sync(() => {
            let dirty = rememberUntether(childThreadId);
            if (coordinatorTethers.delete(childThreadId)) dirty = true;
            const byNotify = wakes.get(childThreadId);
            if (
              notifyThreadId !== undefined &&
              byNotify !== undefined &&
              byNotify.delete(notifyThreadId)
            ) {
              if (byNotify.size === 0) wakes.delete(childThreadId);
              dirty = true;
            }
            return dirty;
          }),
        );
        if (changed) yield* persist;
      },
    );

  const setCoordinatorWake: CompletionWakeService["Service"]["setCoordinatorWake"] = Effect.fn(
    "CompletionWakeService.setCoordinatorWake",
  )(function* (input) {
    if (input.childThreadId === input.notifyThreadId) {
      return yield* new ThreadTetherError({
        childThreadId: input.childThreadId,
        notifyThreadId: input.notifyThreadId,
        reason: "same_thread",
      });
    }

    const child = yield* threads
      .getThreadRecords(input.childThreadId, [])
      .pipe(Effect.catch(() => Effect.undefined));
    if (child === undefined || child.thread.deletedAt !== null) {
      return yield* new ThreadTetherError({
        childThreadId: input.childThreadId,
        notifyThreadId: input.notifyThreadId,
        reason: "thread_not_found",
      });
    }

    const settings = yield* serverSettings.getSettings.pipe(
      Effect.mapError(
        (cause) =>
          new ThreadTetherError({
            childThreadId: input.childThreadId,
            notifyThreadId: input.notifyThreadId,
            reason: "operation_failed",
            cause,
          }),
      ),
    );
    // Another project's coordinator that receives this thread's reports can detach it.
    const tether = coordinatorTethers.get(input.childThreadId);
    if (
      tether?.notifyThreadId !== undefined &&
      (yield* resolveTetherRecipientId(tether, child.thread.projectId)) === input.notifyThreadId
    ) {
      if (!input.tethered) {
        yield* optOutCoordinatorTether(input.childThreadId, input.notifyThreadId);
      }
      return yield* getTetherStatus(input);
    }

    const coordinatorId =
      settings.projectSettingsOverrides[child.thread.projectId]?.coordinatorThreadId;
    if (coordinatorId !== input.notifyThreadId) {
      return yield* new ThreadTetherError({
        childThreadId: input.childThreadId,
        notifyThreadId: input.notifyThreadId,
        reason: "not_coordinator",
      });
    }

    const notify = yield* threads
      .getThreadRecords(input.notifyThreadId, [])
      .pipe(Effect.catch(() => Effect.undefined));
    if (
      notify === undefined ||
      notify.thread.deletedAt !== null ||
      (input.tethered && notify.thread.archivedAt !== null) ||
      notify.thread.projectId !== child.thread.projectId
    ) {
      return yield* new ThreadTetherError({
        childThreadId: input.childThreadId,
        notifyThreadId: input.notifyThreadId,
        reason: "not_coordinator",
      });
    }

    if (input.tethered) {
      yield* registerCoordinatorTether({
        childThreadId: input.childThreadId,
        projectId: child.thread.projectId,
        label: child.thread.title,
        deliverIfTerminal: false,
        reattach: true,
      });
    } else {
      yield* optOutCoordinatorTether(input.childThreadId, input.notifyThreadId);
    }

    return yield* getTetherStatus(input);
  });

  // Untraced high-frequency domain event listener.
  const handle: CompletionWakeService["Service"]["handle"] = Effect.fnUntraced(
    function* (event) {
      if (event.type === "thread.deleted") {
        yield* childReactions.run(
          event.threadId,
          Effect.suspend(() => {
            const removedOneShot = wakes.delete(event.threadId);
            const removedTether = coordinatorTethers.delete(event.threadId);
            const removedUntether = coordinatorUntethers.delete(event.threadId);
            return removedOneShot || removedTether || removedUntether ? persist : Effect.void;
          }),
        );
        for (const childThreadId of Array.from(wakes.keys())) {
          yield* childReactions.run(
            childThreadId,
            Effect.suspend(() => {
              const byNotify = wakes.get(childThreadId);
              if (byNotify === undefined || !byNotify.delete(event.threadId)) return Effect.void;
              if (byNotify.size === 0) wakes.delete(childThreadId);
              return persist;
            }),
          );
        }
        for (const childThreadId of Array.from(coordinatorTethers.keys())) {
          yield* childReactions.run(
            childThreadId,
            Effect.suspend(() => {
              const tether = coordinatorTethers.get(childThreadId);
              // A tether that follows a project's coordinator outlives any one of them.
              if (
                tether?.notifyProjectId !== undefined ||
                tether?.notifyThreadId !== event.threadId
              ) {
                return Effect.void;
              }
              coordinatorTethers.delete(childThreadId);
              return persist;
            }),
          );
        }
        const childPrefix = `${event.threadId}\u0000`;
        const notifySegment = `\u0000${event.threadId}\u0000`;
        for (const key of deliveredKeys) {
          if (key.startsWith(childPrefix) || key.includes(notifySegment)) {
            deliveredKeys.delete(key);
          }
        }
        return;
      }

      if (event.type === "thread.unarchived") {
        yield* recoverCoordinatorTethers();
        yield* recoverOneShotWakes();
        return;
      }

      if (event.type !== "run.updated") return;
      if (!isTerminalRunStatus(event.payload.status)) return;
      if (!wakes.has(event.threadId) && !coordinatorTethers.has(event.threadId)) return;

      yield* childReactions.run(
        event.threadId,
        Effect.gen(function* () {
          const byNotify = wakes.get(event.threadId);
          const tether = coordinatorTethers.get(event.threadId);
          if ((byNotify === undefined || byNotify.size === 0) && tether === undefined) return;

          const child = yield* threads
            .getThreadRecords(
              event.threadId,
              byNotify === undefined ? [] : ["runs"],
              currentRunFilter,
            )
            .pipe(Effect.catchCause(() => Effect.undefined));
          if (child !== undefined) {
            if (child.thread.deletedAt !== null) {
              const removedOneShot = wakes.delete(event.threadId);
              const removedTether = coordinatorTethers.delete(event.threadId);
              if (removedOneShot || removedTether) yield* persist;
              return;
            }
          }

          let dirty = false;
          if (tether !== undefined) {
            const delivered = yield* deliverCoordinatorTether({
              childThread: child?.thread ?? null,
              tether,
              run: event.payload,
            });
            if (delivered) dirty = true;
          }

          if (child !== undefined && byNotify !== undefined) {
            // A later run can settle while this event waits for the per-child reaction.
            const latest = latestWakeRun(child.runs);
            const run =
              latest !== undefined &&
              isTerminalRunStatus(latest.status) &&
              runRanAfter(latest, event.payload)
                ? latest
                : event.payload;
            if (yield* deliverPendingWakes(child, run)) dirty = true;
          }

          if (dirty) {
            yield* persist;
          }
        }),
      );
    },
    (effect, event) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("handling completion wake domain event failed", {
            threadId: event.threadId,
            type: event.type,
            cause,
          }),
        ),
      ),
  );

  const recoverCoordinatorTethers = Effect.fn("CompletionWakeService.recoverCoordinatorTethers")(
    function* (onlyChild?: ThreadId) {
      let dirty = false;
      for (const childThreadId of onlyChild === undefined
        ? [...coordinatorTethers.keys()]
        : [onlyChild]) {
        const changed = yield* runChildReaction(
          childThreadId,
          Effect.gen(function* () {
            const tether = coordinatorTethers.get(childThreadId);
            if (tether === undefined) return false;
            const child = yield* threads
              .getThreadRecords(childThreadId, ["runs"], terminalRunFilter)
              .pipe(Effect.catchCause(() => Effect.undefined));
            if (child === undefined) return false;
            if (child.thread.deletedAt !== null) return coordinatorTethers.delete(childThreadId);
            if (
              tether.notifyProjectId === undefined &&
              tether.notifyThreadId !== undefined &&
              (yield* resolveTetherRecipientId(tether, child.thread.projectId)) === undefined
            ) {
              return coordinatorTethers.delete(childThreadId);
            }
            // Archived threads keep their tether so a restored thread still reports.
            if (child.thread.archivedAt !== null) return false;
            const seen = new Set(tether.deliveredRunIds);
            const lastSeenOrdinal = child.runs.reduce(
              (highest, run) => (seen.has(run.id) ? Math.max(highest, run.ordinal) : highest),
              -1,
            );
            const backlog = child.runs
              .filter((run) => run.ordinal > lastSeenOrdinal && isTerminalRunStatus(run.status))
              .toSorted((a, b) => a.ordinal - b.ordinal)
              .slice(-MAX_RECOVERED_RUNS_PER_TETHER);
            let recovered = false;
            for (const run of backlog) {
              const current = coordinatorTethers.get(childThreadId);
              if (current === undefined) break;
              if (
                !(yield* deliverCoordinatorTether({
                  childThread: child.thread,
                  tether: current,
                  run,
                }))
              )
                break;
              recovered = true;
            }
            return recovered;
          }),
        );
        if (changed) dirty = true;
      }
      for (const childThreadId of onlyChild === undefined ? [...coordinatorUntethers] : []) {
        const pruned = yield* runChildReaction(
          childThreadId,
          Effect.gen(function* () {
            const child = yield* threads
              .getThreadRecords(childThreadId, [])
              .pipe(Effect.catchCause(() => Effect.undefined));
            if (child === undefined || child.thread.deletedAt === null) return false;
            return coordinatorUntethers.delete(childThreadId);
          }),
        );
        if (pruned) dirty = true;
      }
      if (dirty) yield* persist;
    },
  );

  const start: CompletionWakeService["Service"]["start"] = Effect.fn("CompletionWakeService.start")(
    function* () {
      yield* forkParked(
        Effect.gen(function* () {
          // Consume events committed during recovery as well as subsequent live events.
          // The unbounded internal stream: a bounded RPC stream can drop under load.
          const afterSequence = yield* eventSink.latestSequence();
          yield* recoverCoordinatorTethers();
          yield* recoverOneShotWakes();
          yield* Stream.runForEach(eventSink.stream({ afterSequence }), ({ event }) =>
            handle(event),
          );
        }).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("completion wake event stream failed", { cause }),
          ),
        ),
      );
    },
  );

  return CompletionWakeService.of({
    registerWake,
    registerCoordinatorTether,
    withCoordinatorDirective,
    optOutCoordinatorTether,
    isWakePending,
    getTetherStatus,
    cancelWake,
    setCoordinatorWake,
    handle,
    start,
  });
});

export const layer = Layer.effect(CompletionWakeService, make);
