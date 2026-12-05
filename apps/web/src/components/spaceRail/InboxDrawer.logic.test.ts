import { EnvironmentId, ProjectId, RunId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { makeThreadFixture } from "~/test-fixtures";
import { inboxBadgeLabel, needsYouThreads } from "./InboxDrawer.logic";

describe("needsYouThreads", () => {
  it("includes waiting reasons across modes and environments, newest first, with the existing visibility rules", () => {
    const remote = EnvironmentId.make("remote");
    const botProject = ProjectId.make("bot");
    const coordinator = ThreadId.make("coordinator");
    const waiting = makeThreadFixture({ id: ThreadId.make("approval"), hasPendingApprovals: true });
    const workThread = makeThreadFixture({
      id: ThreadId.make("input"),
      environmentId: remote,
      hasPendingUserInput: true,
      updatedAt: "2026-01-03T00:00:00Z",
    });
    const threads = [
      waiting,
      { ...workThread, source: { ...workThread.source, tags: ["mode:work"] } },
      makeThreadFixture({
        id: ThreadId.make("subagent-request"),
        pendingSubagentRequest: "approval",
        updatedAt: "2026-01-02T00:00:00Z",
      }),
      makeThreadFixture({
        id: ThreadId.make("failure"),
        lastVisitedAt: "2025-12-01T00:00:00Z",
        latestRun: {
          runId: RunId.make("failed"),
          status: "failed",
          requestedAt: null,
          startedAt: null,
          completedAt: "2026-01-01T00:00:00Z",
          assistantMessageId: null,
        },
      }),
      makeThreadFixture({
        id: ThreadId.make("bot-local"),
        projectId: botProject,
        hasPendingApprovals: true,
      }),
      makeThreadFixture({
        id: ThreadId.make("bot-remote"),
        projectId: botProject,
        environmentId: remote,
        hasPendingApprovals: true,
      }),
      makeThreadFixture({ id: coordinator, hasPendingApprovals: true }),
      makeThreadFixture({
        id: ThreadId.make("archived"),
        archivedAt: "2026-01-01T00:00:00Z",
        hasPendingApprovals: true,
      }),
      makeThreadFixture({
        id: ThreadId.make("deleted"),
        deletedAt: "2026-01-01T00:00:00Z",
        hasPendingApprovals: true,
      }),
      makeThreadFixture({
        id: ThreadId.make("hidden"),
        hasPendingApprovals: true,
        lineage: {
          rootThreadId: waiting.id,
          parentThreadId: waiting.id,
          relationshipToParent: "subagent",
        },
      }),
      makeThreadFixture({ id: ThreadId.make("idle") }),
    ];
    const result = needsYouThreads(threads, (environmentId) => ({
      botsEnabled: environmentId !== remote,
      projectSettingsOverrides: {
        [waiting.projectId]: { coordinatorThreadId: coordinator },
        [botProject]: { bot: {} },
      },
    }));
    expect(result.map((thread) => thread.id)).toEqual([
      "input",
      "subagent-request",
      "approval",
      "failure",
      "bot-local",
    ]);
    expect(threads[0]).toBe(waiting);
  });
});

describe("inboxBadgeLabel", () => {
  it.each([
    [0, null],
    [1, "1"],
    [9, "9"],
    [10, "9+"],
    [150, "9+"],
  ] as const)("formats %i as %s", (count, label) => expect(inboxBadgeLabel(count)).toBe(label));
});
