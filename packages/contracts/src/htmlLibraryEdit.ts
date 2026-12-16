import * as Schema from "effect/Schema";
import { ThreadId, TurnItemId } from "./baseSchemas.ts";
import { HtmlLibraryEntry } from "./orchestrationV2.ts";

/** Publishes an edited page as a new version of the artifact the base version belongs to. */
const versionRef = {
  threadId: ThreadId,
  itemId: TurnItemId,
};
export const OrchestrationV2SaveHtmlLibraryVersionInput = Schema.Union([
  Schema.Struct({ ...versionRef, restore: Schema.Literal(true) }),
  Schema.Struct({
    ...versionRef,
    // The server also checks the stored page against its byte limit.
    html: Schema.String.check(Schema.isMinLength(1), Schema.isMaxLength(25 * 1024 * 1024)),
  }),
]);
export type OrchestrationV2SaveHtmlLibraryVersionInput =
  typeof OrchestrationV2SaveHtmlLibraryVersionInput.Type;

export const OrchestrationV2SaveHtmlLibraryVersionResult = Schema.Struct({
  entry: HtmlLibraryEntry,
});
export type OrchestrationV2SaveHtmlLibraryVersionResult =
  typeof OrchestrationV2SaveHtmlLibraryVersionResult.Type;

export class OrchestrationV2SaveHtmlLibraryVersionError extends Schema.TaggedError<OrchestrationV2SaveHtmlLibraryVersionError>()(
  "OrchestrationV2SaveHtmlLibraryVersionError",
  { detail: Schema.String, cause: Schema.optional(Schema.Defect()) },
) {
  override get message(): string {
    return this.detail;
  }
}
