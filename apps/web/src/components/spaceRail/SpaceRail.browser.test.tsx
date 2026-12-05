import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { act, render } from "../../../test/render";
import { __setClientSettingsForTests, persistClientSettingsPatch } from "~/hooks/useSettings";
import { useSidebarModeTabs } from "../sidebar/useSidebarModeTabs";
import { AppSidebarLayout } from "../AppSidebarLayout";
import { useSidebarModeStore } from "./sidebarModeStore";
import { useSpacePaletteItems } from "./useSpacePaletteItems";
import { InboxLink } from "./InboxLink";
import { makeThreadFixture } from "~/test-fixtures";

const mocks = vi.hoisted(() => ({
  botsEnabled: true,
  threads: [] as ReadonlyArray<EnvironmentThreadShell>,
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
  useServerConfigs: () => new Map(),
}));
vi.mock(import("../settings/useSettingsProjectGroups"), () => ({
  useSettingsProjectGroups: () => [],
}));
vi.mock(import("../Sidebar"), () => ({ default: TestDrawer }));
vi.mock(import("../sidebar/ProjectsSidebar"), () => ({ ProjectsSidebar: TestDrawer }));

function TestDrawer() {
  const { effectiveModeFilter } = useSidebarModeTabs();
  return (
    <>
      <InboxLink />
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

function setup(layout: "threads" | "projects" = "threads") {
  mocks.botsEnabled = true;
  mocks.threads = [];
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
    "switches the %s drawer, collapses and reopens it, and navigates through Library and palette actions",
    async (layout) => {
      setup(layout);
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
      const work = rail.getByRole("button", { name: "Work", exact: true });
      const drawer = screen.getByTestId("drawer-mode");
      const wrapper = screen.container.querySelector('[data-slot="sidebar-wrapper"]')!;
      const container = screen.container.querySelector('[data-slot="sidebar-container"]')!;
      const railElement = screen.container.querySelector("[data-space-rail]")!;
      expect(railElement.getBoundingClientRect().width).toBe(52);
      expect(container.getBoundingClientRect().left).toBe(52);
      await expect.element(drawer).toHaveTextContent("code");
      await expect
        .element(rail.getByRole("button", { name: "All", exact: true }))
        .not.toBeInTheDocument();

      await work.click();
      await expect.element(drawer).toHaveTextContent("work");
      await work.click();
      await vi.waitFor(() => expect(wrapper.getAttribute("data-sidebar-state")).toBe("collapsed"));
      await expect.element(work).toBeVisible();
      await work.click();
      await vi.waitFor(() => expect(wrapper.getAttribute("data-sidebar-state")).toBe("expanded"));
      await expect.element(drawer).toHaveTextContent("work");
      await work.click();
      await rail.getByRole("button", { name: "Bots", exact: true }).click();
      await expect.element(drawer).toHaveTextContent("bots");
      expect(wrapper.getAttribute("data-sidebar-state")).toBe("expanded");

      await rail.getByRole("button", { name: "Library", exact: true }).click();
      await vi.waitFor(() => expect(screen.router!.state.location.pathname).toBe("/library"));
      await expect
        .element(rail.getByRole("button", { name: "Library", exact: true }))
        .toHaveAttribute("aria-pressed", "true");
      await expect
        .element(screen.getByRole("heading", { name: "Library", exact: true }))
        .toBeVisible();
      await expect
        .element(screen.getByRole("link", { name: "Open Library", exact: true }))
        .toHaveAttribute("href", "/library");
      await rail.getByRole("button", { name: "Inbox (0)", exact: true }).click();
      await expect
        .element(screen.getByRole("heading", { name: "Inbox", exact: true }))
        .toBeVisible();
      await rail.getByRole("button", { name: "Library", exact: true }).click();
      await expect
        .element(screen.getByRole("heading", { name: "Library", exact: true }))
        .toBeVisible();
      await screen.getByRole("button", { name: "Go to Work", exact: true }).click();
      await vi.waitFor(() => expect(screen.router!.state.location.pathname).toBe("/"));
      await expect.element(drawer).toHaveTextContent("work");
      await userEvent.keyboard("{Control>}{Alt>}2{/Alt}{/Control}");
      await expect.element(drawer).toHaveTextContent("code");
      expect(screen.container.querySelectorAll('[aria-label="Settings"]')).toHaveLength(1);
    },
  );

  it.each(["threads", "projects"] as const)(
    "opens the Inbox from the %s drawer, keeps it selected on thread navigation, and handles counts and empty states",
    async (layout) => {
      setup(layout);
      const remote = EnvironmentId.make("remote");
      const id = ThreadId.make("waiting");
      const workThread = makeThreadFixture({
        id,
        environmentId: remote,
        title: "Waiting remote",
        hasPendingUserInput: true,
        updatedAt: "2026-01-02T00:00:00Z",
      });
      mocks.threads = [
        makeThreadFixture({ id, title: "Waiting local", hasPendingApprovals: true }),
        { ...workThread, source: { ...workThread.source, tags: ["mode:work"] } },
        makeThreadFixture({ id: ThreadId.make("idle"), title: "Idle thread" }),
      ];
      await page.viewport(1280, 800);
      await using screen = await render(
        <AppSidebarLayout>
          <main>
            <PaletteActions />
          </main>
        </AppSidebarLayout>,
      );
      const rail = screen.getByRole("navigation", { name: "Spaces" });
      const inbox = rail.getByRole("button", { name: "Inbox (2)", exact: true });
      await expect.element(inbox).toBeVisible();
      await expect.element(rail.getByText("2", { exact: true })).toBeVisible();
      await screen.getByRole("button", { name: "2 waiting on you", exact: true }).click();
      await expect.element(inbox).toHaveAttribute("aria-pressed", "true");
      await expect.element(screen.getByRole("button", { name: /Waiting local/ })).toBeVisible();
      await expect
        .element(screen.getByRole("button", { name: /Idle thread/ }))
        .not.toBeInTheDocument();
      const rows = screen.container.querySelectorAll('[data-slot="sidebar-menu-button"]');
      const titles = Array.from(rows)
        .map((row) => row.textContent)
        .filter((title) => title?.includes("Waiting"));
      expect(titles).toEqual([
        expect.stringContaining("Waiting remote"),
        expect.stringContaining("Waiting local"),
      ]);
      await screen.getByRole("button", { name: /Waiting remote/ }).click();
      await vi.waitFor(() =>
        expect(screen.router!.state.location.pathname).toBe("/remote/waiting"),
      );
      await expect.element(inbox).toHaveAttribute("aria-pressed", "true");
      await expect
        .element(screen.getByRole("heading", { name: "Inbox", exact: true }))
        .toBeVisible();

      await rail.getByRole("button", { name: "Work", exact: true }).click();
      await expect.element(screen.getByTestId("drawer-mode")).toHaveTextContent("work");
      await userEvent.keyboard("{Control>}{Alt>}1{/Alt}{/Control}");
      await expect.element(inbox).toHaveAttribute("aria-pressed", "true");
      await rail.getByRole("button", { name: "Work", exact: true }).click();
      await screen.getByRole("button", { name: "Go to Inbox", exact: true }).click();
      await expect.element(inbox).toHaveAttribute("aria-pressed", "true");
      await act(() => useSidebarModeStore.setState(useSidebarModeStore.getInitialState(), true));
      await expect.element(screen.getByTestId("drawer-mode")).toHaveTextContent("work");

      await act(() => persistClientSettingsPatch({ sidebarNeedsYouEnabled: false }));
      await expect
        .element(screen.getByRole("button", { name: "2 waiting on you", exact: true }))
        .not.toBeInTheDocument();
      await inbox.click();
      mocks.threads = Array.from({ length: 12 }, (_, index) =>
        makeThreadFixture({ id: ThreadId.make(`waiting-${index}`), hasPendingApprovals: true }),
      );
      await screen.rerender(
        <AppSidebarLayout key="many-waiting">
          <main />
        </AppSidebarLayout>,
      );
      await expect.element(rail.getByText("9+", { exact: true })).toBeVisible();
      await expect
        .element(rail.getByRole("button", { name: "Inbox (12)", exact: true }))
        .toBeVisible();
      mocks.threads = [];
      await screen.rerender(
        <AppSidebarLayout key="empty-inbox">
          <main />
        </AppSidebarLayout>,
      );
      await expect.element(screen.getByText("Nothing needs you right now.")).toBeVisible();
      await expect.element(rail.getByText("9+", { exact: true })).not.toBeInTheDocument();
      await expect
        .element(rail.getByRole("button", { name: "Inbox (0)", exact: true }))
        .toHaveAttribute("aria-pressed", "true");
    },
  );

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
    await rail.getByRole("button", { name: "Work", exact: true }).click();
    await expect.element(page.getByTestId("drawer-mode")).toHaveTextContent("work");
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
    await expect.element(rail.getByRole("button", { name: "Work", exact: true })).toBeVisible();
    await expect
      .element(rail.getByRole("button", { name: "Bots", exact: true }))
      .not.toBeInTheDocument();
  });
});
