import { PrimaryConnectionTarget } from "@t3tools/client-runtime/connection";
import {
  DEFAULT_CLIENT_SETTINGS,
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  ProjectId,
  ServerConfig,
  ThreadId,
  TurnItemId,
  type HtmlLibraryEntryOverride,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { render } from "../../../test/render";
import { AppSidebarLayout } from "../AppSidebarLayout";
import { HtmlLibraryPage, listHtmlLibrary } from "../htmlLibrary/HtmlLibraryPage";
import { libraryDirectOpenKey, libraryOpenKeyFromSearch } from "../htmlLibrary/htmlLibraryPages";
import { useSidebarModeStore } from "./sidebarModeStore";

const primary = EnvironmentId.make("primary");
const remote = EnvironmentId.make("remote");

const mocks = vi.hoisted(() => {
  const htmlLibraryEntries: Record<string, HtmlLibraryEntryOverride> = {};
  return {
    read: vi.fn<
      (
        target: { readonly environmentId: EnvironmentId; readonly input: Record<string, unknown> },
        call?: { readonly signal?: AbortSignal },
        family?: unknown,
      ) => Promise<unknown>
    >(),
    asset: vi.fn<
      () => {
        readonly _tag: "Success";
        readonly url: string;
        readonly expiresAt: number;
      }
    >(),
    htmlLibraryEntries,
  };
});

vi.mock("~/bots/useBots", () => ({ useAnyBotsEnabled: () => false }));
vi.mock("~/state/use-atom-query-runner", () => ({
  useAtomQueryRunner:
    (family: unknown) =>
    (
      target: { readonly environmentId: EnvironmentId; readonly input: Record<string, unknown> },
      call?: { readonly signal?: AbortSignal },
    ) =>
      mocks.read(target, call, family),
}));
vi.mock("~/state/use-atom-command", () => ({
  useAtomCommand: () => vi.fn(),
}));
vi.mock("~/state/session", async (original) => ({
  ...(await original<typeof import("~/state/session")>()),
  useEnvironmentsWithScope: () => new Set<EnvironmentId>(),
}));
vi.mock("~/assets/longLivedAssetUrls", () => ({
  useLongLivedAssetUrl: mocks.asset,
}));
vi.mock("~/state/entities", async (original) => ({
  ...(await original<typeof import("~/state/entities")>()),
  useQuietThreadShell: () => null,
  useQuietThreadShells: () => [],
  useProjects: () => [],
  useServerConfigs: () => new Map(),
}));
vi.mock("../settings/useSettingsProjectGroups", () => ({
  useSettingsProjectGroups: () => [],
}));
const decodeServerConfig = Schema.decodeSync(ServerConfig);

function makeEnvironmentPresentation(
  environmentId: EnvironmentId,
  label: string,
  htmlLibraryEntries: Record<string, HtmlLibraryEntryOverride>,
) {
  const decoded = decodeServerConfig({
    environment: {
      environmentId,
      label,
      platform: { os: "linux", arch: "x64" },
      serverVersion: "1.0.0",
      orchestrationProtocolVersion: 2,
      capabilities: {},
    },
    auth: {
      policy: "loopback-browser",
      bootstrapMethods: ["one-time-token"],
      sessionMethods: ["browser-session-cookie"],
      sessionCookieName: "t3_session",
    },
    cwd: "/workspace",
    keybindingsConfigPath: "/workspace/keybindings.json",
    keybindings: [],
    issues: [],
    providers: [],
    availableEditors: [],
    observability: {
      logsDirectoryPath: "/workspace/logs",
      localTracingEnabled: false,
      otlpTracesEnabled: false,
      otlpMetricsEnabled: false,
    },
    settings: {},
  });
  return {
    environmentId,
    label,
    displayUrl: "http://localhost:3773",
    relayManaged: false,
    entry: {
      target: new PrimaryConnectionTarget({
        environmentId,
        label,
        httpBaseUrl: "http://localhost:3773",
        wsBaseUrl: "ws://localhost:3773/ws",
      }),
      profile: Option.none(),
      enabled: true,
    },
    connection: { phase: "connected" as const, error: null, traceId: null },
    refusedRouteIds: [],
    serverConfig: {
      ...decoded,
      settings: {
        ...DEFAULT_SERVER_SETTINGS,
        htmlLibraryEntries,
      },
    },
  };
}

vi.mock("~/state/environments", async (original) => ({
  ...(await original<typeof import("~/state/environments")>()),
  useConnectedEnvironmentIds: () => [primary, remote],
  useEnvironments: () => ({
    isReady: true,
    environments: [
      makeEnvironmentPresentation(primary, "Local", mocks.htmlLibraryEntries),
      makeEnvironmentPresentation(remote, "Remote", {}),
    ],
    presentationById: new Map(),
    networkStatus: "online" as const,
  }),
}));

function makeEntry(
  index: number,
  overrides: {
    readonly pinned?: boolean;
    readonly pinnedAt?: string;
    readonly mode?: "code" | "work";
    readonly title?: string;
    readonly projectTitle?: string;
    readonly threadTitle?: string;
  } = {},
) {
  return {
    updatedAt: `2026-12-${String(Math.max(1, 25 - index)).padStart(2, "0")}T00:00:00.000Z`,
    itemId: TurnItemId.make(`item-${index}`),
    attachmentId: `att-${index}`,
    title: overrides.title ?? `Page ${index}`,
    height: 300,
    mode: overrides.mode ?? "code",
    pinned: overrides.pinned ?? false,
    ...(overrides.pinnedAt === undefined ? {} : { pinnedAt: overrides.pinnedAt }),
    threadId: ThreadId.make(`thread-${index}`),
    threadTitle: overrides.threadTitle ?? `Thread ${index}`,
    projectId: ProjectId.make(`project-${index}`),
    projectTitle: overrides.projectTitle ?? `Project ${index}`,
  };
}

function setup(sidebarOpen = true) {
  mocks.read.mockReset();
  mocks.asset.mockReset();
  mocks.htmlLibraryEntries = {};
  if (sidebarOpen) {
    localStorage.removeItem("chat_thread_sidebar_open");
  } else {
    localStorage.setItem("chat_thread_sidebar_open", "false");
  }
  useSidebarModeStore.setState(useSidebarModeStore.getInitialState(), true);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    sidebarModeFilter: "code",
    sidebarLayout: "threads",
    panelAnimationDurationMs: 0,
  });
}

describe("LibraryDrawer", () => {
  it("lists pinned and up to 10 recent entries and opens the selected page in HtmlLibraryPage", async () => {
    setup();
    const pinnedOne = makeEntry(1, {
      pinned: true,
      pinnedAt: "2026-12-05T03:00:00.000Z",
      title: "Architecture map",
      projectTitle: "Core",
      threadTitle: "System design",
    });
    const pinnedTwo = makeEntry(2, {
      pinned: true,
      pinnedAt: "2026-12-05T02:00:00.000Z",
      title: "Release checklist",
      projectTitle: "Ops",
      threadTitle: "Ship",
    });
    const recentEntries = Array.from({ length: 12 }, (_, index) =>
      makeEntry(index + 3, {
        title: `Recent page ${index + 1}`,
        projectTitle: `Proj ${index + 1}`,
        threadTitle: `Task ${index + 1}`,
      }),
    );
    const allEntries = [pinnedOne, pinnedTwo, ...recentEntries];
    mocks.read.mockImplementation(async ({ environmentId, input }) => {
      if (environmentId !== primary) {
        return { _tag: "Success", value: { entries: [], nextCursor: null } };
      }
      return {
        _tag: "Success",
        value: {
          entries: input.pinned ? allEntries.filter((entry) => entry.pinned) : allEntries,
          nextCursor: null,
        },
      };
    });
    mocks.asset.mockReturnValue({
      _tag: "Success",
      url: "https://local.test/page.html",
      expiresAt: Number.MAX_SAFE_INTEGER,
    });

    await page.viewport(1280, 800);
    await using screen = await render(
      <AppSidebarLayout>
        <HtmlLibraryPage />
      </AppSidebarLayout>,
      { router: "/library" },
    );

    const sidebar = screen.getByRole("navigation", { name: "Threads" });
    await expect
      .element(sidebar.getByRole("heading", { name: "Library", exact: true }))
      .toBeVisible();
    await expect
      .element(sidebar.getByRole("link", { name: "Open Library", exact: true }))
      .toHaveAttribute("href", "/library");
    await expect
      .element(sidebar.getByRole("heading", { name: "Pinned", exact: true }))
      .toBeVisible();
    await expect
      .element(sidebar.getByRole("heading", { name: "Recent", exact: true }))
      .toBeVisible();

    await expect.element(sidebar.getByRole("button", { name: /Architecture map/ })).toBeVisible();
    await expect.element(sidebar.getByText("Core · System design")).toBeVisible();
    await expect.element(sidebar.getByRole("button", { name: /Release checklist/ })).toBeVisible();
    await expect.element(sidebar.getByRole("button", { name: /Recent page 10/ })).toBeVisible();
    await expect
      .element(sidebar.getByRole("button", { name: /Recent page 11/ }))
      .not.toBeInTheDocument();
    // Pinned entries appear once in the drawer (under Pinned, not duplicated in Recent).
    expect(sidebar.getByRole("button", { name: /Architecture map/ }).elements()).toHaveLength(1);

    // Clicking a drawer row opens the preview dialog in HtmlLibraryPage via ?open=.
    await userEvent.click(sidebar.getByRole("button", { name: /Architecture map/ }));
    const expectedKey = libraryDirectOpenKey({ ...pinnedOne, environmentId: primary });
    await vi.waitFor(() =>
      expect(libraryOpenKeyFromSearch(screen.router!.state.location.searchStr)).toBe(expectedKey),
    );
    const dialog = page.getByRole("dialog", { name: "Expanded Architecture map preview" });
    await expect.element(dialog).toBeVisible();

    await userEvent.click(dialog.getByRole("button", { name: "Close" }));
    await expect.element(dialog).not.toBeInTheDocument();
    await vi.waitFor(() => expect(screen.router!.state.location.searchStr).toBe(""));

    // Clicking a recent row and pressing Back closes the dialog.
    await userEvent.click(
      sidebar.getByRole("button", { name: "Recent page 1 Proj 1 · Task 1", exact: true }),
    );
    const recentDialog = page.getByRole("dialog", { name: "Expanded Recent page 1 preview" });
    await expect.element(recentDialog).toBeVisible();
    screen.router!.history.back();
    await expect.element(recentDialog).not.toBeInTheDocument();
  });

  it("loads only when the drawer opens, refreshes on htmlLibraryEntries changes, and aborts on unmount", async () => {
    setup(false);
    let currentTitle = "Initial title";
    const signals: AbortSignal[] = [];
    let holdRequests = false;
    mocks.read.mockImplementation(
      async ({ environmentId, input }, call?: { readonly signal?: AbortSignal }) => {
        if (call?.signal) signals.push(call.signal);
        if (holdRequests) {
          return await new Promise(() => undefined);
        }
        if (environmentId !== primary) {
          return { _tag: "Success", value: { entries: [], nextCursor: null } };
        }
        return {
          _tag: "Success",
          value: {
            entries: input.pinned ? [] : [makeEntry(1, { title: currentTitle })],
            nextCursor: null,
          },
        };
      },
    );

    await page.viewport(1280, 800);
    await using screen = await render(
      <AppSidebarLayout>
        <main />
      </AppSidebarLayout>,
      { router: "/library" },
    );

    expect(mocks.read).not.toHaveBeenCalled();

    // Open the collapsed Library drawer by clicking the active Library rail button.
    const rail = screen.getByRole("navigation", { name: "Spaces" });
    await userEvent.click(rail.getByRole("button", { name: "Library", exact: true }));
    const sidebar = screen.getByRole("navigation", { name: "Threads" });
    await expect.element(sidebar.getByRole("button", { name: /Initial title/ })).toBeVisible();
    const callsAfterOpen = mocks.read.mock.calls.length;
    expect(callsAfterOpen).toBeGreaterThan(0);

    // Updating htmlLibraryEntries refreshes the drawer.
    currentTitle = "Renamed title";
    mocks.htmlLibraryEntries = {
      "att-1": {
        threadId: ThreadId.make("thread-1"),
        itemId: TurnItemId.make("item-1"),
        title: "Renamed title",
      },
    };
    await screen.rerender(
      <AppSidebarLayout>
        <main />
      </AppSidebarLayout>,
    );
    await expect.element(sidebar.getByRole("button", { name: /Renamed title/ })).toBeVisible();
    expect(mocks.read.mock.calls.length).toBeGreaterThan(callsAfterOpen);

    // In-flight requests are aborted on unmount.
    holdRequests = true;
    signals.length = 0;
    mocks.htmlLibraryEntries = {
      "att-1": {
        threadId: ThreadId.make("thread-1"),
        itemId: TurnItemId.make("item-1"),
        title: "Pending rename",
      },
    };
    await screen.rerender(
      <AppSidebarLayout>
        <main />
      </AppSidebarLayout>,
    );
    await vi.waitFor(() => expect(signals.length).toBeGreaterThan(0));
    expect(signals.every((signal) => !signal.aborted)).toBe(true);
    await screen.unmount();
    expect(signals.every((signal) => signal.aborted)).toBe(true);
  });

  it("shows the empty state when there are no items and respects the Library mode filter", async () => {
    setup();
    const workEntry = makeEntry(1, { mode: "work", title: "Quarterly deck" });
    mocks.read.mockImplementation(async ({ environmentId, input }, _call, family) => {
      if (family !== listHtmlLibrary || environmentId !== primary) {
        return { _tag: "Success", value: { entries: [], nextCursor: null } };
      }
      const matching = input.mode === "work" ? [workEntry] : [];
      return {
        _tag: "Success",
        value: {
          entries: input.pinned ? [] : matching,
          nextCursor: null,
        },
      };
    });
    mocks.asset.mockReturnValue({
      _tag: "Success",
      url: "https://local.test/deck.html",
      expiresAt: Number.MAX_SAFE_INTEGER,
    });

    await page.viewport(1280, 800);
    await using screen = await render(
      <AppSidebarLayout>
        <HtmlLibraryPage />
      </AppSidebarLayout>,
      { router: "/library" },
    );

    const sidebar = screen.getByRole("navigation", { name: "Threads" });
    await expect.element(sidebar.getByText("Nothing in the Library yet.")).toBeVisible();

    // Switching to /library?view=files&mode=work loads Work entries and clicking one opens its page preview.
    await screen.router!.navigate({ href: "/library?view=files&mode=work" });
    await expect.element(sidebar.getByRole("button", { name: /Quarterly deck/ })).toBeVisible();
    await userEvent.click(sidebar.getByRole("button", { name: /Quarterly deck/ }));
    const dialog = page.getByRole("dialog", { name: "Expanded Quarterly deck preview" });
    await expect.element(dialog).toBeVisible();
    const params = new URLSearchParams(screen.router!.state.location.searchStr);
    expect(params.get("mode")).toBe("work");
    expect(params.get("view")).toBeNull();
  });

  it("renders inside the narrow sidebar sheet and closes the sheet when tapping a row", async () => {
    setup();
    const mobileEntry = makeEntry(1, {
      title: "Mobile chart",
      projectTitle: "Sales",
      threadTitle: "Q1",
    });
    mocks.read.mockImplementation(async ({ environmentId, input }) => {
      if (environmentId !== primary || input.pinned) {
        return { _tag: "Success", value: { entries: [], nextCursor: null } };
      }
      return {
        _tag: "Success",
        value: {
          entries: [mobileEntry],
          nextCursor: null,
        },
      };
    });

    await page.viewport(390, 844);
    await using screen = await render(
      <AppSidebarLayout>
        <main />
      </AppSidebarLayout>,
      { router: "/library" },
    );

    expect(mocks.read).not.toHaveBeenCalled();
    await userEvent.click(screen.getByRole("button", { name: "Toggle main sidebar" }));
    const row = page.getByRole("button", { name: /Mobile chart/ });
    await expect.element(row).toBeVisible();
    expect(row.element().closest('[data-mobile="true"]')).not.toBeNull();

    await userEvent.click(row);
    const expectedKey = libraryDirectOpenKey({ ...mobileEntry, environmentId: primary });
    await vi.waitFor(() =>
      expect(libraryOpenKeyFromSearch(screen.router!.state.location.searchStr)).toBe(expectedKey),
    );
    await vi.waitFor(() =>
      expect(
        screen.container
          .querySelector('[data-slot="sidebar-wrapper"]')
          ?.getAttribute("data-sidebar-state"),
      ).toBe("collapsed"),
    );
  });
});
