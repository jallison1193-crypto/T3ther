import * as Schema from "effect/Schema";
import { ThreadId } from "./baseSchemas.ts";

export const ThreadTetherGetInput = Schema.Struct({
  childThreadId: ThreadId,
  notifyThreadId: ThreadId,
});
export type ThreadTetherGetInput = typeof ThreadTetherGetInput.Type;

export const ThreadTetherSetInput = Schema.Struct({
  childThreadId: ThreadId,
  notifyThreadId: ThreadId,
  tethered: Schema.Boolean,
});
export type ThreadTetherSetInput = typeof ThreadTetherSetInput.Type;

export const ThreadTetherStatus = Schema.Struct({
  tethered: Schema.Boolean,
  /** Set when not tethered to the asked thread because another one receives the reports. */
  reportsToThreadId: Schema.optional(ThreadId),
});
export type ThreadTetherStatus = typeof ThreadTetherStatus.Type;

const ThreadTetherFailure = Schema.Literals([
  "not_coordinator",
  "thread_not_found",
  "same_thread",
  "operation_failed",
]);

export class ThreadTetherError extends Schema.TaggedError<ThreadTetherError>()(
  "ThreadTetherError",
  {
    childThreadId: ThreadId,
    notifyThreadId: ThreadId,
    reason: ThreadTetherFailure,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    switch (this.reason) {
      case "not_coordinator":
        return "The target thread is not the coordinator for this thread's project.";
      case "thread_not_found":
        return "The thread was not found.";
      case "same_thread":
        return "A thread cannot tether to itself.";
      case "operation_failed":
        return "Failed to update coordinator tether.";
    }
  }
}
