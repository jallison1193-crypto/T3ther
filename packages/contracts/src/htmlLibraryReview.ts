import * as Schema from "effect/Schema";

import { IsoDateTime, ThreadId, TurnItemId } from "./baseSchemas.ts";
import { ProviderInstanceId } from "./providerInstance.ts";

export const HtmlLibraryVersionRef = Schema.Struct({ threadId: ThreadId, itemId: TurnItemId });
export type HtmlLibraryVersionRef = typeof HtmlLibraryVersionRef.Type;

export const HTML_LIBRARY_COMMENT_MAX_LENGTH = 4_000;
export const HtmlLibraryCommentText = Schema.Trim.check(
  Schema.isMinLength(1),
  Schema.isMaxLength(HTML_LIBRARY_COMMENT_MAX_LENGTH),
);

export const HtmlLibraryCommentAuthor = Schema.Union([
  Schema.Struct({ kind: Schema.Literal("user") }),
  Schema.Struct({
    kind: Schema.Literal("agent"),
    threadId: ThreadId,
    threadTitle: Schema.String,
    providerInstanceId: ProviderInstanceId,
  }),
  Schema.Struct({ kind: Schema.Literal("client"), label: Schema.String }),
]);
export type HtmlLibraryCommentAuthor = typeof HtmlLibraryCommentAuthor.Type;

const CommentId = Schema.String.check(Schema.isUUID());
const HtmlLibraryComment = Schema.Struct({
  id: CommentId,
  author: HtmlLibraryCommentAuthor,
  body: HtmlLibraryCommentText,
  createdAt: IsoDateTime,
});

const HtmlLibraryCommentThread = Schema.Struct({
  ...HtmlLibraryComment.fields,
  resolvedAt: Schema.NullOr(IsoDateTime),
  replies: Schema.Array(HtmlLibraryComment),
});
export type HtmlLibraryCommentThread = typeof HtmlLibraryCommentThread.Type;

export const HtmlLibraryReview = Schema.Struct({
  version: HtmlLibraryVersionRef,
  comments: Schema.Array(HtmlLibraryCommentThread),
});
export type HtmlLibraryReview = typeof HtmlLibraryReview.Type;

export const HtmlLibraryReviewChange = Schema.Union([
  Schema.Struct({ action: Schema.Literal("addComment"), body: HtmlLibraryCommentText }),
  Schema.Struct({
    action: Schema.Literal("reply"),
    commentId: CommentId,
    body: HtmlLibraryCommentText,
  }),
  Schema.Struct({ action: Schema.Literals(["resolve", "reopen"]), commentId: CommentId }),
]);
export type HtmlLibraryReviewChange = typeof HtmlLibraryReviewChange.Type;

export const HtmlLibraryReviewUpdate = Schema.Struct({
  version: HtmlLibraryVersionRef,
  change: HtmlLibraryReviewChange,
});
export type HtmlLibraryReviewUpdate = typeof HtmlLibraryReviewUpdate.Type;

export class HtmlLibraryReviewError extends Schema.TaggedError<HtmlLibraryReviewError>()(
  "HtmlLibraryReviewError",
  {
    reason: Schema.Literals(["version-not-found", "comment-not-found", "unavailable"]),
    cause: Schema.optionalKey(Schema.Defect()),
  },
) {
  override get message(): string {
    switch (this.reason) {
      case "version-not-found":
        return "The HTML Library version was not found.";
      case "comment-not-found":
        return "The review comment was not found on this version.";
      case "unavailable":
        return "The HTML Library review is unavailable.";
    }
  }
}
