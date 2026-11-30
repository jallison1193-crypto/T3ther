import * as Effect from "effect/Effect";
import * as Preview from "../../../preview/Manager.ts";
import { requireThreadMcpCapability } from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { unavailable } from "../../threadAccess.ts";
import { PreviewControlsToolkit } from "./tools.ts";
import * as PreviewAutomationBroker from "../../PreviewAutomationBroker.ts";

const access = Effect.gen(function* () {
  const scope = yield* requireThreadMcpCapability("preview");
  const broker = yield* PreviewAutomationBroker.PreviewAutomationBroker;
  return { scope, broker, manager: yield* Preview.PreviewManager };
});
export const layer = McpToolAccess.toLayer(PreviewControlsToolkit, {
  t3_preview_list: McpToolAccess.readsAsCaller((input) =>
    Effect.gen(function* () {
      const { scope, broker, manager } = yield* access;
      const bot = yield* broker.botProjectFor(scope);
      const result = yield* manager.list({ threadId: scope.thread.threadId });
      const sessions =
        bot === undefined
          ? result.sessions.filter((session) => session.botProjectId === undefined)
          : [];
      const start = input.cursor ?? 0;
      const end = start + (input.limit ?? 20);
      return {
        ...result,
        sessions: sessions.slice(start, end),
        nextCursor: end < sessions.length ? end : null,
      };
    }),
  ),
  t3_preview_close: McpToolAccess.actsAsCaller((input) =>
    Effect.gen(function* () {
      const { scope, broker, manager } = yield* access;
      const bot = yield* broker.botProjectFor(scope);
      const { sessions } = yield* manager.list({ threadId: scope.thread.threadId });
      if (
        bot !== undefined ||
        sessions.some((session) => session.tabId === input.tabId && session.runtime === "server")
      ) {
        yield* broker.invoke({ scope, operation: "close", input: {}, tabId: input.tabId });
        return {};
      }
      yield* manager
        .close({ threadId: scope.thread.threadId, tabId: input.tabId })
        .pipe(Effect.mapError(unavailable));
      return {};
    }),
  ),
});
