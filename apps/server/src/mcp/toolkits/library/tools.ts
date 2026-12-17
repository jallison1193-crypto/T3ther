import {
  clampedPositiveInt,
  HTML_LIBRARY_COMMENT_MAX_LENGTH,
  HtmlLibraryReview,
  HtmlLibraryVersionRef,
  IsoDateTime,
  OrchestratorMcpEnvironmentTarget,
  OrchestratorMcpFailure,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { Tool, Toolkit } from "effect/ai";

import * as HtmlLibrary from "../../../orchestration-v2/HtmlLibrary.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const LibraryPage = Schema.Struct({
  artifactId: Schema.String,
  title: Schema.String,
  threadId: ThreadId,
  threadTitle: Schema.String,
  itemId: TurnItemId,
  projectId: ProjectId,
  projectTitle: Schema.String,
  pinned: Schema.Boolean,
  pinnedAt: Schema.optionalKey(IsoDateTime),
  updatedAt: IsoDateTime,
  editedByUser: Schema.optionalKey(Schema.Boolean),
  providerInstanceId: Schema.optionalKey(ProviderInstanceId),
  runId: Schema.optionalKey(RunId),
});

const shared = {
  failure: OrchestratorMcpFailure,
  failureMode: "return" as const,
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    HtmlLibrary.HtmlLibrary,
  ],
};

const LibraryReadTool = Tool.make("t3_library_read", {
  ...shared,
  description:
    "List HTML Library pages by project or pin. Pass `version` to read its comments and version history. Use a page's `artifactId` with html_render to publish a new version.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    projectId: Schema.optional(ProjectId),
    pinned: Schema.optional(Schema.Boolean),
    limit: Schema.optional(clampedPositiveInt(100)),
    version: Schema.optional(HtmlLibraryVersionRef),
  }),
  success: Schema.Struct({
    pages: Schema.Array(LibraryPage),
    hasMore: Schema.Boolean,
    review: Schema.optionalKey(HtmlLibraryReview),
  }),
})
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false);

const LibraryUpdateTool = Tool.make("t3_library_update", {
  ...shared,
  description:
    "Update a version by threadId and itemId. Use addComment or reply with body; reply, resolve, and reopen take a root commentId. Pin, unpin, or rename only when asked. An empty title restores it.",
  parameters: Schema.Struct({
    environmentId: OrchestratorMcpEnvironmentTarget,
    action: Schema.Literals(["pin", "unpin", "rename", "addComment", "reply", "resolve", "reopen"]),
    threadId: ThreadId,
    itemId: TurnItemId,
    title: Schema.optional(Schema.String.check(Schema.isMaxLength(500))),
    body: Schema.optional(Schema.String.check(Schema.isMaxLength(HTML_LIBRARY_COMMENT_MAX_LENGTH))),
    commentId: Schema.optional(Schema.String.check(Schema.isUUID())),
  }),
  success: Schema.Struct({
    page: LibraryPage,
    review: Schema.optionalKey(HtmlLibraryReview),
  }),
}).annotate(Tool.Destructive, true);

export const LibraryToolkit = Toolkit.make(LibraryReadTool, LibraryUpdateTool);
