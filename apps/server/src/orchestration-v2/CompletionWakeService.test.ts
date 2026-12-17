// oxlint-disable effecttsgo/node-builtin-import -- Tests use a real temp directory for the wake store.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  EventId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type OrchestrationV2AppThread,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2Run,
  type OrchestrationV2RunStatus,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import { assert, describe, it } from "@effect/vitest";
import { derive } from "@t3tools/provider-core/server/IdAllocator";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

import { ServerConfig } from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as CompletionWakeService from "./CompletionWakeService.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as EventSink from "./EventSink.ts";
import {
  ThreadManagementService,
  ThreadManagementThreadNotFoundError,
} from "./ThreadManagementService.ts";

const PROJECT_ID = ProjectId.make("project:completion-wake");
const NOW = DateTime.makeUnsafe("2026-11-18T00:00:00.000Z");

function makeThread(
  id: ThreadId,
  overrides: Partial<OrchestrationV2AppThread> = {},
): OrchestrationV2AppThread {
  return {
    id,
    projectId: PROJECT_ID,
    title: `Thread ${id}`,
    createdBy: "user",
    creationSource: "web",
    providerInstanceId: ProviderInstanceId.make("codex"),
    modelSelection: {
      instanceId: ProviderInstanceId.make("codex"),
      model: "gpt-5.4",
    },
    runtimeMode: "full-access",
    interactionMode: "default",
    activeProviderThreadId: null,
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: id },
    forkedFrom: null,
    branch: null,
    worktreePath: null,
    createdAt: NOW,
    updatedAt: NOW,
    archivedAt: null,
    settledOverride: null,
    settledAt: null,
    lastVisitedAt: null,
    deletedAt: null,
    ...overrides,
  };
}

function makeRun(
  id: RunId,
  threadId: ThreadId,
  status: OrchestrationV2RunStatus,
  ordinal = 1,
  overrides: Partial<OrchestrationV2Run> = {},
): OrchestrationV2Run {
  return {
    id,
    threadId,
    ordinal,
    status,
    userMessageId: MessageId.make(`msg:${id}`),
    providerInstanceId: ProviderInstanceId.make("codex"),
    modelSelection: makeThread(threadId).modelSelection,
    providerThreadId: null,
    rootNodeId: null,
    activeAttemptId: null,
    requestedAt: NOW,
    startedAt: NOW,
    completedAt: null,
    checkpointId: null,
    contextHandoffId: null,
    ...overrides,
  };
}

function makeUserMessage(
  runId: RunId,
  threadId: ThreadId,
  overrides: Partial<OrchestrationV2ConversationMessage> = {},
): OrchestrationV2ConversationMessage {
  return {
    id: MessageId.make(`msg:${runId}`),
    threadId,
    runId,
    nodeId: null,
    role: "user",
    text: "Run prompt",
    attachments: [],
    streaming: false,
    createdBy: "user",
    creationSource: "web",
    createdAt: NOW,
    updatedAt: NOW,
    ...overrides,
  };
}

function makeRunUpdatedEvent(
  threadId: ThreadId,
  run: OrchestrationV2Run,
  sequence = 1,
): OrchestrationV2DomainEvent {
  return {
    id: EventId.make(`event:run-updated:${sequence}`),
    threadId,
    occurredAt: NOW,
    type: "run.updated",
    payload: run,
  };
}

function makeThreadUnarchivedEvent(threadId: ThreadId, sequence = 1): OrchestrationV2DomainEvent {
  return {
    id: EventId.make(`event:thread-unarchived:${sequence}`),
    threadId,
    occurredAt: NOW,
    type: "thread.unarchived",
    payload: makeThread(threadId),
  };
}

function makeThreadDeletedEvent(threadId: ThreadId, sequence = 1): OrchestrationV2DomainEvent {
  return {
    id: EventId.make(`event:thread-deleted:${sequence}`),
    threadId,
    occurredAt: NOW,
    type: "thread.deleted",
    payload: makeThread(threadId, { deletedAt: NOW }),
  };
}

type ThreadRecordEntry = {
  readonly thread: OrchestrationV2AppThread;
  readonly runs: ReadonlyArray<OrchestrationV2Run>;
  readonly messages?: ReadonlyArray<OrchestrationV2ConversationMessage>;
  readonly turnItems?: ReadonlyArray<OrchestrationV2TurnItem>;
};

type SentMessage = Parameters<ThreadManagementService["Service"]["sendToThread"]>[0];

function makeHarness(options?: {
  readonly records?: Map<ThreadId, ThreadRecordEntry>;
  readonly sendError?: Error;
  readonly onSend?: (input: SentMessage) => Effect.Effect<void>;
  readonly stateRoot?: string;
  readonly coordinatorByProject?: Readonly<Record<string, ThreadId | undefined>>;
  readonly asyncRecords?: boolean;
  readonly environmentId?: EnvironmentId;
  readonly restartContinuation?: {
    readonly runId: RunId;
    readonly settled: Deferred.Deferred<void>;
  };
}) {
  const records = options?.records ?? new Map<ThreadId, ThreadRecordEntry>();
  const stateRoot =
    options?.stateRoot ?? NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-completion-wake-"));
  const sent: Array<SentMessage> = [];
  const coordinatorByProject: Record<string, ThreadId | undefined> = {
    ...options?.coordinatorByProject,
  };

  return Effect.gen(function* () {
    const eventQueue = yield* Queue.unbounded<OrchestrationV2DomainEvent>();
    const streamStarted = yield* Deferred.make<void>();

    const baseDeps = Layer.mergeAll(
      Layer.mock(Orchestrator.OrchestratorV2)({
        restartContinuationPending: (run) =>
          options?.restartContinuation?.runId === run.id
            ? Effect.map(Deferred.isDone(options.restartContinuation.settled), (done) => !done)
            : Effect.succeed(false),
        awaitRestartContinuation: () =>
          options?.restartContinuation === undefined
            ? Effect.void
            : Deferred.await(options.restartContinuation.settled),
      }),
      Layer.mock(EventSink.EventSinkV2)({
        latestSequence: () => Effect.succeed(0),
        stream: () =>
          Stream.unwrap(
            Deferred.succeed(streamStarted, undefined).pipe(
              Effect.as(
                Stream.map(Stream.fromQueue(eventQueue), (event) => ({
                  event,
                  sequence: 1,
                  commandId: null,
                })),
              ),
            ),
          ),
      }),
      Layer.mock(ServerSettings.ServerSettingsService)({
        getSettings: Effect.sync(() => ({
          ...DEFAULT_SERVER_SETTINGS,
          projectSettingsOverrides: Object.fromEntries(
            Object.entries(coordinatorByProject).flatMap(([projectId, coordinatorThreadId]) =>
              coordinatorThreadId === undefined ? [] : [[projectId, { coordinatorThreadId }]],
            ),
          ),
        })),
      }),
      Layer.mock(ThreadManagementService)({
        getThreadRecords: (threadId) => {
          const found = records.get(threadId);
          if (found === undefined) {
            return Effect.fail(new Orchestrator.OrchestratorProjectionError({ threadId }));
          }
          return Effect.andThen(
            options?.asyncRecords === true ? Effect.yieldNow : Effect.void,
            Effect.succeed<OrchestrationV2ThreadProjection>({
              thread: found.thread,
              runs: found.runs,
              attempts: [],
              nodes: [],
              subagents: [],
              providerSessions: [],
              providerThreads: [],
              providerTurns: [],
              runtimeRequests: [],
              messages: found.messages ?? [],
              plans: [],
              turnItems: found.turnItems ?? [],
              checkpointScopes: [],
              checkpoints: [],
              contextHandoffs: [],
              contextTransfers: [],
              visibleTurnItems: [],
              updatedAt: NOW,
            }),
          );
        },
        sendToThread: (input) =>
          Effect.gen(function* () {
            if (options?.sendError !== undefined) {
              return yield* new ThreadManagementThreadNotFoundError({
                projectId: input.projectId,
                threadId: input.threadId,
              });
            }
            sent.push(input);
            if (options?.onSend !== undefined) {
              yield* options.onSend(input);
            }
            const thread = records.get(input.threadId)?.thread ?? makeThread(input.threadId);
            const run = makeRun(RunId.make(`run:${input.messageId}`), input.threadId, "queued");
            const message: OrchestrationV2ConversationMessage = {
              id: input.messageId,
              threadId: input.threadId,
              runId: run.id,
              nodeId: null,
              role: "user",
              text: input.text,
              attachments: [],
              streaming: false,
              createdBy: "agent",
              creationSource: "server",
              createdAt: NOW,
              updatedAt: NOW,
            };
            return {
              dispatch: { sequence: 1, storedEvents: [] },
              projection: { thread, runs: [run], messages: [message], turnItems: [] },
              message,
              run,
              turnItem: null,
              delivery: "queued",
            };
          }),
      }),
      ServerConfig.layerTest(stateRoot, stateRoot).pipe(Layer.provideMerge(NodeServices.layer)),
    );
    const deps =
      options?.environmentId === undefined
        ? baseDeps
        : Layer.merge(
            baseDeps,
            Layer.succeed(ServerEnvironment.ServerEnvironmentIdentity, {
              getEnvironmentId: Effect.succeed(options.environmentId),
            }),
          );
    const layer = CompletionWakeService.layer.pipe(Layer.provide(deps));

    const runStartup = Effect.scoped(
      Effect.gen(function* () {
        const service = yield* CompletionWakeService.CompletionWakeService;
        yield* service.start();
        yield* Deferred.await(streamStarted);
      }).pipe(Effect.provide(layer)),
    );
    return { records, sent, eventQueue, stateRoot, coordinatorByProject, layer, runStartup };
  });
}

describe("CompletionWakeService", () => {
  it.effect("reports every run of a thread another project's coordinator launched", () =>
    Effect.gen(function* () {
      const coordinatorId = ThreadId.make("thread:launching-coordinator");
      const workerId = ThreadId.make("thread:cross-project-worker");
      const otherProject = ProjectId.make("project:coordinator-home");
      const resetAt = "2026-11-23T03:17:13.000Z";
      const failedRun = makeRun(RunId.make("run:limited"), workerId, "failed", 1, {
        providerInstanceId: ProviderInstanceId.make("antigravity"),
      });
      const limitItem = {
        type: "error",
        id: "item:limited",
        runId: failedRun.id,
        nodeId: null,
        status: "failed",
        ordinal: 1,
        updatedAt: NOW,
        failure: {
          class: "usage_limit",
          message: "You have reached your Antigravity quota for this period.",
          code: "QUOTA_EXHAUSTED",
          retryable: true,
          resetAt,
        },
      } as unknown as OrchestrationV2TurnItem;
      const harness = yield* makeHarness({ coordinatorByProject: {} });
      harness.records.set(coordinatorId, {
        thread: makeThread(coordinatorId, { projectId: otherProject }),
        runs: [],
      });
      harness.records.set(workerId, {
        thread: makeThread(workerId, { snoozedUntil: DateTime.makeUnsafe(resetAt) }),
        runs: [failedRun],
        turnItems: [limitItem],
      });

      const link = { childThreadId: workerId, notifyThreadId: coordinatorId };

      yield* Effect.gen(function* () {
        const wake = yield* CompletionWakeService.CompletionWakeService;
        yield* wake.registerCoordinatorTether({
          childThreadId: workerId,
          projectId: PROJECT_ID,
          notifyThreadId: coordinatorId,
        });
        yield* wake.handle(makeRunUpdatedEvent(workerId, failedRun, 1));
        yield* wake.isWakePending(link);
        assert.lengthOf(harness.sent, 1);
        assert.strictEqual(harness.sent[0]?.threadId, coordinatorId);
        const text = harness.sent[0]?.text ?? "";
        assert.include(text, "antigravity");
        assert.include(text, resetAt);
        assert.include(text, 'status "failed"');
        assert.match(text, /\nInspect its result/);

        const second = makeRun(RunId.make("run:second"), workerId, "completed", 2);
        harness.records.set(workerId, {
          thread: makeThread(workerId, { snoozedUntil: DateTime.makeUnsafe(resetAt) }),
          runs: [failedRun, second],
          turnItems: [limitItem],
        });
        yield* wake.handle(makeRunUpdatedEvent(workerId, second, 2));
        yield* wake.isWakePending(link);
        assert.lengthOf(harness.sent, 2, "a tether keeps reporting after the first run");
      }).pipe(Effect.provide(harness.layer));
    }),
  );

  const seedCrossProject = Effect.fn(function* () {
    const launcher = ThreadId.make("thread:launching-coordinator");
    const replacement = ThreadId.make("thread:next-launching-coordinator");
    const targetCoordinator = ThreadId.make("thread:target-coordinator");
    const worker = ThreadId.make("thread:cross-project-worker");
    const home = ProjectId.make("project:coordinator-home");
    const harness = yield* makeHarness({
      coordinatorByProject: { [home]: launcher, [PROJECT_ID]: targetCoordinator },
    });
    for (const id of [launcher, replacement]) {
      harness.records.set(id, { thread: makeThread(id, { projectId: home }), runs: [] });
    }
    harness.records.set(targetCoordinator, { thread: makeThread(targetCoordinator), runs: [] });
    harness.records.set(worker, { thread: makeThread(worker), runs: [] });
    const register = Effect.gen(function* () {
      const wake = yield* CompletionWakeService.CompletionWakeService;
      yield* wake.registerCoordinatorTether({
        childThreadId: worker,
        projectId: PROJECT_ID,
        notifyThreadId: launcher,
        notifyProjectId: home,
      });
    });
    /** Finishes a new run of the worker and waits for any report about it. */
    const finishRun = Effect.fn(function* (ordinal: number) {
      const wake = yield* CompletionWakeService.CompletionWakeService;
      const run = makeRun(RunId.make(`run:cross-${ordinal}`), worker, "completed", ordinal);
      const entry = harness.records.get(worker)!;
      harness.records.set(worker, { ...entry, runs: [...entry.runs, run] });
      yield* wake.handle(makeRunUpdatedEvent(worker, run, ordinal));
      yield* wake.isWakePending({ childThreadId: worker, notifyThreadId: launcher });
    });
    return { harness, launcher, replacement, targetCoordinator, worker, home, register, finishRun };
  });

  it.effect("lets the launching coordinator see and detach a cross-project tether", () =>
    Effect.gen(function* () {
      const { harness, launcher, targetCoordinator, worker, register, finishRun } =
        yield* seedCrossProject();

      yield* Effect.gen(function* () {
        const wake = yield* CompletionWakeService.CompletionWakeService;
        yield* register;
        assert.deepStrictEqual(
          yield* wake.getTetherStatus({ childThreadId: worker, notifyThreadId: targetCoordinator }),
          { tethered: false, reportsToThreadId: launcher },
        );
        assert.deepStrictEqual(
          yield* wake.setCoordinatorWake({
            childThreadId: worker,
            notifyThreadId: launcher,
            tethered: false,
          }),
          { tethered: false },
        );
        yield* finishRun(1);
        assert.lengthOf(harness.sent, 0);
      }).pipe(Effect.provide(harness.layer));
    }),
  );

  it.effect("does not report a pending one-shot wake as a tether", () =>
    Effect.gen(function* () {
      const { harness, launcher, worker } = yield* seedCrossProject();

      yield* Effect.gen(function* () {
        const wake = yield* CompletionWakeService.CompletionWakeService;
        const link = { childThreadId: worker, notifyThreadId: launcher };
        yield* wake.registerWake(link);
        assert.isTrue(yield* wake.isWakePending(link));
        assert.deepStrictEqual(yield* wake.getTetherStatus(link), { tethered: false });
      }).pipe(Effect.provide(harness.layer));
    }),
  );

  it.effect("lets the thread's own coordinator take over a cross-project tether", () =>
    Effect.gen(function* () {
      const { harness, targetCoordinator, worker, register, finishRun } = yield* seedCrossProject();

      yield* Effect.gen(function* () {
        const wake = yield* CompletionWakeService.CompletionWakeService;
        yield* register;
        assert.deepStrictEqual(
          yield* wake.setCoordinatorWake({
            childThreadId: worker,
            notifyThreadId: targetCoordinator,
            tethered: true,
          }),
          { tethered: true },
        );
        yield* finishRun(1);
        assert.deepStrictEqual(
          harness.sent.map((sent) => sent.threadId),
          [targetCoordinator],
        );
      }).pipe(Effect.provide(harness.layer));
    }),
  );

  const deleteRecord = (
    records: Map<ThreadId, ThreadRecordEntry>,
    threadId: ThreadId,
    projectId: ProjectId,
  ) =>
    records.set(threadId, {
      thread: makeThread(threadId, { projectId, deletedAt: NOW }),
      runs: [],
    });

  it.effect("pauses reports while the launching project has no coordinator", () =>
    Effect.gen(function* () {
      const { harness, launcher, replacement, worker, home, register, finishRun } =
        yield* seedCrossProject();

      yield* Effect.gen(function* () {
        const wake = yield* CompletionWakeService.CompletionWakeService;
        yield* register;
        delete harness.coordinatorByProject[home];
        const link = { childThreadId: worker, notifyThreadId: launcher };
        assert.deepStrictEqual(yield* wake.getTetherStatus(link), { tethered: false });
        const rejected = yield* Effect.flip(wake.setCoordinatorWake({ ...link, tethered: false }));
        assert.strictEqual(rejected.reason, "not_coordinator");
        yield* finishRun(1);
        assert.lengthOf(harness.sent, 0);

        harness.coordinatorByProject[home] = replacement;
        assert.deepStrictEqual(
          yield* wake.getTetherStatus({ childThreadId: worker, notifyThreadId: replacement }),
          { tethered: true, reportsToThreadId: replacement },
        );
        yield* finishRun(2);
        assert.deepStrictEqual(
          harness.sent.map((sent) => sent.threadId),
          [replacement],
        );
      }).pipe(Effect.provide(harness.layer));
    }),
  );

  it.effect("keeps a cross-project tether through deleted coordinators until a new one", () =>
    Effect.gen(function* () {
      const { harness, launcher, replacement, worker, home, register, finishRun } =
        yield* seedCrossProject();
      const successor = ThreadId.make("thread:third-launching-coordinator");

      yield* Effect.gen(function* () {
        const wake = yield* CompletionWakeService.CompletionWakeService;
        yield* register;
        deleteRecord(harness.records, launcher, home);
        yield* wake.handle(makeThreadDeletedEvent(launcher, 1));
        // Settings keep naming a deleted coordinator.
        harness.coordinatorByProject[home] = replacement;
        deleteRecord(harness.records, replacement, home);
        yield* wake.handle(makeThreadDeletedEvent(replacement, 2));
        assert.deepStrictEqual(
          yield* wake.getTetherStatus({ childThreadId: worker, notifyThreadId: replacement }),
          { tethered: false },
        );
        yield* finishRun(1);
        assert.lengthOf(harness.sent, 0);

        harness.records.set(successor, {
          thread: makeThread(successor, { projectId: home }),
          runs: [],
        });
        harness.coordinatorByProject[home] = successor;
        yield* finishRun(2);
        assert.deepStrictEqual(
          harness.sent.map((sent) => sent.threadId),
          [successor],
        );
      }).pipe(Effect.provide(harness.layer));
    }),
  );

  it.effect("drops a tether with no launching project once its thread is deleted", () =>
    Effect.gen(function* () {
      const { harness, launcher, worker, home } = yield* seedCrossProject();

      yield* Effect.gen(function* () {
        const wake = yield* CompletionWakeService.CompletionWakeService;
        yield* wake.registerCoordinatorTether({
          childThreadId: worker,
          projectId: PROJECT_ID,
          notifyThreadId: launcher,
        });
        const link = { childThreadId: worker, notifyThreadId: launcher };
        assert.isTrue(yield* wake.isWakePending(link));
        deleteRecord(harness.records, launcher, home);
        yield* wake.handle(makeThreadDeletedEvent(launcher, 1));
        // Were the tether still stored, the thread would see it again.
        harness.records.set(launcher, {
          thread: makeThread(launcher, { projectId: home }),
          runs: [],
        });
        assert.isFalse(yield* wake.isWakePending(link));
      }).pipe(Effect.provide(harness.layer));
    }),
  );

  it.effect("keeps a takeover when the launch registration is replayed", () =>
    Effect.gen(function* () {
      const { harness, targetCoordinator, worker, register, finishRun } = yield* seedCrossProject();

      yield* Effect.gen(function* () {
        const wake = yield* CompletionWakeService.CompletionWakeService;
        yield* register;
        yield* wake.setCoordinatorWake({
          childThreadId: worker,
          notifyThreadId: targetCoordinator,
          tethered: true,
        });
        yield* register;
        yield* finishRun(1);
        assert.deepStrictEqual(
          harness.sent.map((sent) => sent.threadId),
          [targetCoordinator],
        );
      }).pipe(Effect.provide(harness.layer));
    }),
  );

  it.effect.each([
    ["live-coordinator", ["replacement"], true],
    ["deleted-coordinator", [], true],
    ["deleted-legacy-recipient", [], false],
  ] as const)("applies the recipient rule after a restart (%s)", ([scenario, expected, kept]) =>
    Effect.gen(function* () {
      const { harness, launcher, replacement, worker, home, register } = yield* seedCrossProject();
      const legacy = scenario === "deleted-legacy-recipient";
      yield* Effect.gen(function* () {
        if (!legacy) return yield* register;
        const wake = yield* CompletionWakeService.CompletionWakeService;
        yield* wake.registerCoordinatorTether({
          childThreadId: worker,
          projectId: PROJECT_ID,
          notifyThreadId: launcher,
        });
      }).pipe(Effect.provide(harness.layer));
      if (scenario === "deleted-coordinator") {
        deleteRecord(harness.records, replacement, home);
      }
      if (legacy) deleteRecord(harness.records, launcher, home);
      harness.records.set(worker, {
        thread: makeThread(worker),
        runs: [makeRun(RunId.make("run:while-down"), worker, "completed")],
      });

      const after = yield* makeHarness({
        records: harness.records,
        stateRoot: harness.stateRoot,
        coordinatorByProject: { [home]: replacement },
      });
      yield* after.runStartup;
      assert.deepStrictEqual(
        after.sent.map((sent) => sent.threadId),
        expected.map(() => replacement),
      );
      const stored = NodeFS.readFileSync(
        NodePath.join(after.stateRoot, "userdata", "coordinator", "completion-wakes.json"),
        "utf-8",
      );
      assert.strictEqual(stored.includes(worker), kept);
    }),
  );

  it.effect("reports no pending wake for a deleted cross-project thread", () =>
    Effect.gen(function* () {
      const { harness, launcher, worker, register } = yield* seedCrossProject();

      yield* Effect.gen(function* () {
        const wake = yield* CompletionWakeService.CompletionWakeService;
        yield* register;
        const link = { childThreadId: worker, notifyThreadId: launcher };
        assert.isTrue(yield* wake.isWakePending(link));
        harness.records.set(worker, {
          thread: makeThread(worker, { deletedAt: NOW }),
          runs: [],
        });
        assert.isFalse(yield* wake.isWakePending(link));
      }).pipe(Effect.provide(harness.layer));
    }),
  );

  it.effect("reports each run while a follow-up is queued", () =>
    Effect.gen(function* () {
      const coordinatorId = ThreadId.make("thread:coordinator");
      const workerId = ThreadId.make("thread:worker");
      const first = makeRun(RunId.make("run:first"), workerId, "completed", 1);
      const second = makeRun(RunId.make("run:second"), workerId, "queued", 2);
      const harness = yield* makeHarness({ coordinatorByProject: { [PROJECT_ID]: coordinatorId } });
      harness.records.set(coordinatorId, { thread: makeThread(coordinatorId), runs: [] });
      harness.records.set(workerId, { thread: makeThread(workerId), runs: [] });
      const link = { childThreadId: workerId, notifyThreadId: coordinatorId };

      yield* Effect.gen(function* () {
        const wake = yield* CompletionWakeService.CompletionWakeService;
        yield* wake.setCoordinatorWake({ ...link, tethered: true });
        harness.records.set(workerId, { thread: makeThread(workerId), runs: [first, second] });
        yield* wake.handle(makeRunUpdatedEvent(workerId, first, 1));
        yield* wake.isWakePending(link);
        assert.lengthOf(harness.sent, 1, "the first run reports while the second is queued");

        const finished = { ...second, status: "completed" as const };
        harness.records.set(workerId, { thread: makeThread(workerId), runs: [first, finished] });
        yield* wake.handle(makeRunUpdatedEvent(workerId, finished, 2));
        yield* wake.isWakePending(link);
        assert.lengthOf(harness.sent, 2);
      }).pipe(Effect.provide(harness.layer));
    }),
  );

  it.effect.each(["missing", "archived", "self"] as const)(
    "recovers a run skipped for a %s coordinator only when it was held, not lost",
    (reason) =>
      Effect.gen(function* () {
        const coordinatorId = ThreadId.make("thread:coordinator");
        const replacementId = ThreadId.make("thread:replacement");
        const workerId = ThreadId.make("thread:worker");
        const run = makeRun(RunId.make("run:skipped"), workerId, "completed");
        const before = yield* makeHarness({
          coordinatorByProject: { [PROJECT_ID]: coordinatorId },
        });
        before.records.set(coordinatorId, { thread: makeThread(coordinatorId), runs: [] });
        before.records.set(workerId, { thread: makeThread(workerId), runs: [] });
        const link = { childThreadId: workerId, notifyThreadId: coordinatorId };

        yield* Effect.gen(function* () {
          const wake = yield* CompletionWakeService.CompletionWakeService;
          yield* wake.setCoordinatorWake({ ...link, tethered: true });
          if (reason === "missing") {
            delete before.coordinatorByProject[PROJECT_ID];
          } else if (reason === "archived") {
            before.records.set(coordinatorId, {
              thread: makeThread(coordinatorId, { archivedAt: NOW }),
              runs: [],
            });
          } else {
            before.coordinatorByProject[PROJECT_ID] = workerId;
          }
          before.records.set(workerId, { thread: makeThread(workerId), runs: [run] });
          yield* wake.handle(makeRunUpdatedEvent(workerId, run, 1));
          yield* wake.isWakePending(link);
        }).pipe(Effect.provide(before.layer));
        assert.lengthOf(before.sent, 0);

        before.records.set(replacementId, { thread: makeThread(replacementId), runs: [] });
        const after = yield* makeHarness({
          records: before.records,
          stateRoot: before.stateRoot,
          coordinatorByProject: { [PROJECT_ID]: replacementId },
        });
        yield* after.runStartup;
        assert.lengthOf(
          after.sent,
          reason === "archived" ? 1 : 0,
          "only a report held for an archived coordinator reaches the replacement",
        );
      }),
  );

  it.effect("recovers the five newest unseen terminal runs while work is active", () =>
    Effect.gen(function* () {
      const coordinatorId = ThreadId.make("thread:coordinator");
      const workerId = ThreadId.make("thread:worker");
      const terminal = Array.from({ length: 8 }, (_, index) =>
        makeRun(RunId.make(`run:offline-${index + 1}`), workerId, "completed", index + 1),
      );
      const before = yield* makeHarness({ coordinatorByProject: { [PROJECT_ID]: coordinatorId } });
      before.records.set(coordinatorId, { thread: makeThread(coordinatorId), runs: [] });
      before.records.set(workerId, { thread: makeThread(workerId), runs: terminal.slice(0, 2) });

      yield* CompletionWakeService.CompletionWakeService.use((wake) =>
        wake.setCoordinatorWake({
          childThreadId: workerId,
          notifyThreadId: coordinatorId,
          tethered: true,
        }),
      ).pipe(Effect.provide(before.layer));
      before.records.set(workerId, {
        thread: makeThread(workerId),
        runs: [
          ...terminal,
          makeRun(RunId.make("run:active"), workerId, "running", 9),
          makeRun(RunId.make("run:queued"), workerId, "queued", 10),
        ],
      });
      const after = yield* makeHarness({
        records: before.records,
        stateRoot: before.stateRoot,
        coordinatorByProject: { [PROJECT_ID]: coordinatorId },
      });
      yield* after.runStartup;
      assert.deepEqual(
        after.sent.map(({ messageId }) => messageId.split(":").at(-1)),
        ["offline-4", "offline-5", "offline-6", "offline-7", "offline-8"],
        "recovery sends the capped backlog in run order",
      );
    }),
  );

  it.effect("keeps live and archived tethers and prunes deleted entries on startup", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      const liveTethers = Array.from({ length: 501 }, (_, index) => {
        const childThreadId = ThreadId.make(`thread:live-${index}`);
        harness.records.set(childThreadId, { thread: makeThread(childThreadId), runs: [] });
        return { kind: "coordinator", childThreadId, projectId: PROJECT_ID };
      });
      const liveUntether = {
        kind: "coordinator-untether",
        childThreadId: ThreadId.make("thread:detached"),
      };
      harness.records.set(liveUntether.childThreadId, {
        thread: makeThread(liveUntether.childThreadId),
        runs: [],
      });
      const staleEntries = (["coordinator", "coordinator-untether"] as const).flatMap((kind) => {
        const archivedId = ThreadId.make(`thread:${kind}:archived`);
        const deletedId = ThreadId.make(`thread:${kind}:deleted`);
        harness.records.set(archivedId, {
          thread: makeThread(archivedId, { archivedAt: NOW }),
          runs: [],
        });
        harness.records.set(deletedId, {
          thread: makeThread(deletedId, { deletedAt: NOW }),
          runs: [],
        });
        return [
          { kind, childThreadId: archivedId },
          { kind, childThreadId: deletedId },
        ];
      });
      const storeDir = NodePath.join(harness.stateRoot, "userdata", "coordinator");
      const store = NodePath.join(storeDir, "completion-wakes.json");
      NodeFS.mkdirSync(storeDir, { recursive: true });
      NodeFS.writeFileSync(store, JSON.stringify([...liveTethers, liveUntether, ...staleEntries]));
      yield* harness.runStartup;
      assert.deepEqual(JSON.parse(NodeFS.readFileSync(store, "utf-8")), [
        ...liveTethers,
        staleEntries[0],
        liveUntether,
        staleEntries[2],
      ]);
    }),
  );

  it.effect("retries a failed coordinator send after restart", () =>
    Effect.gen(function* () {
      const coordinatorId = ThreadId.make("thread:coordinator");
      const workerId = ThreadId.make("thread:worker");
      const link = { childThreadId: workerId, notifyThreadId: coordinatorId };
      const settings = { [PROJECT_ID]: coordinatorId };
      const before = yield* makeHarness({
        coordinatorByProject: settings,
        sendError: new Error("workspace unavailable"),
      });
      before.records.set(coordinatorId, { thread: makeThread(coordinatorId), runs: [] });
      before.records.set(workerId, { thread: makeThread(workerId), runs: [] });
      yield* CompletionWakeService.CompletionWakeService.use((wake) =>
        Effect.gen(function* () {
          yield* wake.setCoordinatorWake({ ...link, tethered: true });
          const run = makeRun(RunId.make("run:retry"), workerId, "completed");
          before.records.set(workerId, { thread: makeThread(workerId), runs: [run] });
          yield* wake.handle(makeRunUpdatedEvent(workerId, run, 1));
          yield* wake.isWakePending(link);
        }),
      ).pipe(Effect.provide(before.layer));
      assert.lengthOf(before.sent, 0);
      const after = yield* makeHarness({
        records: before.records,
        stateRoot: before.stateRoot,
        coordinatorByProject: settings,
      });
      yield* after.runStartup;
      assert.lengthOf(after.sent, 1);
    }),
  );

  it.effect(
    "ignores non-terminal run updates and sends a single-use wake when the run reaches terminal status",
    () =>
      Effect.gen(function* () {
        const coordinatorId = ThreadId.make("thread:coordinator");
        const workerId = ThreadId.make("thread:worker");
        const runId = RunId.make("run:worker-1");
        const harness = yield* makeHarness();
        harness.records.set(coordinatorId, { thread: makeThread(coordinatorId), runs: [] });
        harness.records.set(workerId, {
          thread: makeThread(workerId, { title: "Worker Alpha" }),
          runs: [makeRun(runId, workerId, "running")],
        });

        yield* Effect.gen(function* () {
          const service = yield* CompletionWakeService.CompletionWakeService;
          yield* service.registerWake({
            childThreadId: workerId,
            notifyThreadId: coordinatorId,
            label: "Worker Alpha",
          });

          // Non-terminal update does not wake
          yield* service.handle(
            makeRunUpdatedEvent(workerId, makeRun(runId, workerId, "running"), 1),
          );
          assert.lengthOf(harness.sent, 0);

          // Update record to terminal and emit terminal run.updated
          const completedRun = makeRun(runId, workerId, "completed");
          harness.records.set(workerId, {
            thread: makeThread(workerId, { title: "Worker Alpha" }),
            runs: [completedRun],
          });
          yield* service.handle(makeRunUpdatedEvent(workerId, completedRun, 2));
          yield* service.isWakePending({ childThreadId: workerId, notifyThreadId: coordinatorId });

          assert.lengthOf(harness.sent, 1);
          assert.equal(harness.sent[0]?.threadId, coordinatorId);
          assert.equal(harness.sent[0]?.senderThreadId, workerId);
          assert.equal(harness.sent[0]?.mode, "queue");
          assert.equal(harness.sent[0]?.createdBy, "agent");
          assert.equal(harness.sent[0]?.creationSource, "server");
          assert.include(harness.sent[0]?.text ?? "", workerId);
          assert.include(harness.sent[0]?.text ?? "", "Worker Alpha");
          assert.include(harness.sent[0]?.text ?? "", "completed");
          assert.include(harness.sent[0]?.text ?? "", "t3_thread_read");

          // Subsequent run completion without re-registering is not woken (single-use)
          const run2 = makeRun(RunId.make("run:worker-2"), workerId, "failed", 2);
          harness.records.set(workerId, {
            thread: makeThread(workerId, { title: "Worker Alpha" }),
            runs: [completedRun, run2],
          });
          yield* service.handle(makeRunUpdatedEvent(workerId, run2, 3));
          assert.lengthOf(harness.sent, 1);
        }).pipe(Effect.provide(harness.layer));
      }),
  );

  it.effect(
    "recovers a pending wake when the child stopped before the event listener started",
    () =>
      Effect.gen(function* () {
        const coordinatorId = ThreadId.make("thread:coordinator");
        const workerId = ThreadId.make("thread:worker");
        const before = yield* makeHarness();
        before.records.set(coordinatorId, { thread: makeThread(coordinatorId), runs: [] });
        before.records.set(workerId, { thread: makeThread(workerId), runs: [] });
        yield* Effect.gen(function* () {
          const service = yield* CompletionWakeService.CompletionWakeService;
          yield* service.registerWake({ childThreadId: workerId, notifyThreadId: coordinatorId });
        }).pipe(Effect.provide(before.layer));

        const after = yield* makeHarness({ records: before.records, stateRoot: before.stateRoot });
        const interruptedRun = makeRun(RunId.make("run:worker-1"), workerId, "interrupted");
        after.records.set(workerId, { thread: makeThread(workerId), runs: [interruptedRun] });
        yield* after.runStartup;
        assert.lengthOf(after.sent, 1);
        yield* Effect.gen(function* () {
          const service = yield* CompletionWakeService.CompletionWakeService;
          yield* service.handle(makeRunUpdatedEvent(workerId, interruptedRun));
          yield* service.isWakePending({ childThreadId: workerId, notifyThreadId: coordinatorId });
        }).pipe(Effect.provide(after.layer));
        assert.lengthOf(after.sent, 1);
        assert.equal(after.sent[0]?.threadId, coordinatorId);
        assert.include(after.sent[0]?.text, '"interrupted"');
      }),
  );

  it.effect("reports either the restart interruption or the continuation result once", () =>
    Effect.gen(function* () {
      for (const resumed of [false, true]) {
        const coordinatorId = ThreadId.make("thread:restart-coordinator");
        const childId = ThreadId.make("thread:restart-child");
        const runId = RunId.make("run:restart-child");
        const settled = yield* Deferred.make<void>();
        const sent = yield* Deferred.make<SentMessage>();
        const harness = yield* makeHarness({
          coordinatorByProject: { [PROJECT_ID]: coordinatorId },
          restartContinuation: { runId, settled },
          onSend: (message) => Deferred.succeed(sent, message).pipe(Effect.asVoid),
        });
        harness.records.set(coordinatorId, { thread: makeThread(coordinatorId), runs: [] });
        harness.records.set(childId, {
          thread: makeThread(childId),
          runs: [makeRun(runId, childId, "running")],
        });
        const interrupted = makeRun(runId, childId, "cancelled");
        const notice: OrchestrationV2TurnItem = {
          id: derive.runSignalTurnItem({ runId, signal: "server-recovery" }),
          type: "system_notice",
          title: "Server restarted",
          message: "Cancelled because the server restarted before the provider work completed.",
          threadId: childId,
          runId,
          nodeId: null,
          providerThreadId: null,
          providerTurnId: null,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 1,
          status: "completed",
          startedAt: NOW,
          completedAt: NOW,
          updatedAt: NOW,
        };
        const interruptedRecords = {
          thread: makeThread(childId),
          runs: [interrupted],
          turnItems: [notice],
        };
        const link = { childThreadId: childId, notifyThreadId: coordinatorId };
        yield* Effect.gen(function* () {
          const service = yield* CompletionWakeService.CompletionWakeService;
          yield* service.registerCoordinatorTether({
            childThreadId: childId,
            projectId: PROJECT_ID,
          });
          harness.records.set(childId, interruptedRecords);
          yield* service.handle(makeRunUpdatedEvent(childId, interrupted));
          yield* service.isWakePending(link);
          assert.lengthOf(harness.sent, 0);
          if (resumed) {
            const continued = makeRun(RunId.make("run:continued-child"), childId, "completed", 2, {
              restartContinuationOfRunId: runId,
            });
            harness.records.set(childId, { ...interruptedRecords, runs: [interrupted, continued] });
            yield* service.handle(makeRunUpdatedEvent(childId, continued, 2));
          }
          yield* Deferred.succeed(settled, undefined);
          const message = yield* Deferred.await(sent);
          assert.include(message.text, resumed ? '"completed"' : '"interrupted"');
          yield* service.handle(makeRunUpdatedEvent(childId, interrupted, 3));
          yield* service.isWakePending(link);
          assert.lengthOf(harness.sent, 1);
        }).pipe(Effect.provide(harness.layer));
      }
    }),
  );

  it.effect("does not restore a consumed wake after a restart when thread reads are async", () =>
    Effect.gen(function* () {
      const coordinatorId = ThreadId.make("thread:coordinator-async");
      const workerId = ThreadId.make("thread:worker-async");
      const runId = RunId.make("run:async-1");
      const before = yield* makeHarness({ asyncRecords: true });
      before.records.set(coordinatorId, { thread: makeThread(coordinatorId), runs: [] });
      before.records.set(workerId, {
        thread: makeThread(workerId),
        runs: [makeRun(runId, workerId, "running")],
      });
      const completed = makeRun(runId, workerId, "completed");
      yield* Effect.gen(function* () {
        const service = yield* CompletionWakeService.CompletionWakeService;
        yield* service.registerWake({ childThreadId: workerId, notifyThreadId: coordinatorId });
        before.records.set(workerId, { thread: makeThread(workerId), runs: [completed] });
        yield* service.handle(makeRunUpdatedEvent(workerId, completed, 1));
        // Queues behind the delivery on the same key, so the delivery has finished after this.
        yield* service.isWakePending({ childThreadId: workerId, notifyThreadId: coordinatorId });
      }).pipe(Effect.provide(before.layer));
      assert.lengthOf(before.sent, 1);

      const after = yield* makeHarness({ records: before.records, stateRoot: before.stateRoot });
      yield* Effect.gen(function* () {
        const service = yield* CompletionWakeService.CompletionWakeService;
        assert.isFalse(
          yield* service.isWakePending({ childThreadId: workerId, notifyThreadId: coordinatorId }),
        );
      }).pipe(Effect.provide(after.layer));
    }),
  );

  it.effect(
    "waits if another run on the child thread is still non-terminal, then wakes on final failure",
    () =>
      Effect.gen(function* () {
        const coordinatorId = ThreadId.make("thread:coordinator-multi");
        const workerId = ThreadId.make("thread:worker-multi");
        const run1 = RunId.make("run:multi-1");
        const run2 = RunId.make("run:multi-2");
        const harness = yield* makeHarness();
        harness.records.set(coordinatorId, { thread: makeThread(coordinatorId), runs: [] });
        harness.records.set(workerId, {
          thread: makeThread(workerId, { title: "Multi Worker" }),
          runs: [makeRun(run1, workerId, "completed", 1), makeRun(run2, workerId, "queued", 2)],
        });

        yield* Effect.gen(function* () {
          const service = yield* CompletionWakeService.CompletionWakeService;
          yield* service.registerWake({
            childThreadId: workerId,
            notifyThreadId: coordinatorId,
          });

          // First run finishes while second is still queued -> keep waiting
          yield* service.handle(
            makeRunUpdatedEvent(workerId, makeRun(run1, workerId, "completed", 1), 1),
          );
          yield* service.isWakePending({ childThreadId: workerId, notifyThreadId: coordinatorId });
          assert.lengthOf(harness.sent, 0);

          // Second run fails -> now all runs are terminal -> wakes coordinator
          const failedRun2 = makeRun(run2, workerId, "failed", 2);
          harness.records.set(workerId, {
            thread: makeThread(workerId, { title: "Multi Worker" }),
            runs: [makeRun(run1, workerId, "completed", 1), failedRun2],
          });
          yield* service.handle(
            makeRunUpdatedEvent(workerId, makeRun(run1, workerId, "completed", 1), 2),
          );
          yield* service.handle(makeRunUpdatedEvent(workerId, failedRun2, 3));
          yield* service.isWakePending({ childThreadId: workerId, notifyThreadId: coordinatorId });
          assert.lengthOf(harness.sent, 1);
          assert.include(harness.sent[0]?.text ?? "", "failed");
        }).pipe(Effect.provide(harness.layer));
      }),
  );

  it.effect(
    "delivers immediately and deduplicates if child is already terminal at registration",
    () =>
      Effect.gen(function* () {
        const coordinatorId = ThreadId.make("thread:coordinator-race");
        const workerId = ThreadId.make("thread:worker-race");
        const runId = RunId.make("run:race-1");
        const completedRun = makeRun(runId, workerId, "completed");
        const harness = yield* makeHarness();
        harness.records.set(coordinatorId, { thread: makeThread(coordinatorId), runs: [] });
        harness.records.set(workerId, {
          thread: makeThread(workerId, { title: "Fast Worker" }),
          runs: [completedRun],
        });

        yield* Effect.gen(function* () {
          const service = yield* CompletionWakeService.CompletionWakeService;
          yield* service.registerWake({
            childThreadId: workerId,
            notifyThreadId: coordinatorId,
            label: "Fast Worker",
          });
          // Replay / duplicate registration for same finished run should not wake twice
          yield* service.registerWake({
            childThreadId: workerId,
            notifyThreadId: coordinatorId,
            label: "Fast Worker",
          });
          yield* service.handle(makeRunUpdatedEvent(workerId, completedRun, 1));

          assert.lengthOf(harness.sent, 1);
          assert.include(harness.sent[0]?.text ?? "", "Fast Worker");
        }).pipe(Effect.provide(harness.layer));
      }),
  );

  it.effect("ignores self-wakes and cleans up registrations on thread.deleted", () =>
    Effect.gen(function* () {
      const coordinatorId = ThreadId.make("thread:coordinator-cleanup");
      const workerA = ThreadId.make("thread:worker-cleanup-a");
      const workerB = ThreadId.make("thread:worker-cleanup-b");
      const runA = RunId.make("run:cleanup-a");
      const runB = RunId.make("run:cleanup-b");
      const harness = yield* makeHarness();
      harness.records.set(coordinatorId, { thread: makeThread(coordinatorId), runs: [] });
      harness.records.set(workerA, {
        thread: makeThread(workerA),
        runs: [makeRun(runA, workerA, "running")],
      });
      harness.records.set(workerB, {
        thread: makeThread(workerB),
        runs: [makeRun(runB, workerB, "running")],
      });

      yield* Effect.gen(function* () {
        const service = yield* CompletionWakeService.CompletionWakeService;
        // Self-wake ignored
        yield* service.registerWake({
          childThreadId: coordinatorId,
          notifyThreadId: coordinatorId,
        });
        yield* service.registerWake({ childThreadId: workerA, notifyThreadId: coordinatorId });
        yield* service.registerWake({ childThreadId: workerB, notifyThreadId: coordinatorId });

        // Delete child workerA -> workerA registration dropped
        yield* service.handle(makeThreadDeletedEvent(workerA, 1));
        const completedA = makeRun(runA, workerA, "completed");
        harness.records.set(workerA, { thread: makeThread(workerA), runs: [completedA] });
        yield* service.handle(makeRunUpdatedEvent(workerA, completedA, 2));
        assert.lengthOf(harness.sent, 0);

        // Delete notifyThread coordinatorId -> workerB registration dropped
        yield* service.handle(makeThreadDeletedEvent(coordinatorId, 3));
        const completedB = makeRun(runB, workerB, "completed");
        harness.records.set(workerB, { thread: makeThread(workerB), runs: [completedB] });
        yield* service.handle(makeRunUpdatedEvent(workerB, completedB, 4));
        assert.lengthOf(harness.sent, 0);
      }).pipe(Effect.provide(harness.layer));
    }),
  );

  it.effect("does not crash when notifyThread is archived, missing, or sendToThread fails", () =>
    Effect.gen(function* () {
      const archivedCoordinator = ThreadId.make("thread:archived-coordinator");
      const workerId = ThreadId.make("thread:worker-archived");
      const runId = RunId.make("run:archived-1");
      const harness = yield* makeHarness({ sendError: new Error("provider disabled") });
      harness.records.set(archivedCoordinator, {
        thread: makeThread(archivedCoordinator, { archivedAt: NOW }),
        runs: [],
      });
      harness.records.set(workerId, {
        thread: makeThread(workerId),
        runs: [makeRun(runId, workerId, "running")],
      });

      yield* Effect.gen(function* () {
        const service = yield* CompletionWakeService.CompletionWakeService;
        yield* service.registerWake({
          childThreadId: workerId,
          notifyThreadId: archivedCoordinator,
        });
        const completed = makeRun(runId, workerId, "completed");
        harness.records.set(workerId, { thread: makeThread(workerId), runs: [completed] });
        yield* service.handle(makeRunUpdatedEvent(workerId, completed, 1));

        // Un-archive and test sendToThread error swallowing
        harness.records.set(archivedCoordinator, {
          thread: makeThread(archivedCoordinator, { archivedAt: null }),
          runs: [],
        });
        const run2 = RunId.make("run:archived-2");
        harness.records.set(workerId, {
          thread: makeThread(workerId),
          runs: [completed, makeRun(run2, workerId, "running", 2)],
        });
        yield* service.registerWake({
          childThreadId: workerId,
          notifyThreadId: archivedCoordinator,
        });
        const completed2 = makeRun(run2, workerId, "completed", 2);
        harness.records.set(workerId, {
          thread: makeThread(workerId),
          runs: [completed, completed2],
        });
        yield* service.handle(makeRunUpdatedEvent(workerId, completed2, 2));
        assert.lengthOf(harness.sent, 0);
      }).pipe(Effect.provide(harness.layer));
    }),
  );

  it.effect("start() subscribes to stored domain events and wakes on terminal event", () =>
    Effect.gen(function* () {
      const woken = yield* Deferred.make<SentMessage>();
      const coordinatorId = ThreadId.make("thread:coordinator-stream");
      const workerId = ThreadId.make("thread:worker-stream");
      const runId = RunId.make("run:stream-1");

      const harness = yield* makeHarness({
        onSend: (msg) => Deferred.succeed(woken, msg).pipe(Effect.asVoid),
      });
      harness.records.set(coordinatorId, { thread: makeThread(coordinatorId), runs: [] });
      harness.records.set(workerId, {
        thread: makeThread(workerId, { title: "Stream Worker" }),
        runs: [makeRun(runId, workerId, "running")],
      });

      yield* Effect.scoped(
        Effect.gen(function* () {
          const service = yield* CompletionWakeService.CompletionWakeService;
          yield* service.start();
          yield* service.registerWake({
            childThreadId: workerId,
            notifyThreadId: coordinatorId,
          });

          const completed = makeRun(runId, workerId, "completed");
          harness.records.set(workerId, {
            thread: makeThread(workerId, { title: "Stream Worker" }),
            runs: [completed],
          });
          yield* Queue.offer(harness.eventQueue, makeRunUpdatedEvent(workerId, completed, 1));

          const sent = yield* Deferred.await(woken);
          assert.equal(sent.threadId, coordinatorId);
          assert.include(sent.text, "Stream Worker");
        }),
      ).pipe(Effect.provide(harness.layer));
    }),
  );

  it.effect("reports pending status via isWakePending and clears it once consumed", () =>
    Effect.gen(function* () {
      const coordinatorId = ThreadId.make("thread:coordinator-pending");
      const otherCoordinatorId = ThreadId.make("thread:coordinator-other");
      const workerId = ThreadId.make("thread:worker-pending");
      const runId = RunId.make("run:pending-1");
      const harness = yield* makeHarness();
      harness.records.set(coordinatorId, { thread: makeThread(coordinatorId), runs: [] });
      harness.records.set(workerId, {
        thread: makeThread(workerId),
        runs: [makeRun(runId, workerId, "running")],
      });

      yield* Effect.gen(function* () {
        const service = yield* CompletionWakeService.CompletionWakeService;
        assert.isFalse(
          yield* service.isWakePending({ childThreadId: workerId, notifyThreadId: coordinatorId }),
        );

        yield* service.registerWake({ childThreadId: workerId, notifyThreadId: coordinatorId });
        assert.isTrue(
          yield* service.isWakePending({ childThreadId: workerId, notifyThreadId: coordinatorId }),
        );
        assert.isFalse(
          yield* service.isWakePending({
            childThreadId: workerId,
            notifyThreadId: otherCoordinatorId,
          }),
        );

        const completed = makeRun(runId, workerId, "completed");
        harness.records.set(workerId, { thread: makeThread(workerId), runs: [completed] });
        yield* service.handle(makeRunUpdatedEvent(workerId, completed, 1));
        assert.isFalse(
          yield* service.isWakePending({ childThreadId: workerId, notifyThreadId: coordinatorId }),
        );
      }).pipe(Effect.provide(harness.layer));
    }),
  );

  it.effect(
    "cancelWake removes only the target entry, persists across restart, and prevents a later wake",
    () =>
      Effect.gen(function* () {
        const coordinatorId = ThreadId.make("thread:coordinator-cancel");
        const secondNotifyId = ThreadId.make("thread:coordinator-cancel-2");
        const workerId = ThreadId.make("thread:worker-cancel");
        const runId = RunId.make("run:cancel-1");

        const before = yield* makeHarness();
        before.records.set(coordinatorId, { thread: makeThread(coordinatorId), runs: [] });
        before.records.set(secondNotifyId, { thread: makeThread(secondNotifyId), runs: [] });
        before.records.set(workerId, {
          thread: makeThread(workerId, { title: "Cancelable Worker" }),
          runs: [makeRun(runId, workerId, "running")],
        });

        yield* Effect.gen(function* () {
          const service = yield* CompletionWakeService.CompletionWakeService;
          yield* service.registerWake({ childThreadId: workerId, notifyThreadId: coordinatorId });
          yield* service.registerWake({ childThreadId: workerId, notifyThreadId: secondNotifyId });
          yield* service.cancelWake({ childThreadId: workerId, notifyThreadId: coordinatorId });

          assert.isFalse(
            yield* service.isWakePending({
              childThreadId: workerId,
              notifyThreadId: coordinatorId,
            }),
          );
          assert.isTrue(
            yield* service.isWakePending({
              childThreadId: workerId,
              notifyThreadId: secondNotifyId,
            }),
          );
          yield* service.cancelWake({ childThreadId: workerId, notifyThreadId: coordinatorId });
        }).pipe(Effect.provide(before.layer));
        const after = yield* makeHarness({ records: before.records, stateRoot: before.stateRoot });
        const completed = makeRun(runId, workerId, "completed");
        after.records.set(workerId, {
          thread: makeThread(workerId, { title: "Cancelable Worker" }),
          runs: [completed],
        });
        yield* Effect.gen(function* () {
          const service = yield* CompletionWakeService.CompletionWakeService;
          assert.isFalse(
            yield* service.isWakePending({
              childThreadId: workerId,
              notifyThreadId: coordinatorId,
            }),
          );
          assert.isTrue(
            yield* service.isWakePending({
              childThreadId: workerId,
              notifyThreadId: secondNotifyId,
            }),
          );
          yield* service.cancelWake({ childThreadId: workerId, notifyThreadId: secondNotifyId });
          assert.isFalse(
            yield* service.isWakePending({
              childThreadId: workerId,
              notifyThreadId: secondNotifyId,
            }),
          );
          assert.equal(
            NodeFS.readFileSync(
              NodePath.join(after.stateRoot, "userdata", "coordinator", "completion-wakes.json"),
              "utf8",
            ),
            "[]",
          );
          yield* service.handle(makeRunUpdatedEvent(workerId, completed, 1));
          assert.isFalse(
            yield* service.isWakePending({
              childThreadId: workerId,
              notifyThreadId: coordinatorId,
            }),
          );
        }).pipe(Effect.provide(after.layer));

        assert.lengthOf(after.sent, 0);
      }),
  );

  it.effect("setCoordinatorWake validates coordinator authority and toggles pending wakes", () =>
    Effect.gen(function* () {
      const otherProjectId = ProjectId.make("project:other");
      const coordinatorId = ThreadId.make("thread:coordinator-auth");
      const nonCoordinatorId = ThreadId.make("thread:not-coordinator");
      const workerId = ThreadId.make("thread:worker-auth");
      const otherProjectWorkerId = ThreadId.make("thread:worker-other-project");
      const runId = RunId.make("run:auth-1");

      const harness = yield* makeHarness({
        coordinatorByProject: { [PROJECT_ID]: coordinatorId, [otherProjectId]: coordinatorId },
      });
      harness.records.set(coordinatorId, { thread: makeThread(coordinatorId), runs: [] });
      harness.records.set(nonCoordinatorId, { thread: makeThread(nonCoordinatorId), runs: [] });
      harness.records.set(workerId, {
        thread: makeThread(workerId, { title: "Auth Worker" }),
        runs: [makeRun(runId, workerId, "running")],
      });
      harness.records.set(otherProjectWorkerId, {
        thread: makeThread(otherProjectWorkerId, { projectId: otherProjectId }),
        runs: [makeRun(RunId.make("run:other-1"), otherProjectWorkerId, "running")],
      });

      yield* Effect.gen(function* () {
        const service = yield* CompletionWakeService.CompletionWakeService;
        for (const tethered of [true, false]) {
          const nonCoordError = yield* service
            .setCoordinatorWake({
              childThreadId: workerId,
              notifyThreadId: nonCoordinatorId,
              tethered,
            })
            .pipe(Effect.flip);
          assert.equal(nonCoordError._tag, "ThreadTetherError");
          assert.equal(nonCoordError.reason, "not_coordinator");
        }
        const wrongProjectError = yield* service
          .setCoordinatorWake({
            childThreadId: otherProjectWorkerId,
            notifyThreadId: coordinatorId,
            tethered: true,
          })
          .pipe(Effect.flip);
        assert.equal(wrongProjectError.reason, "not_coordinator");
        const selfError = yield* service
          .setCoordinatorWake({
            childThreadId: coordinatorId,
            notifyThreadId: coordinatorId,
            tethered: true,
          })
          .pipe(Effect.flip);
        assert.equal(selfError.reason, "same_thread");
        const missingExit = yield* service
          .setCoordinatorWake({
            childThreadId: ThreadId.make("thread:missing"),
            notifyThreadId: coordinatorId,
            tethered: true,
          })
          .pipe(Effect.exit);
        assert.isTrue(Exit.isFailure(missingExit));
        const armed = yield* service.setCoordinatorWake({
          childThreadId: workerId,
          notifyThreadId: coordinatorId,
          tethered: true,
        });
        assert.isTrue(armed.tethered);
        assert.isTrue(
          yield* service.isWakePending({ childThreadId: workerId, notifyThreadId: coordinatorId }),
        );

        const detached = yield* service.setCoordinatorWake({
          childThreadId: workerId,
          notifyThreadId: coordinatorId,
          tethered: false,
        });
        assert.isFalse(detached.tethered);
        assert.isFalse(
          yield* service.isWakePending({ childThreadId: workerId, notifyThreadId: coordinatorId }),
        );
        assert.equal(harness.records.get(workerId)?.runs[0]?.status, "running");
        assert.lengthOf(harness.sent, 0);
      }).pipe(Effect.provide(harness.layer));
    }),
  );

  it.effect(
    "persistent coordinator tether wakes on every run, includes link and starter, and stops after detach",
    () =>
      Effect.gen(function* () {
        const envId = EnvironmentId.make("env-local");
        const coordinatorId = ThreadId.make("thread:coordinator-persist");
        const workerId = ThreadId.make("thread:worker-persist");
        const run1Id = RunId.make("run:persist-1");
        const run2Id = RunId.make("run:persist-2");
        const run3Id = RunId.make("run:persist-3");

        const harness = yield* makeHarness({
          coordinatorByProject: { [PROJECT_ID]: coordinatorId },
          environmentId: envId,
        });
        harness.records.set(coordinatorId, { thread: makeThread(coordinatorId), runs: [] });
        harness.records.set(workerId, {
          thread: makeThread(workerId, { title: "Builder Slice" }),
          runs: [makeRun(run1Id, workerId, "running", 1)],
          messages: [
            makeUserMessage(run1Id, workerId, {
              createdBy: "agent",
              creationSource: "mcp",
              senderThreadId: coordinatorId,
            }),
          ],
        });

        yield* Effect.gen(function* () {
          const service = yield* CompletionWakeService.CompletionWakeService;
          const armed = yield* service.setCoordinatorWake({
            childThreadId: workerId,
            notifyThreadId: coordinatorId,
            tethered: true,
          });
          assert.isTrue(armed.tethered);

          // Run 1 ends -> wakes coordinator and stays tethered
          const completed1 = makeRun(run1Id, workerId, "completed", 1);
          const msg1 = makeUserMessage(run1Id, workerId, {
            createdBy: "agent",
            creationSource: "mcp",
            senderThreadId: coordinatorId,
          });
          harness.records.set(workerId, {
            thread: makeThread(workerId, { title: "Builder Slice" }),
            runs: [completed1],
            messages: [msg1],
          });
          yield* service.handle(makeRunUpdatedEvent(workerId, completed1, 1));
          assert.isTrue(
            yield* service.isWakePending({
              childThreadId: workerId,
              notifyThreadId: coordinatorId,
            }),
          );
          assert.lengthOf(harness.sent, 1);
          assert.include(harness.sent[0]?.text ?? "", "t3-thread://v2/env-local/");
          assert.include(harness.sent[0]?.text ?? "", "Builder Slice");
          assert.include(harness.sent[0]?.text ?? "", "Started by: the coordinator.");

          // Run 2 (started directly by user) ends -> wakes coordinator again
          const completed2 = makeRun(run2Id, workerId, "completed", 2);
          const msg2 = makeUserMessage(run2Id, workerId, {
            createdBy: "user",
            creationSource: "web",
          });
          harness.records.set(workerId, {
            thread: makeThread(workerId, { title: "Builder Slice" }),
            runs: [completed1, completed2],
            messages: [msg1, msg2],
          });
          yield* service.handle(makeRunUpdatedEvent(workerId, completed2, 2));
          assert.isTrue(
            yield* service.isWakePending({
              childThreadId: workerId,
              notifyThreadId: coordinatorId,
            }),
          );
          assert.lengthOf(harness.sent, 2);
          assert.equal(harness.sent[1]?.threadId, coordinatorId);
          assert.include(harness.sent[1]?.text ?? "", "Started by: the user.");

          // Detach stops future wakes
          const detached = yield* service.setCoordinatorWake({
            childThreadId: workerId,
            notifyThreadId: coordinatorId,
            tethered: false,
          });
          assert.isFalse(detached.tethered);
          const completed3 = makeRun(run3Id, workerId, "completed", 3);
          harness.records.set(workerId, {
            thread: makeThread(workerId, { title: "Builder Slice" }),
            runs: [completed1, completed2, completed3],
            messages: [msg1, msg2, makeUserMessage(run3Id, workerId)],
          });
          yield* service.handle(makeRunUpdatedEvent(workerId, completed3, 3));
          assert.isFalse(
            yield* service.isWakePending({
              childThreadId: workerId,
              notifyThreadId: coordinatorId,
            }),
          );
          assert.lengthOf(harness.sent, 2);
        }).pipe(Effect.provide(harness.layer));
      }),
  );

  it.effect(
    "persistent coordinator tether follows coordinator changes, holds reports while archived, and skips quietly when missing or self",
    () =>
      Effect.gen(function* () {
        const coord1 = ThreadId.make("thread:coord-old");
        const coord2 = ThreadId.make("thread:coord-new");
        const workerId = ThreadId.make("thread:worker-follow");
        const run1 = RunId.make("run:follow-1");
        const run2 = RunId.make("run:follow-2");
        const run3 = RunId.make("run:follow-3");
        const run4 = RunId.make("run:follow-4");
        const run5 = RunId.make("run:follow-5");

        const harness = yield* makeHarness({
          coordinatorByProject: { [PROJECT_ID]: coord1 },
        });
        harness.records.set(coord1, { thread: makeThread(coord1), runs: [] });
        harness.records.set(coord2, { thread: makeThread(coord2), runs: [] });
        harness.records.set(workerId, {
          thread: makeThread(workerId, { title: "Follower" }),
          runs: [makeRun(run1, workerId, "running", 1)],
        });

        yield* Effect.gen(function* () {
          const service = yield* CompletionWakeService.CompletionWakeService;
          yield* service.setCoordinatorWake({
            childThreadId: workerId,
            notifyThreadId: coord1,
            tethered: true,
          });

          // Run 1 wakes coord1
          const done1 = makeRun(run1, workerId, "completed", 1);
          harness.records.set(workerId, {
            thread: makeThread(workerId, { title: "Follower" }),
            runs: [done1],
          });
          yield* service.handle(makeRunUpdatedEvent(workerId, done1, 1));
          assert.isTrue(
            yield* service.isWakePending({ childThreadId: workerId, notifyThreadId: coord1 }),
          );
          assert.lengthOf(harness.sent, 1);
          assert.equal(harness.sent[0]?.threadId, coord1);

          // Coordinator switches to coord2 and old coordinator is deleted -> tether follows coord2
          harness.coordinatorByProject[PROJECT_ID] = coord2;
          yield* service.handle(makeThreadDeletedEvent(coord1, 2));
          assert.isFalse(
            yield* service.isWakePending({ childThreadId: workerId, notifyThreadId: coord1 }),
          );
          assert.isTrue(
            yield* service.isWakePending({ childThreadId: workerId, notifyThreadId: coord2 }),
          );

          const done2 = makeRun(run2, workerId, "completed", 2);
          harness.records.set(workerId, {
            thread: makeThread(workerId, { title: "Follower" }),
            runs: [done1, done2],
          });
          yield* service.handle(makeRunUpdatedEvent(workerId, done2, 3));
          assert.isTrue(
            yield* service.isWakePending({ childThreadId: workerId, notifyThreadId: coord2 }),
          );
          assert.lengthOf(harness.sent, 2);
          assert.equal(harness.sent[1]?.threadId, coord2);

          // Coordinator archived -> report is held, keeps tether
          harness.records.set(coord2, {
            thread: makeThread(coord2, { archivedAt: NOW }),
            runs: [],
          });
          const done3 = makeRun(run3, workerId, "completed", 3);
          harness.records.set(workerId, {
            thread: makeThread(workerId, { title: "Follower" }),
            runs: [done1, done2, done3],
          });
          yield* service.handle(makeRunUpdatedEvent(workerId, done3, 4));
          assert.isTrue(
            yield* service.isWakePending({ childThreadId: workerId, notifyThreadId: coord2 }),
          );
          assert.lengthOf(harness.sent, 2);

          // Unarchiving the coordinator sends the held report once
          harness.records.set(coord2, { thread: makeThread(coord2), runs: [] });
          yield* service.handle(makeThreadUnarchivedEvent(coord2, 4));
          assert.lengthOf(harness.sent, 3);
          assert.equal(harness.sent[2]?.threadId, coord2);
          yield* service.handle(makeThreadUnarchivedEvent(coord2, 5));
          assert.lengthOf(harness.sent, 3);

          // No coordinator set -> skips quietly
          delete harness.coordinatorByProject[PROJECT_ID];
          const done4 = makeRun(run4, workerId, "completed", 4);
          harness.records.set(workerId, {
            thread: makeThread(workerId, { title: "Follower" }),
            runs: [done1, done2, done3, done4],
          });
          yield* service.handle(makeRunUpdatedEvent(workerId, done4, 5));
          assert.lengthOf(harness.sent, 3);

          // Worker itself becomes coordinator -> never wakes itself
          harness.coordinatorByProject[PROJECT_ID] = workerId;
          const done5 = makeRun(run5, workerId, "completed", 5);
          harness.records.set(workerId, {
            thread: makeThread(workerId, { title: "Follower" }),
            runs: [done1, done2, done3, done4, done5],
          });
          yield* service.handle(makeRunUpdatedEvent(workerId, done5, 6));
          assert.isFalse(
            yield* service.isWakePending({ childThreadId: workerId, notifyThreadId: workerId }),
          );
          assert.lengthOf(harness.sent, 3);
        }).pipe(Effect.provide(harness.layer));
      }),
  );

  it.effect(
    "does not double-wake for one run across a simulated restart with async thread reads",
    () =>
      Effect.gen(function* () {
        const coordId = ThreadId.make("thread:coord-restart");
        const workerId = ThreadId.make("thread:worker-restart");
        const run1 = RunId.make("run:restart-1");
        const run2 = RunId.make("run:restart-2");

        const before = yield* makeHarness({
          coordinatorByProject: { [PROJECT_ID]: coordId },
          asyncRecords: true,
        });
        before.records.set(coordId, { thread: makeThread(coordId), runs: [] });
        before.records.set(workerId, {
          thread: makeThread(workerId, { title: "Restart Worker" }),
          runs: [makeRun(run1, workerId, "running", 1)],
        });
        const done1 = makeRun(run1, workerId, "completed", 1);

        yield* Effect.gen(function* () {
          const service = yield* CompletionWakeService.CompletionWakeService;
          yield* service.setCoordinatorWake({
            childThreadId: workerId,
            notifyThreadId: coordId,
            tethered: true,
          });
          before.records.set(workerId, {
            thread: makeThread(workerId, { title: "Restart Worker" }),
            runs: [done1],
          });
          yield* service.handle(makeRunUpdatedEvent(workerId, done1, 1));
          // Drains the per-child reaction queue so delivery + persistence finish before restart.
          assert.isTrue(
            yield* service.isWakePending({ childThreadId: workerId, notifyThreadId: coordId }),
          );
        }).pipe(Effect.provide(before.layer));
        assert.lengthOf(before.sent, 1);

        // Simulated restart with same persisted store
        const after = yield* makeHarness({
          records: before.records,
          stateRoot: before.stateRoot,
          coordinatorByProject: { [PROJECT_ID]: coordId },
          asyncRecords: true,
        });
        yield* Effect.gen(function* () {
          const service = yield* CompletionWakeService.CompletionWakeService;
          assert.isTrue(
            yield* service.isWakePending({ childThreadId: workerId, notifyThreadId: coordId }),
          );

          // Replayed terminal event for run1 must NOT wake a second time
          yield* service.handle(makeRunUpdatedEvent(workerId, done1, 2));
          assert.isTrue(
            yield* service.isWakePending({ childThreadId: workerId, notifyThreadId: coordId }),
          );
          assert.lengthOf(after.sent, 0);

          // A new run after restart wakes once
          const done2 = makeRun(run2, workerId, "completed", 2, {
            usageLimitContinuationOfRunId: run1,
          });
          after.records.set(workerId, {
            thread: makeThread(workerId, { title: "Restart Worker" }),
            runs: [done1, done2],
          });
          yield* service.handle(makeRunUpdatedEvent(workerId, done2, 3));
          assert.isTrue(
            yield* service.isWakePending({ childThreadId: workerId, notifyThreadId: coordId }),
          );
          assert.lengthOf(after.sent, 1);
          assert.equal(after.sent[0]?.threadId, coordId);
          assert.include(after.sent[0]?.text ?? "", "Started by: automatic.");
        }).pipe(Effect.provide(after.layer));
      }),
  );

  it.effect(
    "migrates legacy coordinator wakes into persistent tethers while keeping non-coordinator wakes one-shot",
    () =>
      Effect.gen(function* () {
        const coord1 = ThreadId.make("thread:coord-mig-1");
        const coord2 = ThreadId.make("thread:coord-mig-2");
        const otherCaller = ThreadId.make("thread:other-caller");
        const coordChild = ThreadId.make("thread:coord-child");
        const otherChild = ThreadId.make("thread:other-child");
        const untethered = ThreadId.make("thread:untethered");
        const stateRoot = NodeFS.mkdtempSync(
          NodePath.join(NodeOS.tmpdir(), "t3-completion-wake-mig-"),
        );
        const storeDir = NodePath.join(stateRoot, "userdata", "coordinator");
        NodeFS.mkdirSync(storeDir, { recursive: true });
        NodeFS.writeFileSync(
          NodePath.join(storeDir, "completion-wakes.json"),
          JSON.stringify([
            { childThreadId: coordChild, notifyThreadId: coord1, label: "Migrated Child" },
            { childThreadId: otherChild, notifyThreadId: otherCaller, label: "One-shot Child" },
          ]),
          "utf8",
        );

        const records = new Map<ThreadId, ThreadRecordEntry>([
          [coord1, { thread: makeThread(coord1), runs: [] }],
          [coord2, { thread: makeThread(coord2), runs: [] }],
          [otherCaller, { thread: makeThread(otherCaller), runs: [] }],
          [coordChild, { thread: makeThread(coordChild, { title: "Migrated Child" }), runs: [] }],
          [otherChild, { thread: makeThread(otherChild, { title: "One-shot Child" }), runs: [] }],
          [untethered, { thread: makeThread(untethered, { title: "Untethered" }), runs: [] }],
        ]);
        const harness = yield* makeHarness({
          records,
          stateRoot,
          coordinatorByProject: { [PROJECT_ID]: coord1 },
        });

        yield* Effect.gen(function* () {
          const service = yield* CompletionWakeService.CompletionWakeService;
          assert.isTrue(
            yield* service.isWakePending({ childThreadId: coordChild, notifyThreadId: coord1 }),
          );
          assert.isTrue(
            yield* service.isWakePending({
              childThreadId: otherChild,
              notifyThreadId: otherCaller,
            }),
          );
          assert.isFalse(
            yield* service.isWakePending({ childThreadId: untethered, notifyThreadId: coord1 }),
          );

          // Migrated coordinator child wakes coord1, then follows coord2 on a second run
          const cRun1 = makeRun(RunId.make("run:mig-c1"), coordChild, "completed", 1);
          harness.records.set(coordChild, {
            thread: makeThread(coordChild, { title: "Migrated Child" }),
            runs: [cRun1],
          });
          yield* service.handle(makeRunUpdatedEvent(coordChild, cRun1, 1));
          assert.isTrue(
            yield* service.isWakePending({ childThreadId: coordChild, notifyThreadId: coord1 }),
          );
          harness.coordinatorByProject[PROJECT_ID] = coord2;
          const cRun2 = makeRun(RunId.make("run:mig-c2"), coordChild, "completed", 2);
          harness.records.set(coordChild, {
            thread: makeThread(coordChild, { title: "Migrated Child" }),
            runs: [cRun1, cRun2],
          });
          yield* service.handle(makeRunUpdatedEvent(coordChild, cRun2, 2));
          assert.isTrue(
            yield* service.isWakePending({ childThreadId: coordChild, notifyThreadId: coord2 }),
          );

          // Non-coordinator entry remains one-shot
          const oRun1 = makeRun(RunId.make("run:mig-o1"), otherChild, "completed", 1);
          harness.records.set(otherChild, {
            thread: makeThread(otherChild, { title: "One-shot Child" }),
            runs: [oRun1],
          });
          yield* service.handle(makeRunUpdatedEvent(otherChild, oRun1, 3));
          assert.isFalse(
            yield* service.isWakePending({
              childThreadId: otherChild,
              notifyThreadId: otherCaller,
            }),
          );
          const oRun2 = makeRun(RunId.make("run:mig-o2"), otherChild, "completed", 2);
          harness.records.set(otherChild, {
            thread: makeThread(otherChild, { title: "One-shot Child" }),
            runs: [oRun1, oRun2],
          });
          yield* service.handle(makeRunUpdatedEvent(otherChild, oRun2, 4));
          assert.isFalse(
            yield* service.isWakePending({
              childThreadId: otherChild,
              notifyThreadId: otherCaller,
            }),
          );

          // Thread with no entry is not migrated
          const uRun1 = makeRun(RunId.make("run:mig-u1"), untethered, "completed", 1);
          harness.records.set(untethered, {
            thread: makeThread(untethered, { title: "Untethered" }),
            runs: [uRun1],
          });
          yield* service.handle(makeRunUpdatedEvent(untethered, uRun1, 5));
          assert.isFalse(
            yield* service.isWakePending({ childThreadId: untethered, notifyThreadId: coord2 }),
          );

          assert.deepEqual(
            harness.sent.map((m) => [m.senderThreadId, m.threadId]),
            [
              [coordChild, coord1],
              [coordChild, coord2],
              [otherChild, otherCaller],
            ],
          );
        }).pipe(Effect.provide(harness.layer));
      }),
  );

  it.effect(
    "tethering an already-terminal thread via setCoordinatorWake arms future runs without waking for the old run",
    () =>
      Effect.gen(function* () {
        const coordId = ThreadId.make("thread:coord-terminal");
        const workerId = ThreadId.make("thread:worker-terminal");
        const oldRun = makeRun(RunId.make("run:old-1"), workerId, "completed", 1);
        const nextRun = makeRun(RunId.make("run:next-2"), workerId, "completed", 2);

        const harness = yield* makeHarness({
          coordinatorByProject: { [PROJECT_ID]: coordId },
        });
        harness.records.set(coordId, { thread: makeThread(coordId), runs: [] });
        harness.records.set(workerId, {
          thread: makeThread(workerId, { title: "Manual Thread" }),
          runs: [oldRun],
        });

        yield* Effect.gen(function* () {
          const service = yield* CompletionWakeService.CompletionWakeService;
          const armed = yield* service.setCoordinatorWake({
            childThreadId: workerId,
            notifyThreadId: coordId,
            tethered: true,
          });
          assert.isTrue(armed.tethered);
          assert.lengthOf(harness.sent, 0);

          // A replayed event for the already-finished run does not wake
          yield* service.handle(makeRunUpdatedEvent(workerId, oldRun, 1));
          yield* service.isWakePending({ childThreadId: workerId, notifyThreadId: coordId });
          assert.lengthOf(harness.sent, 0);

          // A subsequent run wakes the coordinator
          harness.records.set(workerId, {
            thread: makeThread(workerId, { title: "Manual Thread" }),
            runs: [oldRun, nextRun],
          });
          yield* service.handle(makeRunUpdatedEvent(workerId, nextRun, 2));
          yield* service.isWakePending({ childThreadId: workerId, notifyThreadId: coordId });
          assert.lengthOf(harness.sent, 1);
          assert.equal(harness.sent[0]?.threadId, coordId);
        }).pipe(Effect.provide(harness.layer));
      }),
  );
});
