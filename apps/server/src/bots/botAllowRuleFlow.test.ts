import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import {
  BOT_ALLOWED_BY_RULE_REASON,
  type BotAllowRuleTarget,
  CommandId,
  EventId,
  MessageId,
  NodeId,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ExecutionNode,
  type OrchestrationV2ProviderRef,
  type OrchestrationV2ProviderSession,
  type OrchestrationV2RuntimeRequest,
  type OrchestrationV2TurnItem,
  ProjectId,
  type ProviderApprovalDecision,
  type ProviderApprovalOption,
  ProviderDriverKind,
  ProviderInstanceId,
  type ProviderRequestKind,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  RuntimeRequestId,
  ScheduledTaskId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as ProviderContinuationRequests from "@t3tools/provider-core/server/ProviderContinuationRequests";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import { ClaudeProviderCapabilities as ClaudeProviderCapabilitiesV2 } from "../orchestration-v2/Adapters/ClaudeAdapterSupport.ts";
import * as BackgroundCompactions from "../orchestration-v2/BackgroundCompactionService.ts";
import * as CheckpointRollbackService from "../orchestration-v2/CheckpointRollbackService.ts";
import * as CheckpointService from "../orchestration-v2/CheckpointService.ts";
import * as CommandPolicy from "../orchestration-v2/CommandPolicy.ts";
import * as CommandReceiptStore from "../orchestration-v2/CommandReceiptStore.ts";
import * as ContextHandoffService from "../orchestration-v2/ContextHandoffService.ts";
import { DispatchModeLimit } from "../orchestration-v2/DispatchModeLimit.ts";
import * as EffectOutbox from "../orchestration-v2/EffectOutbox.ts";
import * as EffectWorker from "../orchestration-v2/EffectWorker.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as EventStore from "../orchestration-v2/EventStore.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ProjectionMaintenance from "../orchestration-v2/ProjectionMaintenance.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ProviderRuntimeRecoveryService from "../orchestration-v2/ProviderRuntimeRecoveryService.ts";
import * as ProviderSessionManager from "../orchestration-v2/ProviderSessionManager.ts";
import * as ProviderSwitchService from "../orchestration-v2/ProviderSwitchService.ts";
import * as ProviderTurnControlService from "../orchestration-v2/ProviderTurnControlService.ts";
import * as ProviderTurnStartService from "../orchestration-v2/ProviderTurnStartService.ts";
import * as RunFinalizationService from "../orchestration-v2/RunFinalizationService.ts";
import * as RuntimePolicy from "../orchestration-v2/RuntimePolicy.ts";
import * as RuntimeRequestService from "../orchestration-v2/RuntimeRequestService.ts";
import * as ThreadForkService from "../orchestration-v2/ThreadForkService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ThreadTitleRegenerationService from "../orchestration-v2/ThreadTitleRegenerationService.ts";
import * as ThreadViewers from "../orchestration-v2/ThreadViewers.ts";
import * as TurnItemPositionStore from "../orchestration-v2/TurnItemPositionStore.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TaskFolderStore from "../workspace/TaskFolderStore.ts";
import * as BotActionGateReactor from "./BotActionGateReactor.ts";
import { BOT_HELD_APPROVAL_OPTIONS, BOT_PAY_BLOCKED_FEEDBACK } from "./botActionPolicy.ts";
import { clearBotAllowRules, listBotAllowRules, removeBotAllowRule } from "./BotAllowRules.ts";

const CLAUDE_DRIVER = ProviderDriverKind.make("claudeAgent");
const CLAUDE_INSTANCE = ProviderInstanceId.make("claudeAgent");
const BOT_A = ProjectId.make("project:bot-flow-a");
const BOT_B = ProjectId.make("project:bot-flow-b");
const DEFAULT_PROVIDER_OPTIONS: ReadonlyArray<ProviderApprovalOption> = [
  { decision: "decline", label: "Decline" },
  { decision: "accept", label: "Approve once" },
  { decision: "acceptForSession", label: "Allow for session" },
  { decision: "acceptAlways", label: "Always allow" },
];

interface RecordedProviderResponse {
  readonly requestId: RuntimeRequestId;
  readonly decision?: ProviderApprovalDecision;
  readonly feedback?: string;
}

interface FlowRuntimeInput {
  readonly cwd: string;
  readonly stateDir: string;
  readonly dbPath: string | null;
  readonly liveSessionsRef: Ref.Ref<ReadonlyMap<ProviderSessionId, OrchestrationV2ProviderSession>>;
  readonly providerResponsesRef: Ref.Ref<ReadonlyArray<RecordedProviderResponse>>;
}

interface SeededBotThread {
  readonly projectId: ProjectId;
  readonly threadId: ThreadId;
  readonly sessionId: ProviderSessionId;
  readonly runId: RunId;
  readonly providerThreadId: ProviderThreadId;
  readonly providerTurnId: ProviderTurnId;
  readonly rootNodeId: NodeId;
}

type ApprovalSibling =
  | { readonly type: "dynamic_tool"; readonly toolName: string; readonly input: unknown }
  | { readonly type: "command_execution"; readonly input: string }
  | {
      readonly type: "file_change";
      readonly changes: ReadonlyArray<{ readonly path: string; readonly operation: string }>;
    };

const makeLiveSessionRuntime = (
  session: OrchestrationV2ProviderSession,
  providerResponsesRef: Ref.Ref<ReadonlyArray<RecordedProviderResponse>>,
): ProviderAdapter.ProviderAdapterSessionRuntime => ({
  instanceId: session.providerInstanceId,
  driver: session.driver,
  providerSessionId: session.id,
  providerSession: session,
  events: Stream.empty,
  ensureThread: () => Effect.die("unused ensureThread"),
  resumeThread: () => Effect.die("unused resumeThread"),
  startTurn: () => Effect.die("unused startTurn"),
  steerTurn: () => Effect.die("unused steerTurn"),
  interruptTurn: () => Effect.die("unused interruptTurn"),
  readThreadSnapshot: () => Effect.die("unused readThreadSnapshot"),
  rollbackThread: () => Effect.die("unused rollbackThread"),
  forkThread: () => Effect.die("unused forkThread"),
  respondToRuntimeRequest: (req) =>
    Ref.update(providerResponsesRef, (list) => [
      ...list,
      {
        requestId: req.requestId,
        ...(req.decision === undefined ? {} : { decision: req.decision }),
        ...(req.feedback === undefined ? {} : { feedback: req.feedback }),
      },
    ]),
});

const makeSharedInput = Effect.fn("BotAllowRuleFlow.makeSharedInput")(function* (
  prefix: string,
  persistentDb: boolean,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const tempDir = yield* fs.makeTempDirectoryScoped({ prefix });
  const stateDir = path.join(tempDir, "state");
  return {
    tempDir,
    input: {
      cwd: tempDir,
      stateDir,
      dbPath: persistentDb ? path.join(stateDir, "statev2.sqlite") : null,
      liveSessionsRef: yield* Ref.make<
        ReadonlyMap<ProviderSessionId, OrchestrationV2ProviderSession>
      >(new Map()),
      providerResponsesRef: yield* Ref.make<ReadonlyArray<RecordedProviderResponse>>([]),
    } satisfies FlowRuntimeInput,
  };
});

const makeFlowRuntime = Effect.fn("BotAllowRuleFlow.makeRuntime")(function* (
  input: FlowRuntimeInput,
) {
  const layerNode = Layer.mergeAll(NodeServices.layer, NodeCrypto.layer);
  const layerConfig = ServerConfig.layerTest(input.cwd, input.stateDir).pipe(
    Layer.provide(NodeServices.layer),
  );
  const layerDatabase = (
    input.dbPath === null
      ? Layer.fresh(SqlitePersistence.layerMemory)
      : SqlitePersistence.layerFromPath(input.dbPath)
  ).pipe(Layer.provide(NodeServices.layer));

  const layerSettings = ServerSettings.layer.pipe(
    Layer.provide(ServerSecretStore.layer),
    Layer.provide(ManagedPolicy.layerTest()),
    Layer.provide(layerDatabase),
    Layer.provide(layerConfig),
    Layer.provide(layerNode),
  );
  const layerStores = Layer.mergeAll(
    EventStore.layer,
    ProjectionStore.layer,
    ProjectStore.layer,
    CommandReceiptStore.layer,
    EffectOutbox.layer,
    TurnItemPositionStore.layer,
  ).pipe(Layer.provide(layerDatabase));
  const layerEventSink = EventSink.layerFromStores.pipe(
    Layer.provide(Layer.mergeAll(layerStores, layerDatabase, ThreadViewers.layer)),
  );
  const layerProviderSessions = Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({
    get: (sessionId) =>
      Ref.get(input.liveSessionsRef).pipe(
        Effect.map((sessions) =>
          Option.map(Option.fromNullishOr(sessions.get(sessionId)), (session) =>
            makeLiveSessionRuntime(session, input.providerResponsesRef),
          ),
        ),
      ),
  });
  const layerOrchestrator = Orchestrator.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(CheckpointService.CheckpointServiceV2)({}),
        CommandPolicy.layer,
        BackgroundCompactions.layer,
        ContextHandoffService.layer.pipe(Layer.provide(IdAllocator.layer)),
        layerStores,
        layerEventSink,
        IdAllocator.layer,
        Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({}),
        ProviderContinuationRequests.layer,
        Layer.mock(RuntimePolicy.RuntimePolicyV2)({}),
        layerProviderSessions,
        Layer.mock(ProviderSwitchService.ProviderSwitchServiceV2)({}),
        layerSettings,
        TaskFolderStore.layer.pipe(Layer.provide(layerDatabase)),
        ThreadForkService.layer,
      ),
    ),
    Layer.provide(layerNode),
  );
  const layerRuntimeRequests = RuntimeRequestService.layer.pipe(
    Layer.provide(Layer.mergeAll(layerStores, layerProviderSessions, layerSettings)),
  );
  const layerThreadManagement = Layer.unwrap(
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      return Layer.mock(ThreadManagementService.ThreadManagementService)({
        dispatch: orchestrator.dispatch,
        getThreadRecords: orchestrator.getThreadRecords,
        getThreadProjection: orchestrator.getThreadProjection,
        recoverDelegatedTask: orchestrator.recoverDelegatedTask,
        cancelDelegatedTask: orchestrator.cancelDelegatedTask,
        delegatedTaskResultPending: orchestrator.delegatedTaskResultPending,
        streamStoredEventsFrom: orchestrator.streamStoredEventsFrom,
      });
    }),
  ).pipe(Layer.provide(layerOrchestrator));
  const layerEffectExecutor = EffectWorker.layerExecutor.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(RunFinalizationService.RunFinalizationService)({}),
        Layer.mock(CheckpointRollbackService.CheckpointRollbackServiceV2)({}),
        layerProviderSessions,
        Layer.mock(ProviderTurnControlService.ProviderTurnControlServiceV2)({}),
        Layer.mock(ProviderTurnStartService.ProviderTurnStartServiceV2)({}),
        layerRuntimeRequests,
        Layer.mock(ThreadTitleRegenerationService.ThreadTitleRegenerationService)({}),
        layerThreadManagement,
        layerStores,
        ProjectionMaintenance.layer.pipe(Layer.provide(layerDatabase)),
        layerSettings,
      ),
    ),
    Layer.provide(layerNode),
  );
  const layerEffectWorker = EffectWorker.layer.pipe(
    Layer.provide(Layer.merge(layerStores, layerEffectExecutor)),
  );
  const layerBotGate = BotActionGateReactor.layer.pipe(
    Layer.provide(Layer.mergeAll(layerOrchestrator, layerStores, layerEventSink, layerSettings)),
    Layer.provide(layerNode),
  );

  const ctx = yield* Layer.build(
    Layer.mergeAll(
      layerSettings,
      layerStores,
      layerEventSink,
      layerOrchestrator,
      layerRuntimeRequests,
      layerEffectWorker,
      layerBotGate,
      ProviderRuntimeRecoveryService.layer.pipe(
        Layer.provide(
          Layer.mergeAll(layerSettings, layerStores, layerEventSink, IdAllocator.layer),
        ),
        Layer.provide(layerNode),
      ),
    ),
  );
  const settings = yield* ServerSettings.ServerSettingsService.pipe(Effect.provide(ctx));
  yield* settings.start;

  return {
    settings,
    orchestrator: yield* Orchestrator.OrchestratorV2.pipe(Effect.provide(ctx)),
    projections: yield* ProjectionStore.ProjectionStoreV2.pipe(Effect.provide(ctx)),
    projects: yield* ProjectStore.ProjectStoreV2.pipe(Effect.provide(ctx)),
    outbox: yield* EffectOutbox.EffectOutboxV2.pipe(Effect.provide(ctx)),
    eventSink: yield* EventSink.EventSinkV2.pipe(Effect.provide(ctx)),
    runtimeRequests: yield* RuntimeRequestService.RuntimeRequestServiceV2.pipe(Effect.provide(ctx)),
    effectWorker: yield* EffectWorker.OrchestrationEffectWorkerV2.pipe(Effect.provide(ctx)),
    botGate: yield* BotActionGateReactor.BotActionGateReactor.pipe(Effect.provide(ctx)),
    recovery: yield* ProviderRuntimeRecoveryService.ProviderRuntimeRecoveryService.pipe(
      Effect.provide(ctx),
    ),
    liveSessionsRef: input.liveSessionsRef,
  };
});

type FlowRuntime = Effect.Success<ReturnType<typeof makeFlowRuntime>>;

const withFlowRuntime = <A, E, R>(
  input: FlowRuntimeInput,
  use: (rt: FlowRuntime) => Effect.Effect<A, E, R>,
) =>
  Effect.scoped(
    Effect.gen(function* () {
      return yield* use(yield* makeFlowRuntime(input));
    }),
  );

const rulesFor = (rt: FlowRuntime, projectId: ProjectId) =>
  listBotAllowRules(projectId).pipe(
    Effect.provideService(ServerSettings.ServerSettingsService, rt.settings),
  );

const respond = (
  rt: FlowRuntime,
  threadId: ThreadId,
  requestId: RuntimeRequestId,
  decision: ProviderApprovalDecision,
  commandId: string,
) =>
  rt.orchestrator.dispatch({
    type: "runtime-request.respond",
    commandId: CommandId.make(commandId),
    threadId,
    requestId,
    decision,
  });

const makeNode = (input: {
  readonly id: NodeId;
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly parentNodeId: NodeId | null;
  readonly rootNodeId: NodeId;
  readonly kind: OrchestrationV2ExecutionNode["kind"];
  readonly status: OrchestrationV2ExecutionNode["status"];
  readonly countsForRun: boolean;
  readonly providerThreadId: ProviderThreadId;
  readonly providerTurnId: ProviderTurnId;
  readonly nativeItemRef: OrchestrationV2ProviderRef | null;
  readonly runtimeRequestId: RuntimeRequestId | null;
  readonly now: DateTime.Utc;
}): OrchestrationV2ExecutionNode => ({
  id: input.id,
  threadId: input.threadId,
  runId: input.runId,
  parentNodeId: input.parentNodeId,
  rootNodeId: input.rootNodeId,
  kind: input.kind,
  status: input.status,
  countsForRun: input.countsForRun,
  providerThreadId: input.providerThreadId,
  providerTurnId: input.providerTurnId,
  nativeItemRef: input.nativeItemRef,
  runtimeRequestId: input.runtimeRequestId,
  checkpointScopeId: null,
  startedAt: input.now,
  completedAt: null,
});

const seedBotThread = Effect.fn("BotAllowRuleFlow.seedBotThread")(function* (
  rt: FlowRuntime,
  input: {
    readonly projectId: ProjectId;
    readonly suffix: string;
    readonly workspaceRoot: string;
    readonly sessionCwd: string;
    readonly startedRuntimeMode?: "approval-required" | "full-access";
    readonly trigger?: "scheduled" | "webhook" | "manual";
  },
) {
  const now = yield* DateTime.now;
  const nowIso = DateTime.formatIso(now);
  const threadId = ThreadId.make(`thread:bot-flow:${input.suffix}`);
  const sessionId = ProviderSessionId.make(`psess:bot-flow:${input.suffix}`);
  const runId = RunId.make(`run:bot-flow:${input.suffix}`);
  const userMessageId =
    input.trigger === undefined
      ? MessageId.make(`msg:${runId}`)
      : input.trigger === "webhook"
        ? MessageId.make(`scheduled-task-message:fixture-task:webhook:${input.suffix}:manual`)
        : MessageId.make(`scheduled-task-message:fixture-task:${input.suffix}:${input.trigger}`);
  const providerThreadId = ProviderThreadId.make(`pth:bot-flow:${input.suffix}`);
  const providerTurnId = ProviderTurnId.make(`pturn:bot-flow:${input.suffix}`);
  const rootNodeId = NodeId.make(`node:root:${input.suffix}`);
  const attemptId = RunAttemptId.make(`att:${runId}`);
  const runtimeMode = input.startedRuntimeMode ?? "approval-required";

  yield* rt.projects.apply({
    type: "project.created",
    sequence: 1,
    eventId: EventId.make(`ev:proj:${input.projectId}:${input.suffix}`),
    aggregateKind: "project",
    aggregateId: input.projectId,
    occurredAt: nowIso,
    commandId: null,
    causationEventId: null,
    correlationId: null,
    metadata: {},
    payload: {
      projectId: input.projectId,
      title: `Bot ${input.projectId}`,
      workspaceRoot: input.workspaceRoot,
      defaultModelSelection: null,
      scripts: [],
      createdAt: nowIso,
      updatedAt: nowIso,
    },
  });

  yield* rt.orchestrator.dispatch({
    type: "thread.create",
    commandId: CommandId.make(`cmd:thread:${threadId}`),
    threadId,
    projectId: input.projectId,
    title: "Bot Flow Thread",
    modelSelection: { instanceId: CLAUDE_INSTANCE, model: "claude-sonnet-4-6" },
    runtimeMode,
    interactionMode: "default",
    branch: null,
    worktreePath: input.workspaceRoot,
    createdBy: "user",
    creationSource: "server",
  });

  const session: OrchestrationV2ProviderSession = {
    id: sessionId,
    driver: CLAUDE_DRIVER,
    providerInstanceId: CLAUDE_INSTANCE,
    status: "waiting",
    cwd: input.sessionCwd,
    model: "claude-sonnet-4-6",
    capabilities: ClaudeProviderCapabilitiesV2,
    extensionStatuses: [],
    createdAt: now,
    updatedAt: now,
    lastError: null,
  };
  yield* Ref.update(rt.liveSessionsRef, (current) => new Map(current).set(sessionId, session));

  yield* rt.eventSink.write({
    events: [
      {
        id: EventId.make(`ev:sess:${threadId}`),
        type: "provider-session.attached",
        threadId,
        occurredAt: now,
        payload: session,
      },
      {
        id: EventId.make(`ev:run:${runId}`),
        type: "run.updated",
        threadId,
        runId,
        occurredAt: now,
        payload: {
          id: runId,
          threadId,
          ordinal: 1,
          providerInstanceId: CLAUDE_INSTANCE,
          modelSelection: { instanceId: CLAUDE_INSTANCE, model: "claude-sonnet-4-6" },
          providerThreadId,
          userMessageId,
          rootNodeId,
          activeAttemptId: attemptId,
          status: "running",
          requestedAt: now,
          startedAt: now,
          completedAt: null,
          checkpointId: null,
          contextHandoffId: null,
        },
      },
      {
        id: EventId.make(`ev:msg:${runId}`),
        type: "message.updated",
        threadId,
        runId,
        occurredAt: now,
        payload: {
          id: userMessageId,
          threadId,
          runId,
          nodeId: null,
          role: "user",
          text: "Send the update",
          attachments: [],
          streaming: false,
          createdAt: now,
          updatedAt: now,
          createdBy: "user",
          creationSource: "server",
          ...(input.trigger === undefined
            ? {}
            : { scheduledTaskId: ScheduledTaskId.make("fixture-task") }),
        },
      },
      {
        id: EventId.make(`ev:att:${attemptId}`),
        type: "run-attempt.updated",
        threadId,
        runId,
        occurredAt: now,
        payload: {
          id: attemptId,
          runId,
          attemptOrdinal: 1,
          rootNodeId,
          providerInstanceId: CLAUDE_INSTANCE,
          providerThreadId,
          providerTurnId,
          reason: "initial",
          status: "running",
          startedAt: now,
          completedAt: null,
          startedModes: { runtimeMode, interactionMode: "default" },
        },
      },
      {
        id: EventId.make(`ev:root:${rootNodeId}`),
        type: "node.updated",
        threadId,
        runId,
        nodeId: rootNodeId,
        occurredAt: now,
        payload: makeNode({
          id: rootNodeId,
          threadId,
          runId,
          parentNodeId: null,
          rootNodeId,
          kind: "root_turn",
          status: "running",
          countsForRun: true,
          providerThreadId,
          providerTurnId,
          nativeItemRef: null,
          runtimeRequestId: null,
          now,
        }),
      },
    ],
  });

  return {
    projectId: input.projectId,
    threadId,
    sessionId,
    runId,
    providerThreadId,
    providerTurnId,
    rootNodeId,
  } satisfies SeededBotThread;
});

const emitPendingApproval = Effect.fn("BotAllowRuleFlow.emitPendingApproval")(function* (
  rt: FlowRuntime,
  botThread: SeededBotThread,
  input: {
    readonly requestId: RuntimeRequestId;
    readonly requestKind: ProviderRequestKind;
    readonly prompt?: string;
    readonly initialOptions?: ReadonlyArray<ProviderApprovalOption>;
    readonly sibling?: ApprovalSibling;
  },
) {
  const now = yield* DateTime.now;
  const toolNodeId = NodeId.make(`node:tool:${input.requestId}`);
  const approvalNodeId = NodeId.make(`node:approval:${input.requestId}`);
  const nativeRef: OrchestrationV2ProviderRef = {
    driver: CLAUDE_DRIVER,
    nativeId: `tc:${input.requestId}`,
    strength: "strong",
  };
  const baseItem = (
    id: TurnItemId,
    nodeId: NodeId,
    ordinal: number,
    status: "running" | "waiting",
  ) => ({
    id,
    threadId: botThread.threadId,
    runId: botThread.runId,
    nodeId,
    providerThreadId: botThread.providerThreadId,
    providerTurnId: botThread.providerTurnId,
    nativeItemRef: nativeRef,
    parentItemId: null,
    ordinal,
    status,
    title: null,
    startedAt: now,
    completedAt: null,
    updatedAt: now,
  });

  const events: Array<OrchestrationV2DomainEvent> = [];
  if (input.sibling !== undefined) {
    const siblingBase = baseItem(
      TurnItemId.make(`item:sibling:${input.requestId}`),
      toolNodeId,
      1,
      "running",
    );
    const siblingItem: OrchestrationV2TurnItem =
      input.sibling.type === "dynamic_tool"
        ? {
            ...siblingBase,
            type: "dynamic_tool",
            toolName: input.sibling.toolName,
            input: input.sibling.input,
          }
        : input.sibling.type === "command_execution"
          ? { ...siblingBase, type: "command_execution", input: input.sibling.input }
          : {
              ...siblingBase,
              type: "file_change",
              fileName: input.sibling.changes[0]?.path ?? "file",
              changes: input.sibling.changes.map((c) => ({ path: c.path, operation: c.operation })),
            };
    events.push(
      {
        id: EventId.make(`ev:tool-node:${input.requestId}`),
        type: "node.updated",
        threadId: botThread.threadId,
        runId: botThread.runId,
        nodeId: toolNodeId,
        occurredAt: now,
        payload: makeNode({
          id: toolNodeId,
          threadId: botThread.threadId,
          runId: botThread.runId,
          parentNodeId: botThread.rootNodeId,
          rootNodeId: botThread.rootNodeId,
          kind: "tool_call",
          status: "running",
          countsForRun: false,
          providerThreadId: botThread.providerThreadId,
          providerTurnId: botThread.providerTurnId,
          nativeItemRef: nativeRef,
          runtimeRequestId: null,
          now,
        }),
      },
      {
        id: EventId.make(`ev:sibling:${input.requestId}`),
        type: "turn-item.updated",
        threadId: botThread.threadId,
        runId: botThread.runId,
        nodeId: toolNodeId,
        occurredAt: now,
        payload: siblingItem,
      },
    );
  }

  const requestEvent: OrchestrationV2DomainEvent = {
    id: EventId.make(`ev:req:${input.requestId}`),
    type: "runtime-request.updated",
    threadId: botThread.threadId,
    runId: botThread.runId,
    nodeId: approvalNodeId,
    occurredAt: now,
    payload: {
      id: input.requestId,
      nodeId: approvalNodeId,
      providerTurnId: botThread.providerTurnId,
      nativeRequestRef: nativeRef,
      kind: input.requestKind,
      status: "pending",
      responseCapability: {
        type: "live",
        providerSessionId: botThread.sessionId,
        supportsFeedback: true,
      },
      createdAt: now,
      resolvedAt: null,
    } satisfies OrchestrationV2RuntimeRequest,
  };

  events.push(
    {
      id: EventId.make(`ev:anode:${input.requestId}`),
      type: "node.updated",
      threadId: botThread.threadId,
      runId: botThread.runId,
      nodeId: approvalNodeId,
      occurredAt: now,
      payload: makeNode({
        id: approvalNodeId,
        threadId: botThread.threadId,
        runId: botThread.runId,
        parentNodeId: input.sibling === undefined ? botThread.rootNodeId : toolNodeId,
        rootNodeId: botThread.rootNodeId,
        kind: "approval_request",
        status: "waiting",
        countsForRun: false,
        providerThreadId: botThread.providerThreadId,
        providerTurnId: botThread.providerTurnId,
        nativeItemRef: nativeRef,
        runtimeRequestId: input.requestId,
        now,
      }),
    },
    requestEvent,
    {
      id: EventId.make(`ev:aitem:${input.requestId}`),
      type: "turn-item.updated",
      threadId: botThread.threadId,
      runId: botThread.runId,
      nodeId: approvalNodeId,
      occurredAt: now,
      payload: {
        ...baseItem(
          TurnItemId.make(`item:approval:${input.requestId}`),
          approvalNodeId,
          2,
          "waiting",
        ),
        type: "approval_request",
        requestId: input.requestId,
        requestKind: input.requestKind,
        ...(input.prompt === undefined ? {} : { prompt: input.prompt }),
        options: [...(input.initialOptions ?? DEFAULT_PROVIDER_OPTIONS)],
      },
    },
  );

  yield* rt.eventSink.write({ events });
  return requestEvent;
});

const emitAndGate = (
  rt: FlowRuntime,
  botThread: SeededBotThread,
  input: Parameters<typeof emitPendingApproval>[2],
) => emitPendingApproval(rt, botThread, input).pipe(Effect.flatMap(rt.botGate.handle));

describe("bot allow rules vertical server flow", () => {
  it.effect("keeps concrete background approvals pending and declines only matching repeats", () =>
    Effect.gen(function* () {
      yield* TestClock.setTime(Date.parse("2026-11-27T12:00:00.000Z"));
      const { tempDir, input: shared } = yield* makeSharedInput("t3-bot-waiting-", true);
      const seed = (
        rt: FlowRuntime,
        suffix: string,
        trigger: "scheduled" | "webhook" | "manual" = "scheduled",
        projectId = BOT_A,
      ) =>
        seedBotThread(rt, {
          projectId,
          suffix,
          trigger,
          workspaceRoot: tempDir,
          sessionCwd: tempDir,
        });
      const receipt = (
        rt: FlowRuntime,
        thread: SeededBotThread,
        name: string,
        sibling?: ApprovalSibling,
      ) =>
        emitAndGate(rt, thread, {
          requestId: RuntimeRequestId.make(name),
          requestKind: "permission",
          ...(sibling === undefined ? {} : { sibling }),
        });
      const send = (
        channel = "#updates",
        text = "Daily digest",
        toolName = "mcp__slack__send_message",
      ) => ({
        type: "dynamic_tool" as const,
        toolName,
        input: { channel, text },
      });
      const first = RuntimeRequestId.make("req:waiting:first");
      const original = yield* withFlowRuntime(shared, (rt) =>
        Effect.gen(function* () {
          yield* rt.settings.updateSettings({
            botsEnabled: true,
            projectSettingsOverrides: { [BOT_A]: { bot: {} }, [BOT_B]: { bot: {} } },
          });
          const scheduled = yield* seed(rt, "first");
          yield* receipt(rt, scheduled, first, send());
          const held = yield* rt.projections.getRuntimeResponseContext(scheduled.threadId, first);
          expect(held.item).toMatchObject({
            botBackgroundApproval: { action: { itemId: TurnItemId.make(`item:sibling:${first}`) } },
            status: "waiting",
          });

          const variants = [
            { name: "other-recipient", action: send("#other") },
            { name: "other-text", action: send("#updates", "Updated digest") },
            {
              name: "other-tool",
              action: send("#updates", "Daily digest", "mcp__other__send_message"),
            },
            { name: "opaque-one" },
            { name: "opaque-two" },
            { name: "manual", trigger: "manual", action: send() },
            { name: "other-bot", projectId: BOT_B, action: send() },
          ] as const;
          for (const variant of variants) {
            const thread = yield* seed(
              rt,
              variant.name,
              "trigger" in variant ? variant.trigger : undefined,
              "projectId" in variant ? variant.projectId : undefined,
            );
            yield* receipt(
              rt,
              thread,
              variant.name,
              "action" in variant ? variant.action : undefined,
            );
            const context = yield* rt.projections.getRuntimeResponseContext(
              thread.threadId,
              RuntimeRequestId.make(variant.name),
            );
            expect(context.request?.status).toBe("pending");
            if (variant.name === "manual") {
              expect(context.item).not.toHaveProperty("botBackgroundApproval");
            }
          }

          const schedules = yield* Effect.all([
            seed(rt, "repeat-schedule"),
            seed(rt, "repeat-hook", "webhook"),
          ]);
          yield* rt.botGate.start();
          yield* Effect.all(
            schedules.map((thread, index) => receipt(rt, thread, `repeat-${index}`, send())),
            { concurrency: 2 },
          );
          yield* TestClock.adjust("45 minutes");
          expect(
            yield* rt.projections.getRuntimeResponseContext(scheduled.threadId, first),
          ).toEqual(held);
          yield* rt.effectWorker.drain();
          expect(yield* Ref.get(shared.providerResponsesRef)).toEqual(
            expect.arrayContaining([
              { requestId: "repeat-0", decision: "decline" },
              { requestId: "repeat-1", decision: "decline" },
            ]),
          );
          expect(yield* Ref.get(shared.providerResponsesRef)).toHaveLength(2);
          return { held, threadId: scheduled.threadId };
        }),
      );

      // Reopen the stores and reactor with the fixture callback still live.
      const lost = yield* withFlowRuntime(shared, (rt) =>
        Effect.gen(function* () {
          const duplicate = yield* seed(rt, "repeat-after-reopen");
          yield* receipt(rt, duplicate, "repeat-after-reopen", send());
          expect(yield* rt.projections.getRuntimeResponseContext(original.threadId, first)).toEqual(
            original.held,
          );
          yield* respond(rt, original.threadId, first, "accept", "cmd:approve-original-once");
          yield* rt.effectWorker.drain();
          const responses = yield* Ref.get(shared.providerResponsesRef);
          expect(responses.filter((response) => response.decision === "accept")).toEqual([
            { requestId: first, decision: "accept" },
          ]);
          expect(responses).toContainEqual({
            requestId: "repeat-after-reopen",
            decision: "decline",
          });
          expect(responses).toHaveLength(4);

          const fresh = yield* seed(rt, "fresh-after-approval");
          yield* receipt(rt, fresh, "fresh-after-approval", send());
          return fresh;
        }),
      );
      yield* Ref.set(shared.liveSessionsRef, new Map());
      yield* withFlowRuntime(shared, (rt) =>
        Effect.gen(function* () {
          yield* rt.recovery.reconcile("startup");
          const lostRequest = RuntimeRequestId.make("fresh-after-approval");
          expect(yield* rt.projections.getRuntimeRequest(lost.threadId, lostRequest)).toMatchObject(
            {
              status: "expired",
              responseCapability: { type: "not_resumable" },
            },
          );
          expect(
            Exit.isFailure(
              yield* Effect.exit(
                respond(rt, lost.threadId, lostRequest, "accept", "cmd:approve-lost"),
              ),
            ),
          ).toBe(true);
          expect(yield* Ref.get(shared.providerResponsesRef)).toHaveLength(4);
        }),
      );
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  it.effect(
    "mints a T3 rule from a held card, translates acceptAlways to approve-once, auto-approves next matching request with 'Allowed by your rule' and lastUsedAt, survives restart, and isolates other targets/bots",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse("2026-11-27T12:00:00.000Z"));
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const { tempDir, input: shared } = yield* makeSharedInput("t3-bot-flow-main-", true);
        const botADir = path.join(tempDir, "bot-a");
        const botBDir = path.join(tempDir, "bot-b");
        yield* fs.makeDirectory(botADir, { recursive: true });
        yield* fs.makeDirectory(botBDir, { recursive: true });

        const expectedTarget: BotAllowRuleTarget = {
          kind: "tool_send",
          toolName: "mcp__slack__send_message",
          recipientScope: "exact",
          recipient: "#team-updates",
        };
        const slackSend = (channel: string, text: string): ApprovalSibling => ({
          type: "dynamic_tool",
          toolName: "mcp__slack__send_message",
          input: { channel, text },
        });

        let botThreadA!: SeededBotThread;
        let grantedRuleId!: NonNullable<
          Effect.Success<ReturnType<typeof listBotAllowRules>>[number]
        >["id"];
        let grantRequest:
          | Extract<EffectOutbox.OrchestrationEffectRequestV2, { type: "bot-allow-rule.grant" }>
          | undefined;

        // Boot 1: hold -> acceptAlways -> auto-approve matching -> isolate other targets & bots.
        yield* withFlowRuntime(shared, (rt1) =>
          Effect.gen(function* () {
            yield* rt1.settings.updateSettings({
              botsEnabled: true,
              projectSettingsOverrides: { [BOT_A]: { bot: {} }, [BOT_B]: { bot: {} } },
            });
            botThreadA = yield* seedBotThread(rt1, {
              projectId: BOT_A,
              suffix: "a-1",
              workspaceRoot: botADir,
              sessionCwd: botADir,
            });
            const botThreadB = yield* seedBotThread(rt1, {
              projectId: BOT_B,
              suffix: "b-1",
              workspaceRoot: botBDir,
              sessionCwd: botBDir,
            });

            // 1. First request on Bot A is held pending with exact Always allow option.
            const req1 = RuntimeRequestId.make("req:a-1");
            yield* emitAndGate(rt1, botThreadA, {
              requestId: req1,
              requestKind: "permission",
              prompt: "Post update to #team-updates",
              sibling: slackSend("#team-updates", "Daily digest"),
            });
            const held1 = (yield* rt1.projections.getRuntimeResponseContext(
              botThreadA.threadId,
              req1,
            )).item;
            expect(held1?.type).toBe("approval_request");
            if (held1?.type === "approval_request") {
              expect(held1.botAllowRuleTarget).toEqual(expectedTarget);
              expect(held1.options?.at(-1)).toEqual({
                decision: "acceptAlways",
                label: "Always allow mcp__slack__send_message to #team-updates",
              });
            }

            // 2. acceptAlways drains committed effects: provider sees approve-once, rule is persisted.
            const grantCommandId = CommandId.make("cmd:accept-always-1");
            yield* respond(rt1, botThreadA.threadId, req1, "acceptAlways", grantCommandId);
            expect(yield* rt1.effectWorker.drain()).toBeGreaterThanOrEqual(1);

            const grantEffects = yield* rt1.outbox.listByCommandId(grantCommandId);
            const grantEffect = grantEffects.find(
              (entry) => entry.request.type === "bot-allow-rule.grant",
            );
            expect(grantEffect?.status).toBe("succeeded");
            const originalGrant = grantEffect?.request;
            if (originalGrant?.type === "bot-allow-rule.grant") grantRequest = originalGrant;
            expect(grantRequest?.type).toBe("bot-allow-rule.grant");
            const respondEffect = grantEffects.find(
              (entry) => entry.request.type === "runtime-request.respond",
            );
            expect(respondEffect?.status).toBe("succeeded");
            expect(respondEffect?.request).toMatchObject({
              type: "runtime-request.respond",
              requestId: req1,
              decision: "accept",
            });
            expect(yield* Ref.get(shared.providerResponsesRef)).toEqual([
              { requestId: req1, decision: "accept" },
            ]);

            const rulesAfterGrant = yield* rulesFor(rt1, BOT_A);
            expect(rulesAfterGrant).toHaveLength(1);
            expect(rulesAfterGrant[0]?.target).toEqual(expectedTarget);
            expect(rulesAfterGrant[0]?.lastUsedAt).toBeUndefined();
            grantedRuleId = rulesAfterGrant[0]!.id;

            // 3. Next matching request on Bot A auto-approves once with durable audit and lastUsedAt.
            yield* TestClock.adjust("2 minutes");
            const req2 = RuntimeRequestId.make("req:a-2");
            yield* emitAndGate(rt1, botThreadA, {
              requestId: req2,
              requestKind: "permission",
              prompt: "Post another update to #team-updates",
              sibling: slackSend("#team-updates", "Second update"),
            });
            expect(yield* rt1.effectWorker.drain()).toBeGreaterThanOrEqual(1);

            expect(yield* Ref.get(shared.providerResponsesRef)).toEqual([
              { requestId: req1, decision: "accept" },
              { requestId: req2, decision: "accept" },
            ]);
            const ctx2 = yield* rt1.projections.getRuntimeResponseContext(
              botThreadA.threadId,
              req2,
            );
            expect(ctx2.request?.status).toBe("resolved");
            expect(ctx2.request?.decision).toBe("accept");
            expect(ctx2.item?.type).toBe("approval_request");
            if (ctx2.item?.type === "approval_request") {
              expect(ctx2.item.status).toBe("completed");
              expect(ctx2.item.reason).toBe(BOT_ALLOWED_BY_RULE_REASON);
              expect(ctx2.item.botAllowRuleId).toBe(grantedRuleId);
            }
            expect((yield* rulesFor(rt1, BOT_A))[0]?.lastUsedAt).toBe("2026-11-27T12:02:00.000Z");

            // 4. Different target on Bot A and same target on Bot B still ask.
            const reqDiffTarget = RuntimeRequestId.make("req:a-diff");
            yield* emitAndGate(rt1, botThreadA, {
              requestId: reqDiffTarget,
              requestKind: "permission",
              sibling: slackSend("#general", "Different channel"),
            });
            expect(
              (yield* rt1.projections.getRuntimeResponseContext(botThreadA.threadId, reqDiffTarget))
                .request?.status,
            ).toBe("pending");

            const reqOtherBot = RuntimeRequestId.make("req:b-1");
            yield* emitAndGate(rt1, botThreadB, {
              requestId: reqOtherBot,
              requestKind: "permission",
              sibling: slackSend("#team-updates", "Other bot"),
            });
            expect(
              (yield* rt1.projections.getRuntimeResponseContext(botThreadB.threadId, reqOtherBot))
                .request?.status,
            ).toBe("pending");
            expect(yield* rt1.effectWorker.drain()).toBe(0);
          }),
        );

        // Boot 2 (restart on same disk settings.json + SQLite): rule persists, updates lastUsedAt, then is revoked.
        yield* TestClock.adjust("5 minutes");
        yield* withFlowRuntime(shared, (rt2) =>
          Effect.gen(function* () {
            const reqAfterRestart = RuntimeRequestId.make("req:a-3");
            yield* emitAndGate(rt2, botThreadA, {
              requestId: reqAfterRestart,
              requestKind: "permission",
              sibling: slackSend("#team-updates", "After restart"),
            });
            expect(yield* rt2.effectWorker.drain()).toBeGreaterThanOrEqual(1);

            const ctxAfterRestart = yield* rt2.projections.getRuntimeResponseContext(
              botThreadA.threadId,
              reqAfterRestart,
            );
            expect(ctxAfterRestart.request?.status).toBe("resolved");
            if (ctxAfterRestart.item?.type === "approval_request") {
              expect(ctxAfterRestart.item.reason).toBe(BOT_ALLOWED_BY_RULE_REASON);
              expect(ctxAfterRestart.item.botAllowRuleId).toBe(grantedRuleId);
            }
            expect((yield* rulesFor(rt2, BOT_A))[0]?.lastUsedAt).toBe("2026-11-27T12:07:00.000Z");

            yield* removeBotAllowRule({ projectId: BOT_A, ruleId: grantedRuleId }).pipe(
              Effect.provideService(ServerSettings.ServerSettingsService, rt2.settings),
            );
            if (grantRequest?.type !== "bot-allow-rule.grant") {
              return yield* Effect.die("Missing original grant effect");
            }
            yield* rt2.outbox.enqueue([
              {
                id: "effect:replayed-grant",
                commandId: CommandId.make("cmd:replayed-grant"),
                threadId: botThreadA.threadId,
                request: grantRequest,
              },
            ]);
            expect(yield* rt2.effectWorker.drain()).toBeGreaterThanOrEqual(1);
            expect(yield* rulesFor(rt2, BOT_A)).toEqual([]);
          }),
        );

        // Boot 3: after revocation + restart, next matching request asks again.
        yield* withFlowRuntime(shared, (rt3) =>
          Effect.gen(function* () {
            const reqAfterRevoke = RuntimeRequestId.make("req:a-4");
            yield* emitAndGate(rt3, botThreadA, {
              requestId: reqAfterRevoke,
              requestKind: "permission",
              sibling: slackSend("#team-updates", "After revoke"),
            });
            expect(yield* rt3.effectWorker.drain()).toBe(0);
            expect(
              (yield* rt3.projections.getRuntimeResponseContext(
                botThreadA.threadId,
                reqAfterRevoke,
              )).request?.status,
            ).toBe("pending");
          }),
        );
      }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  it.effect(
    "enforces mode/permission checks before writing settings, rejects stale targets, never-rememberable cards, empty options, acceptForSession, concurrent duplicates, and RuntimeRequestService defense-in-depth",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse("2026-11-27T13:00:00.000Z"));
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const { tempDir, input: shared } = yield* makeSharedInput("t3-bot-flow-guards-", false);
        const botDir = path.join(tempDir, "bot-a");
        yield* fs.makeDirectory(botDir, { recursive: true });
        yield* fs.writeFileString(path.join(botDir, "draft.txt"), "draft");

        yield* withFlowRuntime(shared, (rt) =>
          Effect.gen(function* () {
            yield* rt.settings.updateSettings({
              botsEnabled: true,
              projectSettingsOverrides: { [BOT_A]: { bot: { payments: "ask" } } },
            });
            const botThread = yield* seedBotThread(rt, {
              projectId: BOT_A,
              suffix: "guards",
              workspaceRoot: botDir,
              sessionCwd: botDir,
              startedRuntimeMode: "full-access",
            });

            // A & B. Unprocessed card rejects acceptAlways; acceptForSession is always rejected on bot threads.
            const reqUnprocessed = RuntimeRequestId.make("req:unprocessed");
            yield* emitPendingApproval(rt, botThread, {
              requestId: reqUnprocessed,
              requestKind: "permission",
              sibling: {
                type: "dynamic_tool",
                toolName: "mcp__slack__send_message",
                input: { channel: "#team" },
              },
            });
            expect(
              (yield* respond(
                rt,
                botThread.threadId,
                reqUnprocessed,
                "acceptAlways",
                "cmd:unproc",
              ).pipe(Effect.flip))._tag,
            ).toBe("OrchestratorDispatchError");
            expect(
              (yield* respond(
                rt,
                botThread.threadId,
                reqUnprocessed,
                "acceptForSession",
                "cmd:session-reject",
              ).pipe(Effect.flip))._tag,
            ).toBe("OrchestratorDispatchError");

            // C. DispatchModeLimit refuses BEFORE writing settings or enqueuing effects.
            const reqModeLimit = RuntimeRequestId.make("req:mode-limit");
            yield* emitAndGate(rt, botThread, {
              requestId: reqModeLimit,
              requestKind: "permission",
              sibling: {
                type: "dynamic_tool",
                toolName: "mcp__slack__send_message",
                input: { channel: "#ops" },
              },
            });
            const modeLimitErr = yield* respond(
              rt,
              botThread.threadId,
              reqModeLimit,
              "acceptAlways",
              "cmd:mode-limit",
            ).pipe(
              Effect.provideService(DispatchModeLimit, {
                runtimeMode: "approval-required",
                interactionMode: "default",
              }),
              Effect.flip,
            );
            expect(modeLimitErr._tag).toBe("OrchestratorThreadAboveModeLimitError");
            expect(yield* rt.effectWorker.drain()).toBe(0);
            expect(yield* rulesFor(rt, BOT_A)).toEqual([]);
            const rejectedContext = yield* rt.projections.getRuntimeResponseContext(
              botThread.threadId,
              reqModeLimit,
            );
            expect(rejectedContext.request?.status).toBe("pending");
            expect(rejectedContext.item?.type).toBe("approval_request");
            if (rejectedContext.item?.type === "approval_request") {
              expect(rejectedContext.item.reason).not.toBe(BOT_ALLOWED_BY_RULE_REASON);
            }

            // D. Never-rememberable actions (payment under ask, agent settings, empty options) reject acceptAlways.
            const reqPay = RuntimeRequestId.make("req:pay-ask");
            yield* emitAndGate(rt, botThread, {
              requestId: reqPay,
              requestKind: "permission",
              initialOptions: [],
              sibling: {
                type: "dynamic_tool",
                toolName: "stripe_checkout",
                input: { amount: 2500, currency: "usd", merchant: "Acme" },
              },
            });
            const payItem = (yield* rt.projections.getRuntimeResponseContext(
              botThread.threadId,
              reqPay,
            )).item;
            expect(payItem?.type).toBe("approval_request");
            if (payItem?.type === "approval_request") {
              expect(payItem.botAllowRuleTarget).toBeUndefined();
              expect(payItem.options).toEqual(BOT_HELD_APPROVAL_OPTIONS);
            }
            expect(
              (yield* respond(
                rt,
                botThread.threadId,
                reqPay,
                "acceptAlways",
                "cmd:pay-always",
              ).pipe(Effect.flip))._tag,
            ).toBe("OrchestratorDispatchError");

            const reqSettings = RuntimeRequestId.make("req:agent-settings");
            yield* emitAndGate(rt, botThread, {
              requestId: reqSettings,
              requestKind: "file-change",
              initialOptions: [],
              sibling: {
                type: "file_change",
                changes: [
                  { path: path.join(botDir, ".claude", "settings.json"), operation: "edit" },
                ],
              },
            });
            expect(
              (yield* respond(
                rt,
                botThread.threadId,
                reqSettings,
                "acceptAlways",
                "cmd:settings-always",
              ).pipe(Effect.flip))._tag,
            ).toBe("OrchestratorDispatchError");

            // E. Stale delete target: real file inside botDir disappears between hold and click -> rejected.
            const reqDelete = RuntimeRequestId.make("req:del-stale");
            yield* emitAndGate(rt, botThread, {
              requestId: reqDelete,
              requestKind: "file-change",
              sibling: {
                type: "file_change",
                changes: [{ path: "draft.txt", operation: "delete" }],
              },
            });
            const heldDel = (yield* rt.projections.getRuntimeResponseContext(
              botThread.threadId,
              reqDelete,
            )).item;
            expect(heldDel?.type === "approval_request" && heldDel.botAllowRuleTarget).toEqual({
              kind: "delete_in_bot_folder",
              relativePath: "draft.txt",
            });
            yield* fs.remove(path.join(botDir, "draft.txt"));
            expect(
              (yield* respond(
                rt,
                botThread.threadId,
                reqDelete,
                "acceptAlways",
                "cmd:del-stale-always",
              ).pipe(Effect.flip))._tag,
            ).toBe("OrchestratorDispatchError");

            // Failed attempts produce zero rules, zero effects, and zero provider responses.
            expect(yield* rt.effectWorker.drain()).toBe(0);
            expect(yield* rulesFor(rt, BOT_A)).toEqual([]);
            expect(yield* Ref.get(shared.providerResponsesRef)).toEqual([]);

            // F. Concurrent & duplicate responses on reqModeLimit: only ONE provider accept-once and ONE rule.
            const [raceA, raceB, raceReplay] = yield* Effect.all(
              [
                Effect.exit(
                  respond(rt, botThread.threadId, reqModeLimit, "acceptAlways", "cmd:race-1"),
                ),
                Effect.exit(
                  respond(rt, botThread.threadId, reqModeLimit, "acceptAlways", "cmd:race-2"),
                ),
                Effect.exit(
                  respond(rt, botThread.threadId, reqModeLimit, "acceptAlways", "cmd:race-1"),
                ),
              ],
              { concurrency: "unbounded" },
            );
            expect([raceA, raceB].filter(Exit.isSuccess)).toHaveLength(1);
            expect([raceA, raceB].filter(Exit.isFailure)).toHaveLength(1);
            expect(Exit.isSuccess(raceReplay)).toBe(Exit.isSuccess(raceA));

            expect(yield* rt.effectWorker.drain()).toBeGreaterThanOrEqual(1);
            expect(yield* Ref.get(shared.providerResponsesRef)).toEqual([
              { requestId: reqModeLimit, decision: "accept" },
            ]);
            expect(yield* rulesFor(rt, BOT_A)).toHaveLength(1);

            // G. RuntimeRequestService defense-in-depth refuses acceptAlways & acceptForSession directly.
            for (const forbidden of ["acceptAlways", "acceptForSession"] as const) {
              const directErr = yield* rt.runtimeRequests
                .respond({
                  threadId: botThread.threadId,
                  providerSessionId: botThread.sessionId,
                  requestId: reqModeLimit,
                  decision: forbidden,
                })
                .pipe(Effect.flip);
              expect(directErr.reason).toBe("unexpected-failure");
            }
            expect(yield* Ref.get(shared.providerResponsesRef)).toEqual([
              { requestId: reqModeLimit, decision: "accept" },
            ]);
            expect(
              yield* clearBotAllowRules().pipe(
                Effect.provideService(ServerSettings.ServerSettingsService, rt.settings),
              ),
            ).toEqual({ removedCount: 1 });
          }),
        );
      }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  it.effect(
    "preserves provider approvals mode for calls reaching T3 while still blocking payments under blocked mode",
    () =>
      Effect.gen(function* () {
        yield* TestClock.setTime(Date.parse("2026-11-27T14:00:00.000Z"));
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const { tempDir, input: shared } = yield* makeSharedInput("t3-bot-flow-provider-", false);
        const botDir = path.join(tempDir, "bot-p");
        yield* fs.makeDirectory(botDir, { recursive: true });

        yield* withFlowRuntime(shared, (rt) =>
          Effect.gen(function* () {
            yield* rt.settings.updateSettings({
              botsEnabled: true,
              projectSettingsOverrides: {
                [BOT_A]: { bot: { approvals: "provider", payments: "blocked" } },
              },
            });
            const botThread = yield* seedBotThread(rt, {
              projectId: BOT_A,
              suffix: "provider",
              workspaceRoot: botDir,
              sessionCwd: botDir,
            });

            // Call reaching T3 under provider mode mints a domain rule and auto-approves the next call.
            const req1 = RuntimeRequestId.make("req:p-1");
            yield* emitAndGate(rt, botThread, {
              requestId: req1,
              requestKind: "command",
              sibling: {
                type: "command_execution",
                input: "curl https://status.example.com/health",
              },
            });
            yield* respond(rt, botThread.threadId, req1, "acceptAlways", "cmd:p-always");
            expect(yield* rt.effectWorker.drain()).toBeGreaterThanOrEqual(1);

            const req2 = RuntimeRequestId.make("req:p-2");
            yield* emitAndGate(rt, botThread, {
              requestId: req2,
              requestKind: "command",
              sibling: {
                type: "command_execution",
                input: "curl https://status.example.com/metrics",
              },
            });
            expect(yield* rt.effectWorker.drain()).toBeGreaterThanOrEqual(1);

            const ctx2 = yield* rt.projections.getRuntimeResponseContext(botThread.threadId, req2);
            expect(ctx2.request?.status).toBe("resolved");
            if (ctx2.item?.type === "approval_request") {
              expect(ctx2.item.reason).toBe(BOT_ALLOWED_BY_RULE_REASON);
            }

            // Payment under blocked mode is STILL automatically declined with feedback.
            const reqPay = RuntimeRequestId.make("req:p-pay");
            yield* emitAndGate(rt, botThread, {
              requestId: reqPay,
              requestKind: "permission",
              sibling: {
                type: "dynamic_tool",
                toolName: "stripe_checkout",
                input: { amount: 999 },
              },
            });
            expect(yield* rt.effectWorker.drain()).toBeGreaterThanOrEqual(1);

            expect(yield* Ref.get(shared.providerResponsesRef)).toEqual([
              { requestId: req1, decision: "accept" },
              { requestId: req2, decision: "accept" },
              { requestId: reqPay, decision: "decline", feedback: BOT_PAY_BLOCKED_FEEDBACK },
            ]);
          }),
        );
      }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );
});
