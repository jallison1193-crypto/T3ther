import { ProjectId, ThreadId } from "@t3tools/contracts";
import { assert, describe, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import * as ServerBrowser from "../preview/ServerBrowser.ts";
import * as BotSignInWake from "./BotSignInWake.ts";

const PROJECT_ID = ProjectId.make("project:bot-sign-in-wake");
const BOT_PROJECT_ID = ProjectId.make("project:bot");

type SentMessage = Parameters<ThreadManagementService["Service"]["sendToThread"]>[0];

const makeEvent = (
  id: string,
  threadId: ThreadId,
  result: ServerBrowser.ServerBrowserSignInEnded["result"],
): ServerBrowser.ServerBrowserSignInEnded => ({
  id,
  threadId,
  botProjectId: BOT_PROJECT_ID,
  result,
});

const makeThread = (overrides: Partial<Record<"archivedAt" | "deletedAt", string>> = {}) => ({
  projectId: PROJECT_ID,
  archivedAt: null,
  deletedAt: null,
  ...overrides,
});

const makeHarness = (options: {
  readonly threads: ReadonlyMap<ThreadId, unknown>;
  readonly events?: ReadonlyArray<ServerBrowser.ServerBrowserSignInEnded>;
  readonly failFirstSend?: boolean;
  readonly onSent?: Deferred.Deferred<void>;
}) => {
  const sent: Array<SentMessage> = [];
  let sends = 0;
  const layer = BotSignInWake.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        Layer.mock(ServerBrowser.ServerBrowser)({
          signInEnded: Stream.fromIterable(options.events ?? []),
        }),
        Layer.mock(ThreadManagementService)({
          getThreadRecords: ((threadId: ThreadId) => {
            const thread = options.threads.get(threadId);
            return thread === undefined
              ? Effect.fail(new Error(`Missing thread ${threadId}`) as never)
              : Effect.succeed({ thread, runs: [] } as never);
          }) as ThreadManagementService["Service"]["getThreadRecords"],
          sendToThread: ((input: SentMessage) =>
            Effect.suspend(() => {
              sends += 1;
              if (options.failFirstSend === true && sends === 1) {
                return Effect.fail(new Error("send failed") as never);
              }
              sent.push(input);
              return options.onSent === undefined
                ? Effect.succeed({} as never)
                : Deferred.succeed(options.onSent, undefined).pipe(Effect.as({} as never));
            })) as ThreadManagementService["Service"]["sendToThread"],
        }),
      ),
    ),
  );
  return { sent, layer };
};

describe("BotSignInWake", () => {
  it.effect("queues a server message in the requesting thread when a sign-in finishes", () =>
    Effect.gen(function* () {
      const threadId = ThreadId.make("thread:bot-run");
      const harness = makeHarness({ threads: new Map([[threadId, makeThread()]]) });
      yield* Effect.gen(function* () {
        const service = yield* BotSignInWake.BotSignInWake;
        yield* service.handle(makeEvent("handoff-1", threadId, "finished"));
      }).pipe(Effect.provide(harness.layer));

      assert.lengthOf(harness.sent, 1);
      const message = harness.sent[0]!;
      assert.equal(message.threadId, threadId);
      assert.equal(message.projectId, PROJECT_ID);
      assert.equal(message.mode, "queue");
      assert.equal(message.createdBy, "agent");
      assert.equal(message.creationSource, "server");
      assert.equal(message.senderThreadId, undefined);
      assert.equal(message.commandId, "server:sign-in-wake:handoff-1");
      assert.equal(message.messageId, "message:sign-in-wake:handoff-1");
      assert.include(message.text, "finished the sign-in");
      assert.include(message.text, "Reopen or reload the site");
    }),
  );

  it.effect("tells the thread when the sign-in was cancelled", () =>
    Effect.gen(function* () {
      const threadId = ThreadId.make("thread:bot-run");
      const harness = makeHarness({ threads: new Map([[threadId, makeThread()]]) });
      yield* Effect.gen(function* () {
        const service = yield* BotSignInWake.BotSignInWake;
        yield* service.handle(makeEvent("handoff-2", threadId, "cancelled"));
      }).pipe(Effect.provide(harness.layer));

      assert.lengthOf(harness.sent, 1);
      assert.include(harness.sent[0]!.text, "cancelled the sign-in");
      assert.include(harness.sent[0]!.text, "Don't request sign-in again");
    }),
  );

  it.effect("skips missing, deleted and archived threads", () =>
    Effect.gen(function* () {
      const deleted = ThreadId.make("thread:deleted");
      const archived = ThreadId.make("thread:archived");
      const missing = ThreadId.make("thread:missing");
      const harness = makeHarness({
        threads: new Map([
          [deleted, makeThread({ deletedAt: "2026-11-30T00:00:00.000Z" })],
          [archived, makeThread({ archivedAt: "2026-11-30T00:00:00.000Z" })],
        ]),
      });
      yield* Effect.gen(function* () {
        const service = yield* BotSignInWake.BotSignInWake;
        yield* service.handle(makeEvent("handoff-3", deleted, "finished"));
        yield* service.handle(makeEvent("handoff-4", archived, "finished"));
        yield* service.handle(makeEvent("handoff-5", missing, "finished"));
      }).pipe(Effect.provide(harness.layer));

      assert.lengthOf(harness.sent, 0);
    }),
  );

  it.effect("logs a failed send and keeps handling later events from the stream", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const threadId = ThreadId.make("thread:bot-run");
        const onSent = yield* Deferred.make<void>();
        const harness = makeHarness({
          threads: new Map([[threadId, makeThread()]]),
          events: [
            makeEvent("handoff-6", threadId, "finished"),
            makeEvent("handoff-7", threadId, "cancelled"),
          ],
          failFirstSend: true,
          onSent,
        });
        yield* Effect.gen(function* () {
          const service = yield* BotSignInWake.BotSignInWake;
          yield* service.start();
          yield* Deferred.await(onSent);
        }).pipe(Effect.provide(harness.layer));

        assert.lengthOf(harness.sent, 1);
        assert.equal(harness.sent[0]!.commandId, "server:sign-in-wake:handoff-7");
      }),
    ),
  );
});
