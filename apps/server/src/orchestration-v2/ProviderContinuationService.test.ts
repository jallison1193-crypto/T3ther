import { assert, describe, it } from "@effect/vitest";
import {
  CommandId,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderThreadId,
  RunId,
  ThreadId,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2Notification,
  type OrchestrationV2StoredEvent,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ProviderContinuationRequests from "@t3tools/provider-core/server/ProviderContinuationRequests";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProviderContinuationService from "./ProviderContinuationService.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";

const threadId = ThreadId.make("thread-provider-continuation");
const providerThreadId = ProviderThreadId.make("provider-thread-continuation");
const driver = ProviderDriverKind.make("continuation-test");
const parentRunId = RunId.make("run-provider-continuation-parent");
const delegatedMessageId = MessageId.make("message-provider-continuation-delegated");
const projection = {
  thread: { archivedAt: null, deletedAt: null },
  runs: [],
  messages: [],
  providerThreads: [],
} as unknown as OrchestrationV2ThreadProjection;

const layerSessions = Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({});

const request = (
  dispatchIfCurrent?: ProviderContinuationRequests.ProviderContinuationRequest["dispatchIfCurrent"],
  detail: string | null = null,
): ProviderContinuationRequests.ProviderContinuationRequest => ({
  threadId,
  providerThreadId,
  driver,
  detail,
  ...(dispatchIfCurrent === undefined ? {} : { dispatchIfCurrent }),
});

const delegatedProjection = (disposition: "open" | "stopped" | "disposed" = "open") =>
  ({
    ...projection,
    runs: [
      {
        id: parentRunId,
        delegatedCompletion: {
          disposition,
          nextGeneration: 2,
          delivery: {
            generation: 1,
            messageId: delegatedMessageId,
            taskIds: ["node-provider-continuation-first", "node-provider-continuation-second"],
          },
        },
      },
    ],
  }) as unknown as OrchestrationV2ThreadProjection;

const makeGuard = Effect.fnUntraced(function* (completed?: Deferred.Deferred<void>) {
  const generation = yield* Ref.make(0);
  const permit = yield* Semaphore.make(1);
  const capture = Effect.gen(function* () {
    const captured = yield* Ref.updateAndGet(generation, (value) => value + 1);
    return <A, E, R>(effect: Effect.Effect<A, E, R>) =>
      permit
        .withPermit(
          Effect.gen(function* () {
            if ((yield* Ref.get(generation)) !== captured) return Option.none();
            return Option.some(yield* effect);
          }),
        )
        .pipe(
          completed === undefined
            ? (effect) => effect
            : Effect.ensuring(Deferred.succeed(completed, undefined)),
        );
  });
  return {
    capture,
    invalidate: permit.withPermit(Ref.update(generation, (value) => value + 1)),
  };
});

function layerTest(input: {
  readonly dispatched: Queue.Queue<unknown>;
  readonly getThreadRecords: () => Effect.Effect<OrchestrationV2ThreadProjection>;
  readonly beforeDispatch?: (threadId: ThreadId) => Effect.Effect<void>;
  /** Runs the thread creates while the worker watches it. */
  readonly createdRuns?: Queue.Queue<RunId>;
  /** Existing runs that change status while the worker watches. */
  readonly updatedRuns?: Queue.Queue<{ readonly id: RunId; readonly status: string }>;
  /** Thread lifecycle events while the worker watches. */
  readonly threadEvents?: Queue.Queue<"thread.archived" | "thread.deleted">;
  readonly keepOpen?: ProviderSessionManager.ProviderSessionManagerV2Shape["keepOpen"];
}) {
  const runEvents = (type: string, runs: Queue.Queue<{ readonly id: RunId; status: string }>) =>
    Stream.fromQueue(runs).pipe(
      Stream.map(
        (payload) => ({ event: { type, payload } }) as unknown as OrchestrationV2StoredEvent,
      ),
    );
  const layerThreads = Layer.mock(ThreadManagementService.ThreadManagementService)({
    getThreadRecords: input.getThreadRecords,
    streamStoredEventsFrom: (filter) => {
      if (filter?.eventType === "thread.archived" || filter?.eventType === "thread.deleted") {
        return input.threadEvents === undefined
          ? Stream.never
          : Stream.fromQueue(input.threadEvents).pipe(
              Stream.map((type) => ({ event: { type } }) as unknown as OrchestrationV2StoredEvent),
            );
      }
      if (filter?.eventType === "run.updated") {
        return input.updatedRuns === undefined
          ? Stream.never
          : runEvents("run.updated", input.updatedRuns);
      }
      return input.createdRuns === undefined
        ? Stream.never
        : Stream.fromQueue(input.createdRuns).pipe(
            Stream.map(
              (id) =>
                ({
                  event: { type: "run.created", payload: { id, status: "running" } },
                }) as unknown as OrchestrationV2StoredEvent,
            ),
          );
    },
    dispatch: (command) =>
      (
        ("threadId" in command ? input.beforeDispatch?.(command.threadId) : undefined) ??
        Effect.void
      ).pipe(Effect.andThen(Queue.offer(input.dispatched, command)), Effect.as({} as never)),
  });
  const layerWorker = ProviderContinuationService.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        IdAllocator.layer,
        ProviderContinuationRequests.layer,
        layerThreads,
        Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({
          keepOpen: input.keepOpen ?? (() => Effect.void),
        }),
      ),
    ),
  );
  return Layer.merge(ProviderContinuationRequests.layer, layerWorker);
}

describe("ProviderContinuationService", () => {
  it.effect("recovers an unaccepted persisted steer using the same delivery identity", () =>
    Effect.gen(function* () {
      const dispatched = yield* Queue.unbounded<unknown>();
      const original = delegatedProjection();
      const interruptedRunId = RunId.make("interrupted-mailbox-run");
      const recovered = {
        ...original,
        runs: [
          ...original.runs,
          {
            id: interruptedRunId,
            status: "interrupted",
            userMessageId: MessageId.make("original-user-input"),
          },
        ],
        messages: [
          {
            id: delegatedMessageId,
            runId: interruptedRunId,
            delegatedCompletion: { parentRunId, generation: 1, taskIds: [] },
          },
        ],
      } as unknown as OrchestrationV2ThreadProjection;
      yield* Effect.gen(function* () {
        const requests = yield* ProviderContinuationRequests.ProviderContinuationRequests;
        yield* requests.offer({
          threadId,
          providerThreadId,
          driver,
          detail: null,
          delivery: "message_text",
          delegatedCompletion: { parentRunId, generation: 1, messageId: delegatedMessageId },
        });
        const command = (yield* Queue.take(dispatched)) as {
          messageId: MessageId;
          delegatedCompletion: { generation: number; taskIds: readonly string[] };
        };
        assert.equal(command.messageId, delegatedMessageId);
        assert.equal(command.delegatedCompletion.generation, 1);
        assert.equal(command.delegatedCompletion.taskIds.length, 2);
      }).pipe(
        Effect.provide(
          layerTest({ dispatched, getThreadRecords: () => Effect.succeed(recovered) }),
        ),
        Effect.scoped,
      );
    }),
  );

  it.effect("delivers a message_text wake as a real prompt, not a buffered wake", () => {
    return Effect.gen(function* () {
      const dispatched = yield* Queue.unbounded<unknown>();
      yield* Effect.gen(function* () {
        const requests = yield* ProviderContinuationRequests.ProviderContinuationRequests;
        yield* requests.offer({
          threadId,
          providerThreadId,
          driver,
          detail: "Delegated task completed.",
          notification: {
            source: { kind: "monitor" },
            outcome: "updated",
            summary: "Monitor updated",
          },
          delivery: "message_text",
        });
        const command = (yield* Queue.take(dispatched)) as {
          readonly creationSource: string;
          readonly text: string;
          readonly notification: OrchestrationV2Notification;
        };
        assert.notEqual(command.creationSource, "provider");
        assert.equal(command.creationSource, "server");
        assert.equal(command.text, "Delegated task completed.");
        assert.deepEqual(command.notification, {
          source: { kind: "monitor" },
          outcome: "updated",
          summary: "Monitor updated",
        });
      }).pipe(
        Effect.provide(
          layerTest({ dispatched, getThreadRecords: () => Effect.succeed(projection) }),
        ),
        Effect.scoped,
      );
    });
  });

  it.effect("dispatches a current delegated completion as one server-owned queued message", () => {
    return Effect.gen(function* () {
      const dispatched = yield* Queue.unbounded<unknown>();
      yield* Effect.gen(function* () {
        const requests = yield* ProviderContinuationRequests.ProviderContinuationRequests;
        yield* requests.offer({
          threadId,
          providerThreadId,
          driver,
          detail: null,
          delivery: "message_text",
          delegatedCompletion: {
            parentRunId,
            generation: 1,
            messageId: delegatedMessageId,
          },
        });
        const command = (yield* Queue.take(dispatched)) as {
          readonly createdBy: string;
          readonly creationSource: string;
          readonly delegatedCompletion: {
            readonly generation: number;
            readonly parentRunId: RunId;
            readonly taskIds: ReadonlyArray<string>;
          };
          readonly dispatchMode: { readonly type: string };
          readonly messageId: MessageId;
          readonly text: string;
        };
        assert.equal(command.createdBy, "agent");
        assert.equal(command.creationSource, "server");
        assert.deepEqual(command.dispatchMode, { type: "queue_after_active" });
        assert.equal(command.messageId, delegatedMessageId);
        assert.equal(command.delegatedCompletion.parentRunId, parentRunId);
        assert.equal(command.delegatedCompletion.generation, 1);
        assert.deepEqual(command.delegatedCompletion.taskIds, [
          "node-provider-continuation-first",
          "node-provider-continuation-second",
        ]);
        assert.include(command.text, "task_status");
      }).pipe(
        Effect.provide(
          layerTest({
            dispatched,
            getThreadRecords: () => Effect.succeed(delegatedProjection()),
          }),
        ),
        Effect.scoped,
      );
    });
  });

  it.effect(
    "a project-disabled instance refuses a delegated-completion wake exactly once, disposes it, and never retries",
    () => {
      return Effect.gen(function* () {
        const attempts = yield* Ref.make(0);
        const cleared = yield* Ref.make(false);
        const disposed = yield* Queue.unbounded<unknown>();
        const layerThreads = Layer.mock(ThreadManagementService.ThreadManagementService)({
          getThreadRecords: () => Effect.succeed(delegatedProjection()),
          dispatch: (command) => {
            if ((command as { type: string }).type === "message.dispatch") {
              return Ref.update(attempts, (count) => count + 1).pipe(
                Effect.andThen(
                  Effect.fail(
                    new ThreadManagementService.ThreadManagementProviderInstanceDisabledError({
                      projectId: ProjectId.make("project-provider-continuation-disabled"),
                      instanceId: ProviderInstanceId.make(
                        "instance-provider-continuation-disabled",
                      ),
                    }) as never,
                  ),
                ),
              );
            }
            return Queue.offer(disposed, command).pipe(Effect.as({} as never));
          },
        });
        const layerWorker = ProviderContinuationService.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              IdAllocator.layer,
              ProviderContinuationRequests.layer,
              layerThreads,
              layerSessions,
            ),
          ),
        );

        yield* Effect.gen(function* () {
          const requests = yield* ProviderContinuationRequests.ProviderContinuationRequests;
          yield* requests.offer({
            threadId,
            providerThreadId,
            driver,
            detail: null,
            delivery: "message_text",
            clearIfCurrent: () => Ref.set(cleared, true),
            delegatedCompletion: {
              parentRunId,
              generation: 1,
              messageId: delegatedMessageId,
            },
          });
          yield* Effect.yieldNow;
          assert.equal(yield* Ref.get(attempts), 1);
          assert.isTrue(yield* Ref.get(cleared));

          const dispositions = (yield* Queue.takeAll(disposed)) as ReadonlyArray<{
            type: string;
            taskId: string;
          }>;
          assert.deepEqual(
            dispositions.map((command) => command.taskId),
            ["node-provider-continuation-first", "node-provider-continuation-second"],
          );
          for (const command of dispositions) {
            assert.equal(command.type, "delegated_task.completion-delivery.dispose");
          }

          yield* TestClock.adjust("1 hour");
          yield* Effect.yieldNow;
          assert.equal(yield* Ref.get(attempts), 1);
          assert.equal(yield* Queue.size(disposed), 0);
        }).pipe(
          Effect.provide(Layer.merge(ProviderContinuationRequests.layer, layerWorker)),
          Effect.scoped,
        );
      });
    },
  );

  it.effect(
    "clears the adapter's sticky continuation flag when a non-delegated wake is refused",
    () => {
      return Effect.gen(function* () {
        const requested = yield* Ref.make(true);
        const layerThreads = Layer.mock(ThreadManagementService.ThreadManagementService)({
          getThreadRecords: () => Effect.succeed(projection),
          dispatch: () =>
            Effect.fail(
              new ThreadManagementService.ThreadManagementProviderInstanceDisabledError({
                projectId: ProjectId.make("project-provider-continuation-disabled"),
                instanceId: ProviderInstanceId.make("instance-provider-continuation-disabled"),
              }) as never,
            ),
        });
        const layerWorker = ProviderContinuationService.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              IdAllocator.layer,
              ProviderContinuationRequests.layer,
              layerThreads,
              layerSessions,
            ),
          ),
        );

        // ACP clears its sticky continuation flag on raw dispatch failure; pre-recovery would prevent that cleanup.
        const dispatchIfCurrent = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
          Effect.gen(function* () {
            const exit = yield* Effect.exit(effect);
            if (Exit.isFailure(exit)) {
              yield* Ref.set(requested, false);
              return yield* Effect.failCause(exit.cause);
            }
            return Option.some(exit.value);
          });

        yield* Effect.gen(function* () {
          const requests = yield* ProviderContinuationRequests.ProviderContinuationRequests;
          yield* requests.offer(request(dispatchIfCurrent));
          yield* Effect.yieldNow;
          yield* Effect.yieldNow;
          assert.isFalse(
            yield* Ref.get(requested),
            "a disabled instance must still clear the adapter's sticky offer flag",
          );
        }).pipe(
          Effect.provide(Layer.merge(ProviderContinuationRequests.layer, layerWorker)),
          Effect.scoped,
        );
      });
    },
  );

  it.effect(
    "clears a sticky continuation offer for an adapter whose dispatchIfCurrent does not self-clear on failure",
    () => {
      return Effect.gen(function* () {
        const wakeHeld = yield* Ref.make(true);
        const layerThreads = Layer.mock(ThreadManagementService.ThreadManagementService)({
          getThreadRecords: () => Effect.succeed(projection),
          dispatch: () =>
            Effect.fail(
              new ThreadManagementService.ThreadManagementProviderInstanceDisabledError({
                projectId: ProjectId.make("project-provider-continuation-disabled"),
                instanceId: ProviderInstanceId.make("instance-provider-continuation-disabled"),
              }) as never,
            ),
        });
        const layerWorker = ProviderContinuationService.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              IdAllocator.layer,
              ProviderContinuationRequests.layer,
              layerThreads,
              layerSessions,
            ),
          ),
        );

        // Muse forwards dispatch failures unchanged; clearIfCurrent must release its sticky wake flag.
        const dispatchIfCurrent = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
          Effect.asSome(effect);

        yield* Effect.gen(function* () {
          const requests = yield* ProviderContinuationRequests.ProviderContinuationRequests;
          yield* requests.offer({
            ...request(dispatchIfCurrent),
            clearIfCurrent: () => Ref.set(wakeHeld, false),
          });
          yield* Effect.yieldNow;
          yield* Effect.yieldNow;
          assert.isFalse(
            yield* Ref.get(wakeHeld),
            "a disabled instance must clear the offer via the explicit callback " +
              "when the adapter itself does not clear on dispatch failure",
          );
        }).pipe(
          Effect.provide(Layer.merge(ProviderContinuationRequests.layer, layerWorker)),
          Effect.scoped,
        );
      });
    },
  );

  it.effect(
    "clears a sticky continuation offer when a non-delegated wake dispatch fails generically",
    () => {
      return Effect.gen(function* () {
        const cleared = yield* Deferred.make<void>();
        const layerThreads = Layer.mock(ThreadManagementService.ThreadManagementService)({
          getThreadRecords: () => Effect.succeed(projection),
          dispatch: (command) =>
            Effect.fail(
              new Orchestrator.OrchestratorDispatchError({
                commandId: CommandId.make(String(command.commandId)),
                commandType: command.type,
                cause: new Error("SQLITE_FULL: database or disk is full"),
              }),
            ),
        });
        const layerWorker = ProviderContinuationService.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              IdAllocator.layer,
              ProviderContinuationRequests.layer,
              layerThreads,
              layerSessions,
            ),
          ),
        );

        yield* Effect.gen(function* () {
          const requests = yield* ProviderContinuationRequests.ProviderContinuationRequests;
          yield* requests.offer({
            ...request(),
            clearIfCurrent: () => Deferred.succeed(cleared, undefined),
          });
          yield* Deferred.await(cleared);
        }).pipe(
          Effect.provide(Layer.merge(ProviderContinuationRequests.layer, layerWorker)),
          Effect.scoped,
        );
      });
    },
  );

  it.effect(
    "drops stopped and disposed delegated completions instead of reviving them after recovery",
    () => {
      return Effect.gen(function* () {
        for (const disposition of ["stopped", "disposed"] as const) {
          const dispatched = yield* Queue.unbounded<unknown>();
          yield* Effect.gen(function* () {
            const requests = yield* ProviderContinuationRequests.ProviderContinuationRequests;
            yield* requests.offer({
              threadId,
              providerThreadId,
              driver,
              detail: null,
              delivery: "message_text",
              delegatedCompletion: {
                parentRunId,
                generation: 1,
                messageId: delegatedMessageId,
              },
            });
            yield* Effect.yieldNow;
            yield* Effect.yieldNow;
            assert.isTrue(Option.isNone(yield* Queue.poll(dispatched)));
          }).pipe(
            Effect.provide(
              layerTest({
                dispatched,
                getThreadRecords: () => Effect.succeed(delegatedProjection(disposition)),
              }),
            ),
            Effect.scoped,
          );
        }
      });
    },
  );

  it.effect("does not redispatch a persisted delegated completion message during recovery", () => {
    return Effect.gen(function* () {
      const dispatched = yield* Queue.unbounded<unknown>();
      yield* Effect.gen(function* () {
        const requests = yield* ProviderContinuationRequests.ProviderContinuationRequests;
        yield* requests.offer({
          threadId,
          providerThreadId,
          driver,
          detail: null,
          delivery: "message_text",
          delegatedCompletion: {
            parentRunId,
            generation: 1,
            messageId: delegatedMessageId,
          },
        });
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;
        assert.isTrue(Option.isNone(yield* Queue.poll(dispatched)));
      }).pipe(
        Effect.provide(
          layerTest({
            dispatched,
            getThreadRecords: () =>
              Effect.succeed({
                ...delegatedProjection(),
                messages: [{ id: delegatedMessageId }],
              } as unknown as OrchestrationV2ThreadProjection),
          }),
        ),
        Effect.scoped,
      );
    });
  });

  it.effect("dispatches a current request exactly once", () => {
    return Effect.gen(function* () {
      const dispatched = yield* Queue.unbounded<unknown>();
      yield* Effect.gen(function* () {
        const requests = yield* ProviderContinuationRequests.ProviderContinuationRequests;
        yield* requests.offer(request());
        yield* Queue.take(dispatched);
        yield* Effect.yieldNow;
        assert.isTrue(Option.isNone(yield* Queue.poll(dispatched)));
      }).pipe(
        Effect.provide(
          layerTest({ dispatched, getThreadRecords: () => Effect.succeed(projection) }),
        ),
        Effect.scoped,
      );
    });
  });

  // Default settings never arm limitRecovery, so the failed run itself has to hold the wake.
  const limitedRun = RunId.make("run-provider-continuation-unarmed");
  const limitedProjection = (resetAt: string | null) =>
    ({
      thread: { archivedAt: null, deletedAt: null, limitRecovery: null },
      providerThreads: [],
      runs: [{ id: limitedRun, threadId, ordinal: 1, status: "failed", rootNodeId: "root" }],
      turnItems: [
        {
          type: "error",
          status: "failed",
          runId: limitedRun,
          nodeId: "root",
          failure: { class: "usage_limit", message: "Out of quota.", resetAt },
          ordinal: 1,
          updatedAt: DateTime.makeUnsafe(0),
        },
      ],
      messages: [],
    }) as unknown as OrchestrationV2ThreadProjection;

  it.effect.each([
    ["before its reset", "1970-01-01T01:00:00.000Z"],
    ["with no known reset", null],
  ] as const)("holds a background wake %s with no limit recovery armed", ([, resetAt]) =>
    Effect.gen(function* () {
      const dispatched = yield* Queue.unbounded<unknown>();
      const cleared = yield* Ref.make(false);
      yield* Effect.gen(function* () {
        const requests = yield* ProviderContinuationRequests.ProviderContinuationRequests;
        yield* requests.offer({ ...request(), clearIfCurrent: () => Ref.set(cleared, true) });
        yield* TestClock.adjust("30 minutes");
        assert.isTrue(Option.isNone(yield* Queue.poll(dispatched)));
        assert.isFalse(yield* Ref.get(cleared));
      }).pipe(
        Effect.provide(
          layerTest({
            dispatched,
            getThreadRecords: () => Effect.succeed(limitedProjection(resetAt)),
          }),
        ),
        Effect.scoped,
      );
    }),
  );

  it.effect("delivers a background wake once the usage limit has reset", () =>
    Effect.gen(function* () {
      const dispatched = yield* Queue.unbounded<unknown>();
      yield* TestClock.adjust("2 hours");
      yield* Effect.gen(function* () {
        const requests = yield* ProviderContinuationRequests.ProviderContinuationRequests;
        yield* requests.offer(request());
        const command = (yield* Queue.take(dispatched)) as { readonly type: string };
        assert.equal(command.type, "message.dispatch");
      }).pipe(
        Effect.provide(
          layerTest({
            dispatched,
            getThreadRecords: () => Effect.succeed(limitedProjection("1970-01-01T01:00:00.000Z")),
          }),
        ),
        Effect.scoped,
      );
    }),
  );

  // Arms auto-resume for the limited run the way the recovery worker's sweep does.
  const armRecovery = (limited: OrchestrationV2ThreadProjection, resetAt: string) =>
    ({
      ...limited,
      thread: {
        ...limited.thread,
        limitRecovery: { runId: limitedRun, resetAt, autoResume: true, snooze: false },
      },
    }) as unknown as OrchestrationV2ThreadProjection;

  it.effect.each(["before the wake", "while the wake is held", "before a late wake"] as const)(
    "leaves a held wake to auto-resume when recovery is armed %s",
    (armed) =>
      Effect.gen(function* () {
        const dispatched = yield* Queue.unbounded<unknown>();
        const createdRuns = yield* Queue.unbounded<RunId>();
        const cleared = yield* Ref.make(false);
        const resetAt = "1970-01-01T01:00:00.000Z";
        const limited = limitedProjection(resetAt);
        let current = armed === "while the wake is held" ? limited : armRecovery(limited, resetAt);
        if (armed === "before a late wake") yield* TestClock.adjust("2 hours");
        yield* Effect.gen(function* () {
          const requests = yield* ProviderContinuationRequests.ProviderContinuationRequests;
          yield* requests.offer({ ...request(), clearIfCurrent: () => Ref.set(cleared, true) });
          yield* TestClock.adjust("30 minutes");
          current = armRecovery(limited, resetAt);
          yield* TestClock.adjust("2 hours");
          assert.isTrue(
            Option.isNone(yield* Queue.poll(dispatched)),
            "a wake at the reset would make auto-resume skip",
          );
          const resumed = RunId.make("run-provider-continuation-resumed");
          current = {
            ...current,
            runs: [
              ...current.runs,
              { ...current.runs[0]!, id: resumed, ordinal: 2, status: "starting" },
            ],
          };
          yield* Queue.offer(createdRuns, resumed);
          assert.propertyVal(yield* Queue.take(dispatched), "creationSource", "provider");
          assert.isFalse(yield* Ref.get(cleared), "clearing the latch would discard output");
        }).pipe(
          Effect.provide(
            layerTest({
              dispatched,
              createdRuns,
              getThreadRecords: () => Effect.sync(() => current),
            }),
          ),
          Effect.scoped,
        );
      }),
  );

  it.effect.each([
    ["already queued", true],
    ["queued after the hold began", false],
  ] as const)("releases a held wake when a run %s starts", ([, queuedAtHold]) =>
    Effect.gen(function* () {
      const dispatched = yield* Queue.unbounded<unknown>();
      const updatedRuns = yield* Queue.unbounded<{ readonly id: RunId; status: string }>();
      const createdRuns = yield* Queue.unbounded<RunId>();
      const queued = RunId.make("run-provider-continuation-queued");
      const limited = limitedProjection(null);
      const withQueued = (status: string) =>
        ({
          ...limited,
          runs: [
            ...limited.runs,
            { ...limited.runs[0]!, id: queued, ordinal: 2, status, startedAt: null },
          ],
        }) as unknown as OrchestrationV2ThreadProjection;
      let current = queuedAtHold ? withQueued("queued") : limited;
      yield* Effect.gen(function* () {
        const requests = yield* ProviderContinuationRequests.ProviderContinuationRequests;
        yield* requests.offer(request());
        yield* TestClock.adjust("1 minute");
        current = withQueued("queued");
        if (!queuedAtHold) yield* Queue.offer(createdRuns, queued);
        yield* Queue.offer(updatedRuns, { id: queued, status: "queued" });
        yield* TestClock.adjust("1 minute");
        assert.isTrue(Option.isNone(yield* Queue.poll(dispatched)));
        current = withQueued("starting");
        yield* Queue.offer(updatedRuns, { id: queued, status: "starting" });
        assert.propertyVal(yield* Queue.take(dispatched), "creationSource", "provider");
      }).pipe(
        Effect.provide(
          layerTest({
            dispatched,
            createdRuns,
            updatedRuns,
            getThreadRecords: () => Effect.sync(() => current),
          }),
        ),
        Effect.scoped,
      );
    }),
  );

  it.effect.each([
    ["replayed", "failed"],
    ["released", "rolled_back"],
  ] as const)(
    "keeps the provider session open while it holds a buffered wake, until it is %s",
    ([, limitedStatus]) =>
      Effect.gen(function* () {
        const dispatched = yield* Queue.unbounded<unknown>();
        const createdRuns = yield* Queue.unbounded<RunId>();
        const opened = yield* Deferred.make<ProviderSessionId>();
        const closed = yield* Deferred.make<void>();
        const limited = {
          ...onProvider(limitedProjection(null), providerInstanceId, providerThreadId),
          providerThreads: [
            { id: providerThreadId, providerInstanceId, providerSessionId: sessionId },
          ],
        } as unknown as OrchestrationV2ThreadProjection;
        let current = limited;
        yield* Effect.gen(function* () {
          const requests = yield* ProviderContinuationRequests.ProviderContinuationRequests;
          yield* requests.offer(request());
          assert.equal(yield* Deferred.await(opened), sessionId);
          yield* TestClock.adjust("30 days");
          assert.isFalse(yield* Deferred.isDone(closed));
          const next = RunId.make("run-provider-continuation-next-turn");
          current = {
            ...limited,
            runs: [
              { ...limited.runs[0]!, status: limitedStatus },
              { ...limited.runs[0]!, id: next, ordinal: 2, status: "running" },
            ],
          };
          yield* Queue.offer(createdRuns, next);
          yield* Deferred.await(closed);
        }).pipe(
          Effect.provide(
            layerTest({
              dispatched,
              createdRuns,
              getThreadRecords: () => Effect.sync(() => current),
              keepOpen: (providerSessionId) =>
                Effect.acquireRelease(Deferred.succeed(opened, providerSessionId), () =>
                  Deferred.succeed(closed, undefined),
                ).pipe(Effect.asVoid),
            }),
          ),
          Effect.scoped,
        );
      }),
  );

  const providerInstanceId = ProviderInstanceId.make("instance-provider-continuation");
  const otherInstanceId = ProviderInstanceId.make("instance-provider-continuation-other");
  const otherProviderThreadId = ProviderThreadId.make("provider-thread-continuation-other");
  const sessionId = ProviderSessionId.make("session-provider-continuation");
  const onProvider = (
    base: OrchestrationV2ThreadProjection,
    instanceId: ProviderInstanceId,
    activeProviderThreadId: ProviderThreadId,
  ) =>
    ({
      ...base,
      thread: { ...base.thread, modelSelection: { instanceId }, activeProviderThreadId },
      providerThreads: [{ id: providerThreadId, providerInstanceId, providerSessionId: sessionId }],
    }) as unknown as OrchestrationV2ThreadProjection;

  // Holds a buffered wake and reports when its latch and its session are let go.
  const holdBufferedWake = Effect.fnUntraced(function* () {
    const dispatched = yield* Queue.unbounded<unknown>();
    const createdRuns = yield* Queue.unbounded<RunId>();
    const updatedRuns = yield* Queue.unbounded<{ readonly id: RunId; status: string }>();
    const threadEvents = yield* Queue.unbounded<"thread.archived" | "thread.deleted">();
    const opened = yield* Deferred.make<void>();
    const closed = yield* Deferred.make<void>();
    const released = yield* Deferred.make<void>();
    return {
      dispatched,
      createdRuns,
      updatedRuns,
      threadEvents,
      opened,
      closed,
      released,
      offer: Effect.flatMap(ProviderContinuationRequests.ProviderContinuationRequests, (requests) =>
        requests.offer({
          ...request(),
          clearIfCurrent: () => Deferred.succeed(released, undefined),
        }),
      ),
      layer: (current: () => OrchestrationV2ThreadProjection) =>
        layerTest({
          dispatched,
          createdRuns,
          updatedRuns,
          threadEvents,
          getThreadRecords: () => Effect.sync(current),
          keepOpen: () =>
            Effect.acquireRelease(Deferred.succeed(opened, undefined), () =>
              Deferred.succeed(closed, undefined),
            ).pipe(Effect.asVoid),
        }),
    };
  });

  const resumedRun = (base: OrchestrationV2ThreadProjection, id: RunId) =>
    ({
      ...base,
      runs: [...base.runs, { ...base.runs[0]!, id, ordinal: 2, status: "running" }],
    }) as unknown as OrchestrationV2ThreadProjection;

  it.effect.each([
    ["another provider", otherInstanceId, otherProviderThreadId],
    ["another provider before its first run there", otherInstanceId, providerThreadId],
    ["another provider thread", providerInstanceId, otherProviderThreadId],
  ] as const)(
    "drops a held buffered wake when the thread has moved to %s",
    ([, instanceId, activeProviderThreadId]) =>
      Effect.gen(function* () {
        const hold = yield* holdBufferedWake();
        const limited = onProvider(limitedProjection(null), providerInstanceId, providerThreadId);
        let current = limited;
        yield* Effect.gen(function* () {
          yield* hold.offer;
          yield* Deferred.await(hold.opened);
          const next = RunId.make("run-provider-continuation-switched");
          current = resumedRun(onProvider(limited, instanceId, activeProviderThreadId), next);
          yield* Queue.offer(hold.createdRuns, next);
          yield* Deferred.await(hold.released);
          yield* Deferred.await(hold.closed);
          assert.isTrue(Option.isNone(yield* Queue.poll(hold.dispatched)));
        }).pipe(Effect.provide(hold.layer(() => current)), Effect.scoped);
      }),
  );

  it.effect("drops a held buffered wake at the reset when the provider was switched", () =>
    Effect.gen(function* () {
      const hold = yield* holdBufferedWake();
      const limited = onProvider(
        limitedProjection("1970-01-01T01:00:00.000Z"),
        providerInstanceId,
        providerThreadId,
      );
      let current = limited;
      yield* Effect.gen(function* () {
        yield* hold.offer;
        yield* Deferred.await(hold.opened);
        current = onProvider(limited, otherInstanceId, providerThreadId);
        yield* TestClock.adjust("2 hours");
        yield* Deferred.await(hold.released);
        yield* Deferred.await(hold.closed);
        assert.isTrue(Option.isNone(yield* Queue.poll(hold.dispatched)));
      }).pipe(Effect.provide(hold.layer(() => current)), Effect.scoped);
    }),
  );

  it.effect.each([
    ["thread.archived", "archivedAt"],
    ["thread.deleted", "deletedAt"],
  ] as const)("releases a held wake on %s", ([eventType, field]) =>
    Effect.gen(function* () {
      const hold = yield* holdBufferedWake();
      const limited = onProvider(limitedProjection(null), providerInstanceId, providerThreadId);
      let current = limited;
      yield* Effect.gen(function* () {
        yield* hold.offer;
        yield* Deferred.await(hold.opened);
        // Replayed history: an archive that has since been undone keeps the hold.
        yield* Queue.offer(hold.threadEvents, eventType);
        yield* TestClock.adjust("1 minute");
        assert.isFalse(yield* Deferred.isDone(hold.released));
        current = {
          ...limited,
          thread: { ...limited.thread, [field]: DateTime.makeUnsafe(0) },
        };
        yield* Queue.offer(hold.threadEvents, eventType);
        yield* Deferred.await(hold.released);
        yield* Deferred.await(hold.closed);
        assert.isTrue(Option.isNone(yield* Queue.poll(hold.dispatched)));
      }).pipe(Effect.provide(hold.layer(() => current)), Effect.scoped);
    }),
  );

  it.effect("releases a held wake as soon as the limited run is rolled back", () =>
    Effect.gen(function* () {
      const hold = yield* holdBufferedWake();
      const limited = onProvider(limitedProjection(null), providerInstanceId, providerThreadId);
      let current = limited;
      yield* Effect.gen(function* () {
        yield* hold.offer;
        yield* Deferred.await(hold.opened);
        current = {
          ...limited,
          runs: [{ ...limited.runs[0]!, status: "rolled_back" }],
        };
        yield* Queue.offer(hold.updatedRuns, { id: limitedRun, status: "rolled_back" });
        yield* Deferred.await(hold.released);
        yield* Deferred.await(hold.closed);
        assert.isTrue(Option.isNone(yield* Queue.poll(hold.dispatched)));
      }).pipe(Effect.provide(hold.layer(() => current)), Effect.scoped);
    }),
  );

  const commandFinished = (
    dispatchIfCurrent?: ProviderContinuationRequests.ProviderContinuationRequest["dispatchIfCurrent"],
  ): ProviderContinuationRequests.ProviderContinuationRequest => ({
    ...request(dispatchIfCurrent, "Command finished."),
    delivery: "message_text",
  });

  it.effect("delivers a held message_text wake once, after the known reset", () =>
    Effect.gen(function* () {
      const dispatched = yield* Queue.unbounded<unknown>();
      const claimed = yield* Deferred.make<void>();
      yield* Effect.gen(function* () {
        const requests = yield* ProviderContinuationRequests.ProviderContinuationRequests;
        const guard = yield* makeGuard(claimed);
        yield* requests.offer(commandFinished(yield* guard.capture));
        yield* Deferred.await(claimed);
        // Cursor releases the idle session, and its wake guard, long before the reset.
        yield* guard.invalidate;
        assert.isTrue(Option.isNone(yield* Queue.poll(dispatched)));
        yield* TestClock.adjust("2 hours");
        const command = (yield* Queue.take(dispatched)) as { readonly text: string };
        assert.equal(command.text, "Command finished.");
        yield* Effect.yieldNow;
        assert.isTrue(Option.isNone(yield* Queue.poll(dispatched)));
      }).pipe(
        Effect.provide(
          layerTest({
            dispatched,
            getThreadRecords: () => Effect.succeed(limitedProjection("1970-01-01T01:00:00.000Z")),
          }),
        ),
        Effect.scoped,
      );
    }),
  );

  it.effect("delivers a held message_text wake after a provider switch", () =>
    Effect.gen(function* () {
      const dispatched = yield* Queue.unbounded<unknown>();
      const createdRuns = yield* Queue.unbounded<RunId>();
      const claimed = yield* Deferred.make<void>();
      const limited = onProvider(limitedProjection(null), providerInstanceId, providerThreadId);
      let current = limited;
      yield* Effect.gen(function* () {
        const requests = yield* ProviderContinuationRequests.ProviderContinuationRequests;
        const guard = yield* makeGuard(claimed);
        yield* requests.offer(commandFinished(yield* guard.capture));
        yield* Deferred.await(claimed);
        const next = RunId.make("run-provider-continuation-switched");
        current = resumedRun(onProvider(limited, otherInstanceId, otherProviderThreadId), next);
        yield* Queue.offer(createdRuns, next);
        assert.propertyVal(yield* Queue.take(dispatched), "text", "Command finished.");
      }).pipe(
        Effect.provide(
          layerTest({
            dispatched,
            createdRuns,
            getThreadRecords: () => Effect.sync(() => current),
          }),
        ),
        Effect.scoped,
      );
    }),
  );

  it.effect.each([
    ["delivers", "failed", true],
    ["drops", "rolled_back", false],
  ] as const)(
    "%s a message_text wake with no known reset at the thread's next run (limited run %s)",
    ([, limitedStatus, delivered]) =>
      Effect.gen(function* () {
        const dispatched = yield* Queue.unbounded<unknown>();
        const createdRuns = yield* Queue.unbounded<RunId>();
        const claimed = yield* Deferred.make<void>();
        const nextRunId = RunId.make("run-provider-continuation-next-turn");
        const limited = limitedProjection(null);
        let current = limited;
        yield* Effect.gen(function* () {
          const requests = yield* ProviderContinuationRequests.ProviderContinuationRequests;
          const guard = yield* makeGuard(claimed);
          yield* requests.offer(commandFinished(yield* guard.capture));
          yield* Deferred.await(claimed);
          yield* TestClock.adjust("30 days");
          assert.isTrue(Option.isNone(yield* Queue.poll(dispatched)));
          current = {
            ...limited,
            runs: [
              { ...limited.runs[0]!, status: limitedStatus },
              { ...limited.runs[0]!, id: nextRunId, ordinal: 2, status: "running" },
            ],
          };
          yield* Queue.offer(createdRuns, nextRunId);
          if (delivered) yield* Queue.take(dispatched);
          yield* TestClock.adjust("1 minute");
          assert.isTrue(Option.isNone(yield* Queue.poll(dispatched)));
        }).pipe(
          Effect.provide(
            layerTest({
              dispatched,
              createdRuns,
              getThreadRecords: () => Effect.sync(() => current),
            }),
          ),
          Effect.scoped,
        );
      }),
  );

  it.effect.each([
    ["replays", "failed", true],
    ["releases", "rolled_back", false],
  ] as const)(
    "%s a buffered wake held by a usage limit at the thread's next run (limited run %s)",
    ([, limitedStatus, replayed]) =>
      Effect.gen(function* () {
        const dispatched = yield* Queue.unbounded<unknown>();
        const createdRuns = yield* Queue.unbounded<RunId>();
        const read = yield* Deferred.make<void>();
        const released = yield* Deferred.make<void>();
        const latched = yield* Ref.make(true);
        const nextRunId = RunId.make("run-provider-continuation-next-turn");
        const limited = limitedProjection(null);
        let current = limited;
        yield* Effect.gen(function* () {
          const requests = yield* ProviderContinuationRequests.ProviderContinuationRequests;
          // Like ACP: once the latch is released, the buffered frames are discarded.
          yield* requests.offer({
            ...request((effect) =>
              Ref.get(latched).pipe(
                Effect.flatMap((held) => (held ? Effect.asSome(effect) : Effect.succeedNone)),
              ),
            ),
            clearIfCurrent: () =>
              Ref.set(latched, false).pipe(Effect.andThen(Deferred.succeed(released, undefined))),
          });
          yield* Deferred.await(read);
          yield* TestClock.adjust("30 days");
          assert.isTrue(Option.isNone(yield* Queue.poll(dispatched)));
          assert.isTrue(yield* Ref.get(latched));
          current = {
            ...limited,
            runs: [
              { ...limited.runs[0]!, status: limitedStatus },
              { ...limited.runs[0]!, id: nextRunId, ordinal: 2, status: "running" },
            ],
          };
          yield* Queue.offer(createdRuns, nextRunId);
          if (replayed) {
            assert.propertyVal(yield* Queue.take(dispatched), "creationSource", "provider");
          } else {
            yield* Deferred.await(released);
          }
          assert.equal(yield* Ref.get(latched), replayed);
          assert.isTrue(Option.isNone(yield* Queue.poll(dispatched)));
        }).pipe(
          Effect.provide(
            layerTest({
              dispatched,
              createdRuns,
              getThreadRecords: () =>
                Effect.sync(() => current).pipe(
                  Effect.tap(() => Deferred.succeed(read, undefined)),
                ),
            }),
          ),
          Effect.scoped,
        );
      }),
  );

  it.effect("drops a request invalidated while projection is blocked", () => {
    return Effect.gen(function* () {
      const dispatched = yield* Queue.unbounded<unknown>();
      const projectionEntered = yield* Deferred.make<void>();
      const releaseProjection = yield* Deferred.make<void>();
      const guardCompleted = yield* Deferred.make<void>();
      yield* Effect.gen(function* () {
        const requests = yield* ProviderContinuationRequests.ProviderContinuationRequests;
        const guard = yield* makeGuard(guardCompleted);
        const dispatchIfCurrent = yield* guard.capture;
        yield* requests.offer(request(dispatchIfCurrent));
        yield* Deferred.await(projectionEntered);
        yield* guard.invalidate;
        yield* Deferred.succeed(releaseProjection, undefined);
        yield* Deferred.await(guardCompleted);
        assert.isTrue(Option.isNone(yield* Queue.poll(dispatched)));
      }).pipe(
        Effect.provide(
          layerTest({
            dispatched,
            getThreadRecords: () =>
              Deferred.succeed(projectionEntered, undefined).pipe(
                Effect.andThen(Deferred.await(releaseProjection)),
                Effect.as(projection),
              ),
          }),
        ),
        Effect.scoped,
      );
    });
  });

  it.effect("does not revive an old request when a later generation is current", () => {
    return Effect.gen(function* () {
      const dispatched = yield* Queue.unbounded<unknown>();
      const firstProjectionEntered = yield* Deferred.make<void>();
      const releaseFirstProjection = yield* Deferred.make<void>();
      let projectionCalls = 0;
      yield* Effect.gen(function* () {
        const requests = yield* ProviderContinuationRequests.ProviderContinuationRequests;
        const guard = yield* makeGuard();
        const first = yield* guard.capture;
        yield* requests.offer(request(first, "A"));
        yield* Deferred.await(firstProjectionEntered);
        const second = yield* guard.capture;
        yield* requests.offer(request(second, "B"));
        yield* Deferred.succeed(releaseFirstProjection, undefined);
        const command = yield* Queue.take(dispatched);
        assert.equal((command as { readonly text?: unknown }).text, "B");
        yield* Effect.yieldNow;
        assert.isTrue(Option.isNone(yield* Queue.poll(dispatched)));
      }).pipe(
        Effect.provide(
          layerTest({
            dispatched,
            getThreadRecords: () => {
              projectionCalls += 1;
              return projectionCalls === 1
                ? Deferred.succeed(firstProjectionEntered, undefined).pipe(
                    Effect.andThen(Deferred.await(releaseFirstProjection)),
                    Effect.as(projection),
                  )
                : Effect.succeed(projection);
            },
          }),
        ),
        Effect.scoped,
      );
    });
  });
  it.effect(
    "a wake held by another thread's parent lock does not delay other threads' wakes",
    () => {
      return Effect.gen(function* () {
        const dispatched = yield* Queue.unbounded<unknown>();
        const blockedChildId = ThreadId.make("thread-provider-continuation-blocked-child");
        const dispatchedAt = new Map<ThreadId, number>();
        yield* Effect.gen(function* () {
          const requests = yield* ProviderContinuationRequests.ProviderContinuationRequests;
          yield* requests.offer({ ...request(), threadId: blockedChildId });
          yield* requests.offer(request());
          yield* TestClock.adjust("10 minutes");
          yield* Queue.take(dispatched);
          yield* Queue.take(dispatched);
          assert.equal(dispatchedAt.get(blockedChildId), 10 * 60 * 1000);
          assert.equal(dispatchedAt.get(threadId), 0);
        }).pipe(
          Effect.provide(
            layerTest({
              dispatched,
              getThreadRecords: () => Effect.succeed(projection),
              // Models the child's message intake waiting on its coordinator's dispatch lock.
              beforeDispatch: (dispatchThreadId) =>
                (dispatchThreadId === blockedChildId
                  ? Effect.sleep("10 minutes")
                  : Effect.void
                ).pipe(
                  Effect.andThen(Clock.currentTimeMillis),
                  Effect.map((now) => void dispatchedAt.set(dispatchThreadId, now)),
                ),
            }),
          ),
          Effect.scoped,
        );
      });
    },
  );
});
