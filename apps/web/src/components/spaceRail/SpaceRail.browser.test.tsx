import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import type { EnvironmentServerConfig } from "@t3tools/client-runtime/connection";
import { describe, expect, it, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../test/render";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import type { SidebarProjectSnapshot } from "~/sidebarProjectGrouping";
import { makeThreadFixture } from "~/test-fixtures";
import { SidebarChromeHeader } from "../sidebar/SidebarChrome";
import { useSidebarModeTabs } from "../sidebar/useSidebarModeTabs";
import { AppSidebarLayout } from "../AppSidebarLayout";
import { useSidebarModeStore } from "./sidebarModeStore";
import { useSpacePaletteItems } from "./useSpacePaletteItems";

const mocks = vi.hoisted(() => ({
  botsEnabled: true,
  threads: [] as ReadonlyArray<EnvironmentThreadShell>,
  serverConfigs: new Map<EnvironmentId, EnvironmentServerConfig>(),
  projectGroups: [] as SidebarProjectSnapshot[],
}));
vi.mock(import("~/bots/useBots"), () => ({ useAnyBotsEnabled: () => mocks.botsEnabled }));
vi.mock(import("~/hooks/useSettings"), async (original) => {
  const settings = await original();
  return {
    ...settings,
    persistClientSettingsPatch: vi.fn<typeof settings.persistClientSettingsPatch>((patch) =>
      settings.persistClientSettingsPatch(patch, async () => undefined),
    ),
  };
});
vi.mock(import("~/state/entities"), async (original) => ({
  ...(await original()),
  useQuietThreadShell: () => null,
  useQuietThreadShells: () => mocks.threads,
  useServerConfigs: () => mocks.serverConfigs,
}));
vi.mock(import("../settings/useSettingsProjectGroups"), () => ({
  useSettingsProjectGroups: () => mocks.projectGroups,
}));
vi.mock(import("../Sidebar"), () => ({ default: TestDrawer }));
vi.mock(import("../sidebar/ProjectsSidebar"), () => ({ ProjectsSidebar: TestDrawer }));

function TestDrawer() {
  const { effectiveModeFilter } = useSidebarModeTabs();
  return (
    <>
      <SidebarChromeHeader isElectron={false} />
      <p data-testid="drawer-mode">{effectiveModeFilter}</p>
    </>
  );
}

function PaletteActions() {
  const items = useSpacePaletteItems();
  return items.map((item) => (
    <button key={item.value} type="button" onClick={() => void item.run()}>
      {item.title}
    </button>
  ));
}

function makeProjectGroupSnapshot(
  projectKey: string,
  title: string,
  id: ProjectId,
  environmentId: EnvironmentId = EnvironmentId.make("environment-local"),
): SidebarProjectSnapshot {
  const project = {
    id,
    environmentId,
    title,
    workspaceRoot: `/repo/${title}`,
    defaultModelSelection: null,
    scripts: [],
    createdAt: "2026-01-01T00:00:00.000Z",
    updatedAt: "2026-01-01T00:00:00.000Z",
  };
  return {
    ...project,
    projectKey,
    displayName: title,
    groupedProjectCount: 1,
    environmentPresence: "local-only",
    allRemoteMembersAreDesktopLocal: false,
    allRemoteMembersAreWsl: false,
    memberProjects: [{ ...project, physicalProjectKey: projectKey, environmentLabel: null }],
    memberProjectRefs: [{ environmentId, projectId: id }],
    remoteEnvironmentLabels: [],
    pinned: false,
    archived: false,
  };
}

function setup(layout: "threads" | "projects" = "threads") {
  mocks.botsEnabled = true;
  mocks.threads = [];
  mocks.serverConfigs = new Map();
  mocks.projectGroups = [];
  localStorage.removeItem("chat_thread_sidebar_open");
  useSidebarModeStore.setState(useSidebarModeStore.getInitialState(), true);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    sidebarModeFilter: "all",
    sidebarLayout: layout,
    sidebarNeedsYouEnabled: true,
    panelAnimationDurationMs: 0,
  });
}

describe("SpaceRail", () => {
  it.each(["threads", "projects"] as const)(
    "switches the %s drawer and opens its rail destinations",
    async (layout) => {
      setup(layout);
      mocks.projectGroups = [
        makeProjectGroupSnapshot("repo-alpha", "Alpha", ProjectId.make("alpha")),
      ];
      await page.viewport(1280, 800);
      using _platform = vi.spyOn(navigator, "platform", "get").mockReturnValue("Win32");
      await using screen = await render(
        <AppSidebarLayout>
          <main>
            <PaletteActions />
          </main>
        </AppSidebarLayout>,
      );
      const rail = screen.getByRole("navigation", { name: "Spaces" });
      const work = screen
        .getByRole("group", { name: "Thread mode" })
        .getByRole("button", { name: "Work", exact: true });
      const projects = rail.getByRole("button", { name: "Projects", exact: true });
      const drawer = screen.getByTestId("drawer-mode");
      const wrapper = screen.container.querySelector('[data-slot="sidebar-wrapper"]')!;
      const container = screen.container.querySelector('[data-slot="sidebar-container"]')!;
      const railElement = screen.container.querySelector("[data-space-rail]")!;
      expect(railElement.getBoundingClientRect().width).toBe(52);
      expect(container.getBoundingClientRect().left).toBe(52);
      await expect.element(drawer).toHaveTextContent("code");
      await expect.element(rail.getByRole("button", { name: /Inbox/ })).not.toBeInTheDocument();
      await expect
        .element(rail.getByRole("button", { name: "All", exact: true }))
        .not.toBeInTheDocument();

      const spaceButtons = Array.from(railElement.querySelectorAll("button[aria-pressed]")).map(
        (button) => button.getAttribute("aria-label"),
      );
      expect(spaceButtons).toEqual(["Projects", "Bots", "Library", "Plugins", "Scheduled tasks"]);

      await work.click();
      await expect.element(drawer).toHaveTextContent("work");
      await work.click();
      expect(wrapper.getAttribute("data-sidebar-state")).toBe("expanded");
      const bots = rail.getByRole("button", { name: "Bots", exact: true });
      await bots.click();
      await expect.element(drawer).toHaveTextContent("bots");
      await bots.click();
      await vi.waitFor(() => expect(wrapper.getAttribute("data-sidebar-state")).toBe("collapsed"));
      await bots.click();
      await vi.waitFor(() => expect(wrapper.getAttribute("data-sidebar-state")).toBe("expanded"));

      await projects.click();
      await vi.waitFor(() => expect(screen.router!.state.location.pathname).toBe("/projects"));
      await expect.element(projects).toHaveAttribute("aria-pressed", "true");
      await expect
        .element(screen.getByRole("heading", { name: "Projects", exact: true }))
        .toBeVisible();
      await screen.getByRole("button", { name: "Alpha", exact: true }).click();
      await vi.waitFor(() =>
        expect(screen.router!.state.location.pathname).toBe("/projects/repo-alpha"),
      );

      await rail.getByRole("button", { name: "Library", exact: true }).click();
      await vi.waitFor(() => expect(screen.router!.state.location.pathname).toBe("/library"));
      await expect
        .element(rail.getByRole("button", { name: "Library", exact: true }))
        .toHaveAttribute("aria-pressed", "true");
      await expect
        .element(screen.getByRole("heading", { name: "Library", exact: true }))
        .toBeVisible();

      await screen.getByRole("button", { name: "Go to Projects", exact: true }).click();
      await vi.waitFor(() => expect(screen.router!.state.location.pathname).toBe("/projects"));
      await expect.element(projects).toHaveAttribute("aria-pressed", "true");

      await screen.getByRole("button", { name: "Go to Work", exact: true }).click();
      await vi.waitFor(() => expect(screen.router!.state.location.pathname).toBe("/"));
      await expect.element(drawer).toHaveTextContent("work");

      await userEvent.keyboard("{Control>}{Alt>}1{/Alt}{/Control}");
      await vi.waitFor(() => expect(screen.router!.state.location.pathname).toBe("/projects"));
      await userEvent.keyboard("{Control>}{Alt>}2{/Alt}{/Control}");
      await vi.waitFor(() => expect(screen.router!.state.location.pathname).toBe("/"));
      await expect.element(drawer).toHaveTextContent("code");
      expect(screen.container.querySelectorAll('[aria-label="Settings"]')).toHaveLength(1);
      await rail.getByRole("button", { name: "Plugins", exact: true }).click();
      await vi.waitFor(() =>
        expect(screen.router!.state.location.pathname).toBe("/settings/plugins"),
      );
      await rail.getByRole("button", { name: "Scheduled tasks", exact: true }).click();
      await vi.waitFor(() =>
        expect(screen.router!.state.location.pathname).toBe("/settings/scheduled-tasks"),
      );
    },
  );

  it("shows waiting dots and accessible labels on Code, Work, and Bots icons without counts", async () => {
    setup("threads");
    const local = EnvironmentId.make("environment-local");
    const botProject = ProjectId.make("bot-project");
    mocks.serverConfigs = new Map([
      [
        local,
        {
          settings: {
            botsEnabled: true,
            projectSettingsOverrides: {
              [botProject]: { bot: {} },
            },
          },
        } as unknown as EnvironmentServerConfig,
      ],
    ]);
    const workBase = makeThreadFixture({
      id: ThreadId.make("work-waiting"),
      environmentId: local,
      hasPendingUserInput: true,
    });
    mocks.threads = [
      makeThreadFixture({
        id: ThreadId.make("code-waiting"),
        environmentId: local,
        hasPendingApprovals: true,
      }),
      { ...workBase, source: { ...workBase.source, tags: ["mode:work"] } },
      makeThreadFixture({
        id: ThreadId.make("bot-waiting"),
        environmentId: local,
        projectId: botProject,
        hasPendingApprovals: true,
      }),
    ];

    await page.viewport(1280, 800);
    await using screen = await render(
      <AppSidebarLayout>
        <main />
      </AppSidebarLayout>,
    );
    const rail = screen.getByRole("navigation", { name: "Spaces" });
    await expect
      .element(screen.getByRole("button", { name: "Code (waiting on you)", exact: true }))
      .toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Work (waiting on you)", exact: true }))
      .toBeVisible();
    await expect
      .element(rail.getByRole("button", { name: "Bots (waiting on you)", exact: true }))
      .toBeVisible();
    await expect.element(rail.getByRole("button", { name: "Projects", exact: true })).toBeVisible();
    await expect.element(rail.getByRole("button", { name: "Library", exact: true })).toBeVisible();

    const dots = screen.container.querySelectorAll("[data-waiting-dot]");
    expect(dots).toHaveLength(3);
    for (const dot of dots) {
      expect(dot.textContent).toBe("");
    }

    mocks.threads = [
      makeThreadFixture({
        id: ThreadId.make("work-only"),
        environmentId: local,
        hasPendingApprovals: true,
        source: { ...workBase.source, tags: ["mode:work"] },
      }),
    ];
    await screen.rerender(
      <AppSidebarLayout key="work-only">
        <main />
      </AppSidebarLayout>,
    );
    await expect.element(screen.getByRole("button", { name: "Code", exact: true })).toBeVisible();
    await expect
      .element(screen.getByRole("button", { name: "Work (waiting on you)", exact: true }))
      .toBeVisible();
    await expect.element(rail.getByRole("button", { name: "Bots", exact: true })).toBeVisible();
    expect(screen.container.querySelectorAll("[data-waiting-dot]")).toHaveLength(1);
  });

  it("puts the rail inside a narrow sidebar sheet", async () => {
    setup();
    await page.viewport(390, 844);
    await using screen = await render(
      <AppSidebarLayout>
        <main />
      </AppSidebarLayout>,
    );
    await screen.getByRole("button", { name: "Toggle main sidebar" }).click();
    const rail = page.getByRole("navigation", { name: "Spaces" });
    await expect.element(rail).toBeVisible();
    expect(rail.element().closest('[data-mobile="true"]')).not.toBeNull();
    await expect.element(rail.getByRole("button", { name: "Projects", exact: true })).toBeVisible();
    await page
      .getByRole("group", { name: "Thread mode" })
      .getByRole("button", { name: "Work", exact: true })
      .click();
    await expect.element(page.getByTestId("drawer-mode")).toHaveTextContent("work");
  });

  it("captions its buttons and gives them 44px targets on a touch phone", async () => {
    setup();
    const session = cdp() as unknown as { send: (method: string, params: object) => Promise<void> };
    await session.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
    await using _touch = {
      [Symbol.asyncDispose]: async () => {
        await session.send("Emulation.setTouchEmulationEnabled", { enabled: false });
        await page.viewport(1280, 800);
      },
    };
    await page.viewport(390, 844);
    await using screen = await render(
      <AppSidebarLayout>
        <main />
      </AppSidebarLayout>,
    );
    await screen.getByRole("button", { name: "Toggle main sidebar" }).click();
    const rail = page.getByRole("navigation", { name: "Spaces" });
    const modes = page.getByRole("group", { name: "Thread mode" });
    await expect.element(rail.getByText("Plugins", { exact: true })).toBeVisible();
    await expect.element(rail.getByText("Scheduled tasks", { exact: true })).toBeVisible();
    await expect.element(rail.getByText("Settings", { exact: true })).toBeVisible();
    await expect.element(modes.getByText("Work", { exact: true })).toBeVisible();

    const buttons = [
      ...rail.element().querySelectorAll("button"),
      ...modes.element().querySelectorAll("button"),
    ];
    expect(buttons.length).toBeGreaterThan(6);
    for (const button of buttons) {
      // The layout size, not the rect, which the sheet's opening transition scales.
      expect(button.offsetWidth, button.textContent ?? "").toBeGreaterThanOrEqual(44);
      expect(button.offsetHeight, button.textContent ?? "").toBeGreaterThanOrEqual(44);
    }
  });

  it("leaves Bots out of the rail when bots are off", async () => {
    setup();
    mocks.botsEnabled = false;
    await page.viewport(1280, 800);
    await using screen = await render(
      <AppSidebarLayout>
        <main />
      </AppSidebarLayout>,
    );
    const rail = screen.getByRole("navigation", { name: "Spaces" });
    await expect.element(rail.getByRole("button", { name: "Projects", exact: true })).toBeVisible();
    await expect
      .element(
        screen
          .getByRole("group", { name: "Thread mode" })
          .getByRole("button", { name: "Work", exact: true }),
      )
      .toBeVisible();
    await expect
      .element(rail.getByRole("button", { name: "Bots", exact: true }))
      .not.toBeInTheDocument();
  });
});
