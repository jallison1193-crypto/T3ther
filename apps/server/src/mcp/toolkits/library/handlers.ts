import {
  type HtmlLibraryCommentAuthor,
  HtmlLibraryReviewChange,
  type HtmlLibraryReviewError,
  type OrchestrationV2ListHtmlLibraryResult,
  OrchestratorMcpFailure,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import * as HtmlLibrary from "../../../orchestration-v2/HtmlLibrary.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { readCaller, unavailable } from "../../threadAccess.ts";
import { LibraryToolkit } from "./tools.ts";

type LibraryEntry = OrchestrationV2ListHtmlLibraryResult["entries"][number];

const decodeReviewChange = Schema.decodeUnknownEffect(HtmlLibraryReviewChange);

const toLibraryPage = (entry: LibraryEntry) => ({
  artifactId: entry.artifactId ?? entry.attachmentId,
  title: entry.title,
  threadId: entry.threadId,
  threadTitle: entry.threadTitle,
  itemId: entry.itemId,
  projectId: entry.projectId,
  projectTitle: entry.projectTitle,
  pinned: entry.pinned,
  ...(entry.pinnedAt === undefined ? {} : { pinnedAt: entry.pinnedAt }),
  updatedAt: entry.updatedAt,
  ...(entry.editedByUser === undefined ? {} : { editedByUser: entry.editedByUser }),
  ...(entry.providerInstanceId === undefined
    ? {}
    : { providerInstanceId: entry.providerInstanceId }),
  ...(entry.runId === undefined ? {} : { runId: entry.runId }),
});

const reviewFailure = (error: HtmlLibraryReviewError) =>
  error.reason === "unavailable"
    ? unavailable()
    : new OrchestratorMcpFailure({ code: "invalid_request", message: error.message });

export const layer = McpToolAccess.toLayer(LibraryToolkit, {
  t3_library_read: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      yield* readCaller();
      const library = yield* HtmlLibrary.HtmlLibrary;
      if (input.version !== undefined) {
        const version = input.version;
        const { entries } = yield* library.history(version).pipe(Effect.mapError(reviewFailure));
        const review = yield* library.readReview(version).pipe(Effect.mapError(reviewFailure));
        return { pages: entries.map(toLibraryPage), hasMore: false, review };
      }
      const { entries, hasMore } = yield* library
        .read({
          ...(input.projectId === undefined ? {} : { projectId: input.projectId }),
          ...(input.pinned === undefined ? {} : { pinned: input.pinned }),
          ...(input.limit === undefined ? {} : { limit: input.limit }),
        })
        .pipe(Effect.mapError(unavailable));
      return {
        pages: entries.map(toLibraryPage),
        hasMore,
      };
    }),
  ),
  t3_library_update: McpToolAccess.writesThreads(
    (input) => [input.threadId],
    (input) =>
      Effect.gen(function* () {
        const { scope, caller } = yield* readCaller();
        const library = yield* HtmlLibrary.HtmlLibrary;
        if (input.action !== "pin" && input.action !== "unpin" && input.action !== "rename") {
          const { threadId, itemId } = input;
          const version = { threadId, itemId };
          const change = yield* decodeReviewChange(input).pipe(
            Effect.tapError((error) =>
              Effect.logDebug("Rejected HTML Library review change", error),
            ),
            Effect.mapError(
              () =>
                new OrchestratorMcpFailure({
                  code: "invalid_request",
                  message: "Provide a comment body or root comment ID for this action.",
                }),
            ),
          );
          const entry = yield* library.findVersion(version).pipe(Effect.mapError(unavailable));
          if (entry === undefined) {
            return yield* new OrchestratorMcpFailure({
              code: "invalid_request",
              message: "The HTML Library version was not found.",
            });
          }
          const author: HtmlLibraryCommentAuthor =
            scope.thread === undefined
              ? { kind: "client", label: scope.client?.label ?? "MCP client" }
              : {
                  kind: "agent",
                  threadId: scope.thread.threadId,
                  threadTitle: caller?.title ?? scope.thread.threadId,
                  providerInstanceId: scope.thread.providerInstanceId,
                };
          const review = yield* library
            .updateReview({ version, change }, author)
            .pipe(Effect.mapError(reviewFailure));
          return { page: toLibraryPage(entry), review };
        }
        const updated = yield* library
          .updateEntry({
            action: input.action,
            threadId: input.threadId,
            itemId: input.itemId,
            ...(input.title === undefined ? {} : { title: input.title }),
          })
          .pipe(
            Effect.catchTags({
              HtmlLibraryEntryNotFoundError: (error) =>
                Effect.fail(
                  new OrchestratorMcpFailure({ code: "invalid_request", message: error.message }),
                ),
              HtmlLibraryInvalidTitleError: (error) =>
                Effect.fail(
                  new OrchestratorMcpFailure({ code: "invalid_request", message: error.message }),
                ),
              ServerSettingsError: (error) =>
                Effect.fail(
                  error.operation === "write-managed-setting"
                    ? new OrchestratorMcpFailure({
                        code: "invalid_request",
                        message: error.message,
                      })
                    : unavailable(),
                ),
              SqlError: () => Effect.fail(unavailable()),
            }),
          );
        return { page: toLibraryPage(updated) };
      }),
  ),
});
