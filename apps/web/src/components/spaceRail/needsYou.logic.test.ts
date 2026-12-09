import { EnvironmentId, ProjectId, RunId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { makeThreadFixture } from "~/test-fixtures";
import { needsYouThreads, waitingSpacesForNeedsYou } from "./needsYou.logic";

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

describe("waitingSpacesForNeedsYou", () => {
  it("classifies waiting threads into code, work, and bots using existing mode and bot rules", () => {
    const remote = EnvironmentId.make("remote");
    const botProject = ProjectId.make("bot");
    const codeWaiting = makeThreadFixture({
      id: ThreadId.make("code-1"),
      hasPendingApprovals: true,
    });
    const workWaitingBase = makeThreadFixture({
      id: ThreadId.make("work-1"),
      hasPendingUserInput: true,
    });
    const workWaiting = {
      ...workWaitingBase,
      source: { ...workWaitingBase.source, tags: ["mode:work"] },
    };
    const botWaiting = makeThreadFixture({
      id: ThreadId.make("bot-1"),
      projectId: botProject,
      hasPendingApprovals: true,
    });
    const disabledRemoteBotWaiting = makeThreadFixture({
      id: ThreadId.make("bot-remote"),
      environmentId: remote,
      projectId: botProject,
      hasPendingApprovals: true,
    });
    const idleThread = makeThreadFixture({ id: ThreadId.make("idle-1") });
    const getSettings = (environmentId: EnvironmentId) => ({
      botsEnabled: environmentId !== remote,
      projectSettingsOverrides: {
        [botProject]: { bot: {} },
      },
    });

    expect([...waitingSpacesForNeedsYou([idleThread], getSettings)]).toEqual([]);
    expect([...waitingSpacesForNeedsYou([codeWaiting], getSettings)]).toEqual(["code"]);
    expect([...waitingSpacesForNeedsYou([workWaiting], getSettings)]).toEqual(["work"]);
    expect([...waitingSpacesForNeedsYou([botWaiting], getSettings)]).toEqual(["bots"]);
    expect([...waitingSpacesForNeedsYou([disabledRemoteBotWaiting], getSettings)]).toEqual([]);
    expect(
      [...waitingSpacesForNeedsYou([codeWaiting, workWaiting, botWaiting], getSettings)].toSorted(),
    ).toEqual(["bots", "code", "work"]);
  });
});
