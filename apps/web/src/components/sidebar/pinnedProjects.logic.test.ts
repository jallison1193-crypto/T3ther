import { DEFAULT_SERVER_SETTINGS, EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  legacyPinnedCoordinatorRefs,
  pinnedSidebarProjects,
  sortSidebarRecents,
} from "./pinnedProjects.logic";

it("sorts by messages and runs regardless of later sidebar actions", () => {
  const older = {
    id: "older",
    environmentId: "local",
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
    latestUserMessageAt: null,
    latestRun: null,
  };
  const messaged = {
    ...older,
    id: "messaged",
    latestUserMessageAt: "2026-01-02T00:00:00.000Z",
  };
  const ran = {
    ...older,
    id: "ran",
    latestRun: {
      requestedAt: older.createdAt,
      startedAt: older.createdAt,
      completedAt: "2026-01-03T00:00:00.000Z",
    },
  };
  const updatedAt = "2026-01-04T00:00:00.000Z";
  for (const action of [
    { settledAt: updatedAt },
    { snoozedAt: updatedAt },
    { pinnedAt: updatedAt },
    { title: "Renamed" },
  ]) {
    expect(sortSidebarRecents([messaged, { ...older, ...action, updatedAt }, ran])).toEqual([
      ran,
      messaged,
      { ...older, ...action, updatedAt },
    ]);
  }
});

describe("legacy coordinator pins", () => {
  it("shows one project across linked environments and keeps the pin reversible", () => {
    const project = {
      projectKey: "shared-project",
      displayName: "Shared project",
      archived: false,
      pinned: false,
      memberProjects: [
        { environmentId: EnvironmentId.make("local"), id: ProjectId.make("local-project") },
        { environmentId: EnvironmentId.make("remote"), id: ProjectId.make("remote-project") },
      ],
    };
    const coordinator = ThreadId.make("coordinator");
    const getSettings = (id: EnvironmentId) => ({
      ...DEFAULT_SERVER_SETTINGS,
      projectSettingsOverrides: Object.fromEntries(
        project.memberProjects
          .filter((member) => member.environmentId === id)
          .map((member) => [member.id, { coordinatorThreadId: coordinator }]),
      ),
    });
    const readPinned = () => ({ pinnedAt: "2026-12-09T00:00:00.000Z", deletedAt: null });
    expect(pinnedSidebarProjects([project], getSettings, readPinned)).toEqual([project]);
    expect(legacyPinnedCoordinatorRefs(project.memberProjects, getSettings, readPinned)).toEqual([
      { environmentId: "local", threadId: coordinator },
      { environmentId: "remote", threadId: coordinator },
    ]);
    expect(
      pinnedSidebarProjects([project], getSettings, () => ({ pinnedAt: null, deletedAt: null })),
    ).toEqual([]);
    const pinned = { ...project, pinned: true };
    expect(pinnedSidebarProjects([pinned], getSettings, () => null)).toEqual([pinned]);
  });
});
