import {
  CommandId,
  type MessageId,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2ThreadProjection,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ProviderContinuationRequests from "@t3tools/provider-core/server/ProviderContinuationRequests";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import {
  latestExecutedRun,
  latestRootProviderFailure,
} from "@t3tools/shared/orchestrationV2ThreadError";
import type * as Orchestrator from "./Orchestrator.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";
import { delegatedCompletionText, isUndeliveredMailboxSteer } from "./NotificationMailbox.ts";

const CONTINUATION_MESSAGE_TEXT = "Background task completed.";

const hasExecuted = (run: OrchestrationV2ThreadProjection["runs"][number]) =>
  latestExecutedRun([run]) !== null;

function currentDelegatedCompletionDelivery(
  projection: Pick<OrchestrationV2ThreadProjection, "messages" | "runs" | "providerTurns">,
  completion: NonNullable<
    ProviderContinuationRequests.ProviderContinuationRequest["delegatedCompletion"]
  >,
) {
  const sourceRun = projection.runs.find((candidate) => candidate.id === completion.parentRunId);
  const delivery = sourceRun?.delegatedCompletion?.delivery;
  const alreadyDispatched = projection.messages.some(
    (message) => message.id === completion.messageId,
  );
  if (
    sourceRun?.delegatedCompletion?.disposition !== "open" ||
    delivery === null ||
    delivery === undefined ||
    delivery.generation !== completion.generation ||
    delivery.messageId !== completion.messageId ||
    (alreadyDispatched && !isUndeliveredMailboxSteer(projection, completion.messageId))
  ) {
    return undefined;
  }
  return delivery;
}

function delegatedCompletionRetryKey(
  request: ProviderContinuationRequests.ProviderContinuationRequest,
  completion: NonNullable<
    ProviderContinuationRequests.ProviderContinuationRequest["delegatedCompletion"]
  >,
): string {
  return `${request.threadId}:${completion.parentRunId}:${completion.generation}:${completion.messageId}`;
}

export const layer = Layer.effectDiscard(
  Effect.gen(function* () {
    const ids = yield* IdAllocator.IdAllocatorV2;
    const requests = yield* ProviderContinuationRequests.ProviderContinuationRequests;
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const sessions = yield* ProviderSessionManager.ProviderSessionManagerV2;
    const retryAttempts = yield* Ref.make(new Map<string, number>());
    const delayedRetryKeys = yield* Ref.make(new Set<string>());
    const continuations = yield* KeyedLock.makeRunner<ThreadId>();

    const clearRetryAttempt = (key: string) =>
      Ref.update(retryAttempts, (current) => {
        if (!current.has(key)) return current;
        const updated = new Map(current);
        updated.delete(key);
        return updated;
      });

    const nextRetryDelay = (key: string) =>
      Ref.modify(retryAttempts, (current) => {
        const attempt = current.get(key) ?? 0;
        const updated = new Map(current);
        updated.set(key, attempt + 1);
        return [Math.min(100 * 2 ** Math.min(attempt, 6), 5_000), updated] as const;
      });

    // Cancelling or stopping a queued continuation ends it unstarted; only the request can release the adapter's wake latch.
    const releaseIfNeverStarted = Effect.fn("ProviderContinuationService.releaseIfNeverStarted")(
      function* (
        request: ProviderContinuationRequests.ProviderContinuationRequest,
        messageId: MessageId,
        dispatched: Orchestrator.OrchestratorV2DispatchResult,
      ) {
        const onRunEndedWithoutStarting = request.onRunEndedWithoutStarting;
        if (onRunEndedWithoutStarting === undefined) return;
        const runId = dispatched.storedEvents.flatMap(({ event }) =>
          event.type === "run.created" && event.payload.userMessageId === messageId
            ? [event.payload.id]
            : [],
        )[0];
        if (runId === undefined) return;
        yield* threads
          .streamStoredEventsFrom({
            threadId: request.threadId,
            afterSequence: dispatched.sequence,
            eventType: "run.updated",
          })
          .pipe(
            Stream.filter(
              ({ event }) =>
                event.type === "run.updated" &&
                event.payload.id === runId &&
                ThreadManagementService.isTerminalRunStatus(event.payload.status),
            ),
            Stream.runHead,
            Effect.flatMap((ended) =>
              Option.isSome(ended) &&
              ended.value.event.type === "run.updated" &&
              ended.value.event.payload.startedAt === null
                ? onRunEndedWithoutStarting()
                : Effect.void,
            ),
            Effect.catchCause((cause) =>
              Effect.logWarning("orchestration-v2.provider-continuation.run-watch-failed", {
                threadId: request.threadId,
                providerThreadId: request.providerThreadId,
                cause,
              }),
            ),
            Effect.forkScoped,
          );
      },
    );

    // Read from the failed run itself: limitRecovery is only armed with auto-resume or snooze on, and up to a sweep late.
    const usageLimitWait = Effect.fn("ProviderContinuationService.usageLimitWait")(function* (
      projection: Pick<OrchestrationV2ThreadProjection, "thread" | "runs">,
    ) {
      const run = latestExecutedRun(projection.runs);
      if (run?.status !== "failed") return undefined;
      const now = yield* Clock.currentTimeMillis;
      const recovery = projection.thread.limitRecovery;
      if (recovery?.runId === run.id) {
        // Auto-resume starts its run at or after the reset, and skips it if a wake ran first.
        if (recovery.autoResume) return { runId: run.id, resetAt: null };
        const resetAt = Date.parse(recovery.resetAt);
        if (resetAt > now) return { runId: run.id, resetAt };
      }
      const { turnItems } = yield* threads.getThreadRecords(run.threadId, ["turnItems"], {
        turnItemTypes: ["error"],
        turnItemRunIds: [run.id],
      });
      const failure = latestRootProviderFailure(run, turnItems);
      if (failure?.class !== "usage_limit") return undefined;
      const resetAt = failure.resetAt == null ? null : Date.parse(failure.resetAt);
      return resetAt === null || resetAt > now ? { runId: run.id, resetAt } : undefined;
    });

    // Keep the wake until the reset or the thread's next run: a message_text one exists only in its request,
    // and a buffered one needs the adapter's latch, frames and session left alone to stay replayable.
    // Archiving, deleting or rolling back the limited run ends the hold with nothing to wake.
    const holdForUsageLimit = Effect.fn("ProviderContinuationService.holdForUsageLimit")(function* (
      request: ProviderContinuationRequests.ProviderContinuationRequest,
      limit: { readonly runId: RunId; readonly resetAt: number | null },
      projection: Pick<OrchestrationV2ThreadProjection, "runs" | "providerThreads">,
    ) {
      let held = request;
      // Buffered output only replays on the provider thread that produced it.
      let replaysOn: OrchestrationV2ProviderThread | undefined;
      let keepSession: Effect.Effect<void, never, Scope.Scope> = Effect.void;
      if (request.delivery === "message_text") {
        // Ask the guard now: releasing the idle session invalidates it long before the limit lifts.
        const { dispatchIfCurrent, ...unguarded } = request;
        if (
          dispatchIfCurrent !== undefined &&
          Option.isNone(yield* dispatchIfCurrent(Effect.void))
        ) {
          return;
        }
        held = unguarded;
      } else {
        replaysOn = projection.providerThreads.find(
          (providerThread) => providerThread.id === request.providerThreadId,
        );
        if (replaysOn?.providerSessionId != null) {
          keepSession = sessions.keepOpen(replaysOn.providerSessionId);
        }
      }
      const executed = new Set(projection.runs.filter(hasExecuted).map((run) => run.id));
      const events = (
        eventType: "run.created" | "run.updated" | "thread.archived" | "thread.deleted",
      ) => threads.streamStoredEventsFrom({ threadId: request.threadId, eventType });
      const read = threads.getThreadRecords(request.threadId, ["runs"]);
      type Latest = Pick<OrchestrationV2ThreadProjection, "thread" | "runs">;
      const abandoned = ({ thread, runs }: Latest) =>
        thread.archivedAt !== null ||
        thread.deletedAt !== null ||
        runs.some((run) => run.id === limit.runId && run.status === "rolled_back");
      // A wake without its own text runs on whatever provider the thread is on by then.
      const movedAway = ({ thread }: Latest) =>
        replaysOn !== undefined &&
        (thread.modelSelection.instanceId !== replaysOn.providerInstanceId ||
          thread.activeProviderThreadId !== replaysOn.id);
      // A queued run starts with run.updated, so both run events can mean the thread moved on.
      const holdEnded = Stream.mergeAll(
        [
          events("run.created"),
          events("run.updated"),
          events("thread.archived"),
          events("thread.deleted"),
        ],
        { concurrency: "unbounded" },
      ).pipe(
        Stream.filter(({ event }) => {
          if (event.type === "thread.archived" || event.type === "thread.deleted") return true;
          if (event.type !== "run.created" && event.type !== "run.updated") return false;
          return event.payload.id === limit.runId
            ? event.payload.status === "rolled_back"
            : !executed.has(event.payload.id) && hasExecuted(event.payload);
        }),
        // Replayed history can show an archive since undone, or a start since queued again.
        Stream.mapEffect(() => read),
        Stream.filter(
          (latest) =>
            abandoned(latest) ||
            latest.runs.some((run) => !executed.has(run.id) && hasExecuted(run)),
        ),
        Stream.runHead,
      );
      const now = yield* Clock.currentTimeMillis;
      const release = Effect.suspend(() => held.clearIfCurrent?.() ?? Effect.void);
      yield* keepSession.pipe(
        Effect.andThen(
          limit.resetAt === null
            ? holdEnded
            : holdEnded.pipe(
                Effect.timeoutOrElse({
                  duration: `${limit.resetAt - now} millis`,
                  orElse: () => Effect.void,
                }),
              ),
        ),
        Effect.andThen(read),
        Effect.flatMap((latest) =>
          abandoned(latest) || movedAway(latest) ? release : requests.offer(held),
        ),
        Effect.catchCause((cause) =>
          Effect.logWarning("orchestration-v2.provider-continuation.held-wake-failed", {
            threadId: request.threadId,
            providerThreadId: request.providerThreadId,
            cause,
          }).pipe(Effect.andThen(release)),
        ),
        Effect.scoped,
        Effect.forkScoped,
      );
    });

    const readContinuation = Effect.fn("ProviderContinuationService.readContinuation")(function* (
      request: ProviderContinuationRequests.ProviderContinuationRequest,
    ) {
      const completion = request.delegatedCompletion;
      return yield* threads.getThreadRecords(
        request.threadId,
        ["messages", "runs", "providerTurns", "providerThreads"],
        completion === undefined
          ? { messageIds: [], providerTurnIds: [] }
          : {
              messageIds: [completion.messageId],
              mailboxDelivery: completion,
            },
      );
    });

    const dispatchContinuation = Effect.fn("ProviderContinuationService.dispatchContinuation")(
      function* (request: ProviderContinuationRequests.ProviderContinuationRequest) {
        const projection = yield* readContinuation(request);
        if (projection.thread.archivedAt !== null || projection.thread.deletedAt !== null) {
          yield* Effect.logInfo("orchestration-v2.provider-continuation.thread-archived", {
            threadId: request.threadId,
            providerThreadId: request.providerThreadId,
          });
          if (request.delegatedCompletion !== undefined) {
            yield* clearRetryAttempt(
              delegatedCompletionRetryKey(request, request.delegatedCompletion),
            );
          }
          if (request.clearIfCurrent !== undefined) {
            yield* request.clearIfCurrent();
          } else if (request.dispatchIfCurrent !== undefined) {
            yield* request.dispatchIfCurrent(Effect.void);
          }
          return;
        }
        // A run that ended on a provider usage limit waits for its reset or the user; a wake would only hit the same limit.
        const limit =
          request.delegatedCompletion === undefined ? yield* usageLimitWait(projection) : undefined;
        if (limit !== undefined) {
          yield* Effect.logInfo("orchestration-v2.provider-continuation.usage-limited", {
            threadId: request.threadId,
            providerThreadId: request.providerThreadId,
          });
          yield* holdForUsageLimit(request, limit, projection);
          return;
        }
        if (request.delegatedCompletion !== undefined) {
          const completion = request.delegatedCompletion;
          const retryKey = delegatedCompletionRetryKey(request, completion);
          const delivery = currentDelegatedCompletionDelivery(projection, completion);
          if (delivery === undefined) {
            yield* clearRetryAttempt(retryKey);
            return;
          }
          const delayMs = request.delayMs;
          if (delayMs !== undefined && delayMs > 0) {
            const scheduled = yield* Ref.modify(delayedRetryKeys, (current) => {
              if (current.has(retryKey)) return [false, current] as const;
              const updated = new Set(current);
              updated.add(retryKey);
              return [true, updated] as const;
            });
            if (!scheduled) return;
            const { delayMs: _delay, ...readyRequest } = request;
            const clearDelayedRetry = Ref.update(delayedRetryKeys, (current) => {
              if (!current.has(retryKey)) return current;
              const updated = new Set(current);
              updated.delete(retryKey);
              return updated;
            });
            // dispatchContinuation re-checks the delivery when the request comes back.
            yield* Effect.sleep(`${delayMs} millis`).pipe(
              Effect.andThen(clearDelayedRetry),
              Effect.andThen(requests.offer(readyRequest)),
              Effect.ensuring(clearDelayedRetry),
              Effect.forkScoped,
            );
            return;
          }
          if ((yield* Ref.get(delayedRetryKeys)).has(retryKey)) {
            return;
          }
          const commandId = yield* ids.allocate.command({
            fixtureName: "delegated-completion",
            commandName: "dispatch",
          });
          yield* threads
            .dispatch({
              type: "message.dispatch",
              commandId,
              threadId: request.threadId,
              messageId: delivery.messageId,
              text: delegatedCompletionText(delivery.taskIds),
              attachments: [],
              dispatchMode: { type: "queue_after_active" },
              createdBy: "agent",
              creationSource: "server",
              delegatedCompletion: {
                parentRunId: request.delegatedCompletion.parentRunId,
                generation: delivery.generation,
                taskIds: delivery.taskIds,
              },
            })
            .pipe(
              Effect.catchTags({
                ThreadManagementProviderInstanceDisabledError: (error) =>
                  Effect.logInfo(
                    "orchestration-v2.provider-continuation.delegated-completion-disabled",
                    {
                      threadId: request.threadId,
                      projectId: error.projectId,
                      instanceId: error.instanceId,
                    },
                  ).pipe(
                    Effect.andThen(
                      Effect.forEach(
                        delivery.taskIds,
                        (taskId) =>
                          ids.allocate
                            .command({
                              fixtureName: "delegated-completion",
                              commandName: "dispose-disabled",
                            })
                            .pipe(
                              Effect.flatMap((disposeCommandId) =>
                                threads.dispatch({
                                  type: "delegated_task.completion-delivery.dispose",
                                  commandId: disposeCommandId,
                                  parentThreadId: request.threadId,
                                  taskId,
                                }),
                              ),
                            ),
                        { discard: true },
                      ),
                    ),
                    Effect.andThen(
                      request.clearIfCurrent !== undefined
                        ? request.clearIfCurrent()
                        : request.dispatchIfCurrent !== undefined
                          ? request.dispatchIfCurrent(Effect.void)
                          : Effect.void,
                    ),
                  ),
              }),
            );
          yield* clearRetryAttempt(retryKey);
          return;
        }
        const messageId =
          request.messageId ??
          (yield* ids.allocate.message({
            threadId: request.threadId,
            ordinal: projection.messages.length + 1,
          }));
        const commandId = CommandId.make(`provider-continuation:${messageId}`);
        const dispatch = threads
          .dispatch({
            type: "message.dispatch",
            commandId,
            threadId: request.threadId,
            messageId,
            text: request.detail ?? CONTINUATION_MESSAGE_TEXT,
            notification: request.notification ?? {
              source: { kind: "background_task" },
              outcome: "updated",
              summary: "Background activity updated",
            },
            attachments: [],
            dispatchMode: { type: "queue_after_active" },
            createdBy: "agent",
            // Only buffered wakes use creationSource "provider"; Claude would drain an empty buffer instead of prompting message_text.
            creationSource: request.delivery === "message_text" ? "server" : "provider",
          })
          .pipe(Effect.tap((dispatched) => releaseIfNeverStarted(request, messageId, dispatched)));
        // Catch after dispatchIfCurrent so adapters see raw failures first; clearIfCurrent is idempotent and covers others.
        const logInstanceDisabled = (
          error: ThreadManagementService.ThreadManagementProviderInstanceDisabledError,
        ) =>
          Effect.logInfo("orchestration-v2.provider-continuation.instance-disabled", {
            threadId: request.threadId,
            providerThreadId: request.providerThreadId,
            projectId: error.projectId,
            instanceId: error.instanceId,
          }).pipe(
            Effect.andThen(
              request.clearIfCurrent !== undefined ? request.clearIfCurrent() : Effect.void,
            ),
          );
        if (request.dispatchIfCurrent === undefined) {
          yield* dispatch.pipe(
            Effect.catchTags({
              ThreadManagementProviderInstanceDisabledError: logInstanceDisabled,
            }),
          );
          return;
        }
        yield* request.dispatchIfCurrent(dispatch).pipe(
          Effect.catchTags({
            ThreadManagementProviderInstanceDisabledError: logInstanceDisabled,
          }),
        );
      },
    );

    const takeNext =
      requests.takeTracked ??
      Effect.map(requests.take, (request) => ({ request, release: () => {} }));

    yield* takeNext.pipe(
      Effect.flatMap(({ request, release }) =>
        dispatchContinuation(request).pipe(
          Effect.catchCause((cause) =>
            Effect.gen(function* () {
              yield* Effect.logWarning("orchestration-v2.provider-continuation.dispatch-failed", {
                threadId: request.threadId,
                providerThreadId: request.providerThreadId,
                cause,
              });
              if (request.delegatedCompletion !== undefined) {
                const completion = request.delegatedCompletion;
                const retryKey = delegatedCompletionRetryKey(request, completion);
                const retryDelay = yield* nextRetryDelay(retryKey);
                yield* Effect.gen(function* () {
                  yield* Effect.sleep(`${retryDelay} millis`);
                  const projection = yield* readContinuation(request);
                  if (currentDelegatedCompletionDelivery(projection, completion) !== undefined) {
                    yield* requests.offer(request);
                  } else {
                    yield* clearRetryAttempt(retryKey);
                  }
                }).pipe(
                  Effect.catchCause((retryCause) =>
                    Effect.logWarning("orchestration-v2.provider-continuation.retry-check-failed", {
                      threadId: request.threadId,
                      providerThreadId: request.providerThreadId,
                      cause: retryCause,
                    }).pipe(Effect.andThen(requests.offer(request))),
                  ),
                  Effect.forkScoped,
                );
              } else if (request.clearIfCurrent !== undefined) {
                yield* request.clearIfCurrent();
              }
            }),
          ),
          // A dispatch can wait on its parent's lock, so only its own thread's later requests queue behind it.
          (handled) =>
            continuations
              .run(request.threadId, handled)
              .pipe(Effect.ensuring(Effect.sync(release))),
        ),
      ),
      Effect.forever,
      Effect.forkScoped,
    );
  }),
);
