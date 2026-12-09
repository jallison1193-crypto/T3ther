import { EnvironmentId, ProjectId, RunId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { makeThreadFixture } from "~/test-fixtures";
import {
  buildProjectsSpaceEntries,
  isProjectsRoute,
  type ProjectsSpaceGroupInput,
} from "./projectsPage.logic";

function makeGroup(
  overrides: Partial<ProjectsSpaceGroupInput> & {
    readonly projectKey: string;
    readonly displayName: string;
    readonly memberProjects: ProjectsSpaceGroupInput["memberProjects"];
  },
): ProjectsSpaceGroupInput {
  return {
    archived: false,
    ...overrides,
  };
}

describe("isProjectsRoute", () => {
  it("matches only the projects index route", () => {
    expect(isProjectsRoute("/projects")).toBe(true);
    expect(isProjectsRoute("/projects/")).toBe(true);
    expect(isProjectsRoute("/projects/abc")).toBe(false);
    expect(isProjectsRoute("/projects/abc/threads")).toBe(false);
    expect(isProjectsRoute("/projects/abc/library")).toBe(false);
    expect(isProjectsRoute("/library")).toBe(false);
    expect(isProjectsRoute("/")).toBe(false);
  });
});

describe("buildProjectsSpaceEntries", () => {
  it("excludes scratch, bot, and archived projects, aggregates multi-environment counts, and sorts newest first", () => {
    const local = EnvironmentId.make("environment-local");
    const remote = EnvironmentId.make("environment-remote");
    const alphaId = ProjectId.make("alpha");
    const betaId = ProjectId.make("beta");
    const betaRemoteId = ProjectId.make("beta-remote");
    const gammaId = ProjectId.make("gamma");
    const botId = ProjectId.make("bot");
    const scratchId = ProjectId.make("scratch");
    const archivedId = ProjectId.make("archived");
    const alphaCoordinator = ThreadId.make("alpha-coordinator");

    const projectGroups = [
      makeGroup({
        projectKey: "alpha",
        displayName: "Alpha",
        updatedAt: "2026-01-01T00:00:00Z",
        memberProjects: [{ environmentId: local, id: alphaId, updatedAt: "2026-01-01T00:00:00Z" }],
      }),
      makeGroup({
        projectKey: "beta",
        displayName: "Beta",
        updatedAt: "2026-01-02T00:00:00Z",
        memberProjects: [
          { environmentId: local, id: betaId, updatedAt: "2026-01-02T00:00:00Z" },
          { environmentId: remote, id: betaRemoteId, updatedAt: "2026-01-02T00:00:00Z" },
        ],
      }),
      makeGroup({
        projectKey: "gamma",
        displayName: "Gamma",
        updatedAt: "2026-01-04T00:00:00Z",
        memberProjects: [{ environmentId: local, id: gammaId, updatedAt: "2026-01-04T00:00:00Z" }],
      }),
      makeGroup({
        projectKey: "bot",
        displayName: "Inbox Bot",
        memberProjects: [{ environmentId: local, id: botId }],
      }),
      makeGroup({
        projectKey: "scratch",
        displayName: "Scratch",
        isScratch: true,
        memberProjects: [{ environmentId: local, id: scratchId, isScratch: true }],
      }),
      makeGroup({
        projectKey: "archived",
        displayName: "Archived",
        archived: true,
        memberProjects: [{ environmentId: local, id: archivedId }],
      }),
    ];

    const threads = [
      // Coordinator activity moves Alpha to the top without inflating working/waiting thread counts.
      makeThreadFixture({
        id: alphaCoordinator,
        environmentId: local,
        projectId: alphaId,
        hasPendingApprovals: true,
        updatedAt: "2026-01-10T00:00:00Z",
      }),
      makeThreadFixture({
        id: ThreadId.make("alpha-waiting"),
        environmentId: local,
        projectId: alphaId,
        hasPendingUserInput: true,
        updatedAt: "2026-01-05T00:00:00Z",
      }),
      makeThreadFixture({
        id: ThreadId.make("beta-local-working"),
        environmentId: local,
        projectId: betaId,
        latestRun: {
          runId: RunId.make("run-1"),
          status: "running",
          requestedAt: "2026-01-06T00:00:00Z",
          startedAt: "2026-01-06T00:00:00Z",
          completedAt: null,
          assistantMessageId: null,
        },
        updatedAt: "2026-01-06T00:00:00Z",
      }),
      makeThreadFixture({
        id: ThreadId.make("beta-remote-waiting"),
        environmentId: remote,
        projectId: betaRemoteId,
        hasPendingApprovals: true,
        updatedAt: "2026-01-08T00:00:00Z",
      }),
      makeThreadFixture({
        id: ThreadId.make("beta-remote-archived"),
        environmentId: remote,
        projectId: betaRemoteId,
        hasPendingApprovals: true,
        archivedAt: "2026-01-09T00:00:00Z",
        updatedAt: "2026-01-09T00:00:00Z",
      }),
    ];

    const entries = buildProjectsSpaceEntries({
      projectGroups,
      threads,
      getServerSettings: (environmentId) =>
        environmentId === local
          ? {
              projectSettingsOverrides: {
                [alphaId]: { coordinatorThreadId: alphaCoordinator },
                [botId]: { bot: {} },
              },
            }
          : undefined,
    });

    expect(
      entries.map((entry) => ({
        key: entry.group.projectKey,
        lastActivityAt: entry.lastActivityAt,
        workingCount: entry.workingCount,
        waitingCount: entry.waitingCount,
      })),
    ).toEqual([
      {
        key: "alpha",
        lastActivityAt: "2026-01-10T00:00:00Z",
        workingCount: 0,
        waitingCount: 1,
      },
      {
        key: "beta",
        lastActivityAt: "2026-01-08T00:00:00Z",
        workingCount: 1,
        waitingCount: 1,
      },
      {
        key: "gamma",
        lastActivityAt: "2026-01-04T00:00:00Z",
        workingCount: 0,
        waitingCount: 0,
      },
    ]);
  });

  it("lists only archived projects when asked for the archived section", () => {
    const local = EnvironmentId.make("environment-local");
    const entries = buildProjectsSpaceEntries({
      projectGroups: [
        makeGroup({
          projectKey: "open",
          displayName: "Open",
          memberProjects: [{ environmentId: local, id: ProjectId.make("open") }],
        }),
        makeGroup({
          projectKey: "done",
          displayName: "Done",
          archived: true,
          memberProjects: [{ environmentId: local, id: ProjectId.make("done") }],
        }),
      ],
      threads: [],
      getServerSettings: () => undefined,
      archived: true,
    });

    expect(entries.map((entry) => entry.group.projectKey)).toEqual(["done"]);
  });
});
