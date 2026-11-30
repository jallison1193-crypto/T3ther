import { CommandId, MessageId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import * as ServerBrowser from "../preview/ServerBrowser.ts";
import { forkParked } from "../serverActivation.ts";

export class BotSignInWake extends Context.Service<
  BotSignInWake,
  {
    readonly handle: (event: ServerBrowser.ServerBrowserSignInEnded) => Effect.Effect<void>;
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
  }
>()("t3/bots/BotSignInWake") {}

const wakeText = (result: ServerBrowser.ServerBrowserSignInEnded["result"]) =>
  result === "finished"
    ? "The user finished the sign-in you requested with preview_request_sign_in. This bot's browser access is back. Reopen or reload the site and continue your task."
    : "The user cancelled the sign-in you requested with preview_request_sign_in. Don't request sign-in again unless the user asks. Continue without that site, or report that you couldn't finish.";

const make = Effect.gen(function* () {
  const serverBrowser = yield* ServerBrowser.ServerBrowser;
  const threads = yield* ThreadManagementService;

  const handle: BotSignInWake["Service"]["handle"] = Effect.fn("BotSignInWake.handle")(
    function* (event) {
      const record = yield* threads
        .getThreadRecords(event.threadId, [])
        .pipe(Effect.catchCause(() => Effect.undefined));
      if (
        record === undefined ||
        record.thread.deletedAt !== null ||
        record.thread.archivedAt !== null
      ) {
        return;
      }
      yield* threads.sendToThread({
        projectId: record.thread.projectId,
        commandId: CommandId.make(`server:sign-in-wake:${event.id}`),
        threadId: event.threadId,
        messageId: MessageId.make(`message:sign-in-wake:${event.id}`),
        text: wakeText(event.result),
        attachments: [],
        mode: "queue",
        createdBy: "agent",
        creationSource: "server",
      });
    },
    (effect, event) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("waking thread after bot sign-in ended failed", {
            threadId: event.threadId,
            botProjectId: event.botProjectId,
            result: event.result,
            cause,
          }),
        ),
      ),
  );

  const start: BotSignInWake["Service"]["start"] = Effect.fn("BotSignInWake.start")(function* () {
    yield* forkParked(
      serverBrowser.signInEnded.pipe(
        Stream.runForEach(handle),
        Effect.catchCause((cause) =>
          Effect.logWarning("bot sign-in wake stream failed", { cause }),
        ),
      ),
    );
  });

  return { handle, start } satisfies BotSignInWake["Service"];
});

export const layer = Layer.effect(BotSignInWake, make);
