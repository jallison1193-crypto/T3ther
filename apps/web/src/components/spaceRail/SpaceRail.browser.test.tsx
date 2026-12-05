import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../test/render";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { useSidebarModeTabs } from "../sidebar/useSidebarModeTabs";
import { AppSidebarLayout } from "../AppSidebarLayout";
import { useSidebarModeStore } from "./sidebarModeStore";
import { useSpacePaletteItems } from "./useSpacePaletteItems";

const mocks = vi.hoisted(() => ({ botsEnabled: true }));
vi.mock(import("~/bots/useBots"), () => ({ useAnyBotsEnabled: () => mocks.botsEnabled }));
vi.mock(import("~/hooks/useSettings"), async (original) => ({
  ...(await original()),
  persistClientSettingsPatch: vi.fn(async () => undefined),
}));
vi.mock(import("~/state/entities"), async (original) => ({
  ...(await original()),
  useQuietThreadShell: () => null,
  useServerConfigs: () => new Map(),
}));
vi.mock(import("../settings/useSettingsProjectGroups"), () => ({
  useSettingsProjectGroups: () => [],
}));
vi.mock(import("../Sidebar"), () => ({ default: TestDrawer }));
vi.mock(import("../sidebar/ProjectsSidebar"), () => ({ ProjectsSidebar: TestDrawer }));

function TestDrawer() {
  const { effectiveModeFilter } = useSidebarModeTabs();
  return <p data-testid="drawer-mode">{effectiveModeFilter}</p>;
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
  localStorage.removeItem("chat_thread_sidebar_open");
  useSidebarModeStore.setState(useSidebarModeStore.getInitialState(), true);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    sidebarModeFilter: "all",
    sidebarLayout: layout,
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
      await screen.getByRole("button", { name: "Go to Work", exact: true }).click();
      await vi.waitFor(() => expect(screen.router!.state.location.pathname).toBe("/"));
      await expect.element(drawer).toHaveTextContent("work");
      await userEvent.keyboard("{Control>}{Alt>}1{/Alt}{/Control}");
      await expect.element(drawer).toHaveTextContent("code");
      expect(screen.container.querySelectorAll('[aria-label="Settings"]')).toHaveLength(1);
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
