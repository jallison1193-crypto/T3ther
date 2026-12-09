import { DEFAULT_SERVER_SETTINGS, EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { legacyPinnedCoordinatorRefs, pinnedSidebarProjects } from "./pinnedProjects.logic";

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
