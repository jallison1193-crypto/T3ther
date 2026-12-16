import { EnvironmentId, ProjectId, RunId, ThreadId } from "@t3tools/contracts";
import type { EnvironmentServerConfig } from "@t3tools/client-runtime/connection";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../test/render";
import { openCommandPalette } from "~/commandPaletteBus";
import type { SidebarProjectSnapshot } from "~/sidebarProjectGrouping";
import { makeThreadFixture } from "~/test-fixtures";
import { SidebarProvider } from "../ui/sidebar";
import { ProjectsPage } from "./ProjectsPage";

const mocks = vi.hoisted(() => ({
  threads: [] as ReadonlyArray<EnvironmentThreadShell>,
  serverConfigs: new Map<EnvironmentId, EnvironmentServerConfig>(),
  projectGroups: [] as SidebarProjectSnapshot[],
}));

vi.mock(import("~/commandPaletteBus"), () => ({
  openCommandPalette: vi.fn(),
}));
vi.mock(import("~/bots/useBots"), () => ({ useAnyBotsEnabled: () => true }));
vi.mock(import("~/state/entities"), async (original) => ({
  ...(await original()),
  useQuietThreadShell: () => null,
  useQuietThreadShells: () => mocks.threads,
  useServerConfigs: () => mocks.serverConfigs,
}));
vi.mock(import("../settings/useSettingsProjectGroups"), () => ({
  useSettingsProjectGroups: () => mocks.projectGroups,
}));

function makeGroupSnapshot(input: {
  readonly projectKey: string;
  readonly title: string;
  readonly id: ProjectId;
  readonly environmentId?: EnvironmentId;
  readonly updatedAt?: string;
  readonly isScratch?: true;
}): SidebarProjectSnapshot {
  const environmentId = input.environmentId ?? EnvironmentId.make("environment-local");
  const updatedAt = input.updatedAt ?? "2026-01-01T00:00:00.000Z";
  const project = {
    id: input.id,
    environmentId,
    title: input.title,
    workspaceRoot: `/repo/${input.title}`,
    defaultModelSelection: null,
    scripts: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt,
    ...(input.isScratch ? { isScratch: true as const } : {}),
  };
  return {
    ...project,
    projectKey: input.projectKey,
    displayName: input.title,
    groupedProjectCount: 1,
    environmentPresence: "local-only",
    allRemoteMembersAreDesktopLocal: false,
    allRemoteMembersAreWsl: false,
    memberProjects: [{ ...project, physicalProjectKey: input.projectKey, environmentLabel: null }],
    memberProjectRefs: [{ environmentId, projectId: input.id }],
    remoteEnvironmentLabels: [],
    pinned: false,
    archived: false,
  };
}

describe("ProjectsPage", () => {
  it("renders non-bot, non-scratch project cards sorted by activity and navigates to project home", async () => {
    const local = EnvironmentId.make("environment-local");
    const alphaId = ProjectId.make("alpha");
    const betaId = ProjectId.make("beta");
    const botId = ProjectId.make("bot");
    const scratchId = ProjectId.make("scratch");

    mocks.serverConfigs = new Map([
      [
        local,
        {
          settings: {
            botsEnabled: true,
            projectSettingsOverrides: {
              [botId]: { bot: {} },
            },
          },
        } as unknown as EnvironmentServerConfig,
      ],
    ]);
    mocks.projectGroups = [
      makeGroupSnapshot({
        projectKey: "repo-alpha",
        title: "Alpha",
        id: alphaId,
        updatedAt: "2026-01-01T00:00:00Z",
      }),
      makeGroupSnapshot({
        projectKey: "repo-beta",
        title: "Beta",
        id: betaId,
        updatedAt: "2026-01-02T00:00:00Z",
      }),
      makeGroupSnapshot({
        projectKey: "bot-daily",
        title: "Daily Bot",
        id: botId,
        updatedAt: "2026-01-09T00:00:00Z",
      }),
      makeGroupSnapshot({
        projectKey: "scratch-local",
        title: "Scratch",
        id: scratchId,
        isScratch: true,
        updatedAt: "2026-01-09T00:00:00Z",
      }),
    ];
    mocks.threads = [
      makeThreadFixture({
        id: ThreadId.make("alpha-waiting"),
        environmentId: local,
        projectId: alphaId,
        hasPendingApprovals: true,
        updatedAt: "2026-01-08T00:00:00Z",
      }),
      makeThreadFixture({
        id: ThreadId.make("alpha-working"),
        environmentId: local,
        projectId: alphaId,
        latestRun: {
          runId: RunId.make("run-1"),
          status: "running",
          requestedAt: "2026-01-07T00:00:00Z",
          startedAt: "2026-01-07T00:00:00Z",
          completedAt: null,
          assistantMessageId: null,
        },
        updatedAt: "2026-01-07T00:00:00Z",
      }),
    ];

    await page.viewport(1280, 800);
    await using screen = await render(
      <SidebarProvider>
        <ProjectsPage />
      </SidebarProvider>,
      { router: "/projects" },
    );

    await expect
      .element(screen.getByRole("heading", { name: "Projects", exact: true }))
      .toBeVisible();
    const links = Array.from(screen.container.querySelectorAll("a"));
    expect(links.map((link) => link.getAttribute("href"))).toEqual([
      "/projects/repo-alpha",
      "/projects/repo-beta",
    ]);
    expect(links[0]!.textContent).toContain("Alpha");
    expect(links[0]!.textContent).toContain("1 waiting on you");
    expect(links[0]!.textContent).toContain("1 working");
    expect(links[1]!.textContent).toContain("Beta");
    expect(links[1]!.textContent).toContain("No active threads");
    await expect.element(screen.getByText("Daily Bot")).not.toBeInTheDocument();
    await expect.element(screen.getByText("Scratch")).not.toBeInTheDocument();

    await screen.getByRole("link", { name: /Alpha/ }).click();
    await vi.waitFor(() =>
      expect(screen.router!.state.location.pathname).toBe("/projects/repo-alpha"),
    );
  });

  it("keeps archived projects in a collapsed Archived section", async () => {
    mocks.serverConfigs = new Map();
    mocks.threads = [];
    mocks.projectGroups = [
      makeGroupSnapshot({ projectKey: "repo-open", title: "Open", id: ProjectId.make("open") }),
      {
        ...makeGroupSnapshot({
          projectKey: "repo-done",
          title: "Done",
          id: ProjectId.make("done"),
        }),
        archived: true,
      },
    ];

    await page.viewport(1280, 800);
    await using screen = await render(
      <SidebarProvider>
        <ProjectsPage />
      </SidebarProvider>,
      { router: "/projects" },
    );

    await expect.element(screen.getByRole("link", { name: /Open/ })).toBeVisible();
    await expect.element(screen.getByRole("link", { name: /Done/ })).not.toBeInTheDocument();
    const trigger = screen.getByRole("button", { name: /Archived/ });
    await expect.element(trigger).toHaveTextContent("Archived1");
    await trigger.click();
    await expect.element(screen.getByRole("link", { name: /Done/ })).toBeVisible();
  });

  it("shows an empty state with Add project action and fits narrow viewports", async () => {
    mocks.serverConfigs = new Map();
    mocks.projectGroups = [];
    mocks.threads = [];
    vi.mocked(openCommandPalette).mockClear();

    await page.viewport(390, 844);
    await using screen = await render(
      <SidebarProvider>
        <ProjectsPage />
      </SidebarProvider>,
      { router: "/projects" },
    );

    await expect.element(screen.getByText("No projects yet")).toBeVisible();
    await screen.getByRole("button", { name: "Add project", exact: true }).click();
    expect(openCommandPalette).toHaveBeenCalledWith({ open: "add-project" });
    expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(
      document.documentElement.clientWidth,
    );
  });
});
