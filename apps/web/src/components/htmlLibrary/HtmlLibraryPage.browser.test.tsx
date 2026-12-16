import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  ProjectId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import {
  __resetClientSettingsPersistenceForTests,
  __setClientSettingsForTests,
  getClientSettings,
  updateClientSettings,
} from "~/hooks/useSettings";
import { useRightPanelStore } from "~/rightPanelStore";
import { render } from "../../../test/render";
import { SidebarProvider } from "../ui/sidebar";
import { HtmlLibraryPage } from "./HtmlLibraryPage";
import {
  libraryArtifactKey,
  libraryDirectOpenKey,
  libraryEntryKey,
  libraryUrlWithArtifact,
  libraryUrlWithOpen,
} from "./htmlLibraryPages";

const primary = EnvironmentId.make("primary");
const remote = EnvironmentId.make("remote");
const offline = EnvironmentId.make("offline");
const mocks = vi.hoisted(() => ({
  read: vi.fn(),
  asset: vi.fn(),
  updateSettings: vi.fn(),
  copy: vi.fn(),
  editable: new Set<EnvironmentId>(),
}));

vi.mock("~/hooks/useCopyToClipboard", async (original) => ({
  ...(await original<typeof import("~/hooks/useCopyToClipboard")>()),
  writeTextToClipboard: mocks.copy,
}));

vi.mock("~/state/use-atom-query-runner", () => ({
  useAtomQueryRunner: () => mocks.read,
}));

vi.mock("~/state/use-atom-command", () => ({
  useAtomCommand: () => mocks.updateSettings,
}));

vi.mock("~/state/session", async (original) => ({
  ...(await original<typeof import("~/state/session")>()),
  useEnvironmentsWithScope: () => mocks.editable,
}));

vi.mock("~/assets/longLivedAssetUrls", () => ({
  useLongLivedAssetUrl: mocks.asset,
}));

vi.mock("~/state/environments", async (original) => ({
  ...(await original<typeof import("~/state/environments")>()),
  useConnectedEnvironmentIds: () => [primary, remote],
  useEnvironments: () => ({
    isReady: true,
    environments: [
      { environmentId: primary, label: "Local" },
      { environmentId: remote, label: "Build machine" },
      { environmentId: offline, label: "Offline machine" },
    ],
    presentationById: new Map(),
    networkStatus: "online",
  }),
}));

function setup() {
  mocks.read.mockReset();
  mocks.asset.mockReset();
  mocks.updateSettings.mockReset();
  mocks.copy.mockReset();
  mocks.editable = new Set();
  const before = getClientSettings();
  __resetClientSettingsPersistenceForTests();
  __setClientSettingsForTests({ ...before, appMode: "code", sidebarModeFilter: "all" });
  return {
    [Symbol.dispose]: () => {
      __resetClientSettingsPersistenceForTests();
      __setClientSettingsForTests(before);
    },
  };
}

it("loads on opening, keeps partial results, and resolves the preview on its source host", async () => {
  using _settings = setup();
  const cursor = { updatedAt: "2026-11-20T00:00:00.000Z", itemId: TurnItemId.make("item") };
  const chartEntry = {
    ...cursor,
    updatedAt: "2026-11-19T00:00:00.000Z",
    attachmentId: "attachment",
    title: "Quarterly chart",
    height: 300,
    mode: "work" as const,
    pinned: false,
    threadId: ThreadId.make("source"),
    threadTitle: "Analysis",
    projectId: ProjectId.make("reports"),
    projectTitle: "Reports",
  };
  mocks.read.mockImplementation(async ({ environmentId, input }) => {
    if (environmentId === primary && input.mode === "all") {
      return { _tag: "Failure", cause: new Error("Unknown RPC") };
    }
    if (environmentId === remote && input.mode === "all" && !input.pinned && !input.cursor) {
      return { _tag: "Success", value: { entries: [], nextCursor: cursor } };
    }
    if (environmentId === remote && input.mode === "all" && input.cursor) {
      return { _tag: "Success", value: { entries: [chartEntry], nextCursor: null } };
    }
    return { _tag: "Success", value: { entries: [], nextCursor: null } };
  });
  mocks.asset.mockReturnValue({
    _tag: "Success",
    url: "https://build-machine.test/attachment.html",
    expiresAt: Number.MAX_SAFE_INTEGER,
  });

  await using screen = await render(
    <SidebarProvider>
      <div>Thread</div>
    </SidebarProvider>,
  );
  expect(mocks.read).not.toHaveBeenCalled();
  await screen.rerender(
    <SidebarProvider>
      <HtmlLibraryPage />
    </SidebarProvider>,
  );
  await expect.element(screen.getByText("Keep searching to see more results.")).toBeVisible();
  await expect
    .element(screen.getByText("Library unavailable on Offline machine, Local."))
    .toBeVisible();
  expect(mocks.read.mock.calls.map(([target]) => target)).toEqual([
    { environmentId: primary, input: { mode: "all" } },
    { environmentId: remote, input: { mode: "all" } },
    { environmentId: primary, input: { mode: "all", pinned: true } },
    { environmentId: remote, input: { mode: "all", pinned: true } },
  ]);
  await userEvent.click(screen.getByRole("button", { name: "Load more" }));
  await expect.element(screen.getByText("Quarterly chart")).toBeVisible();
  expect(mocks.read.mock.calls[4]?.[0]).toEqual({
    environmentId: remote,
    input: { mode: "all", cursor },
  });
  await expect
    .element(screen.getByRole("link", { name: "Open source thread" }))
    .toHaveAttribute("href", "/remote/source");
  expect(mocks.asset).not.toHaveBeenCalled();
  await userEvent.click(screen.getByRole("button", { name: /Quarterly chart/ }));
  const dialog = page.getByRole("dialog", { name: "Expanded Quarterly chart preview" });
  await expect.element(dialog).toBeVisible();
  const iframe = dialog.getByTitle("Quarterly chart");
  await expect.element(iframe).toHaveAttribute("sandbox", "allow-scripts allow-forms");
  expect(iframe.element().getAttribute("src")?.split("#")[0]).toBe(
    "https://build-machine.test/attachment.html",
  );
  expect(mocks.asset.mock.calls[0]?.[0]).toBe(remote);
  await userEvent.click(dialog.getByRole("button", { name: "Close" }));
  await expect.element(dialog).not.toBeInTheDocument();

  await expect
    .element(screen.getByRole("combobox", { name: "Library mode filter" }))
    .not.toBeInTheDocument();

  await updateClientSettings({ appMode: "work" });
  const modeFilter = screen.getByRole("combobox", { name: "Library mode filter" });
  await expect.element(modeFilter).toBeVisible();
  await userEvent.click(modeFilter);
  await userEvent.click(page.getByRole("option", { name: "Work", exact: true }));
  await expect.element(modeFilter).toHaveTextContent("Work");
  // The Library's filter is its own: the sidebar's stays where it was.
  expect(getClientSettings()).toMatchObject({ appMode: "work", sidebarModeFilter: "all" });
  await expect.element(screen.getByText("Nothing matches this filter")).toBeVisible();
  // Opening the row asked for a newer version. This host ignores `latest`, like an older
  // server, so the lookup followed its cursor to the second page.
  const latest = { artifactId: "attachment" };
  expect(mocks.read.mock.calls.slice(5, 7).map(([target]) => target)).toEqual([
    { environmentId: remote, input: { mode: "all", latest } },
    { environmentId: remote, input: { mode: "all", latest, cursor } },
  ]);
  expect(mocks.read.mock.calls.slice(7).map(([target]) => target.input)).toEqual([
    { mode: "work" },
    { mode: "work" },
    { mode: "work", pinned: true },
    { mode: "work", pinned: true },
  ]);
});

it("pins and unpins a page into the Pinned section and hides it from the recent list", async () => {
  using _settings = setup();
  mocks.editable = new Set([remote]);
  let pinnedAt: string | undefined;
  const makeEntries = () => [
    {
      updatedAt: "2026-11-20T00:00:00.000Z",
      itemId: TurnItemId.make("item-pin"),
      attachmentId: "pin-att",
      title: "Architecture diagram",
      height: 300,
      mode: "code" as const,
      pinned: pinnedAt !== undefined,
      ...(pinnedAt === undefined ? {} : { pinnedAt }),
      threadId: ThreadId.make("thread-pin"),
      threadTitle: "Design",
      projectId: ProjectId.make("app"),
      projectTitle: "App",
    },
    {
      updatedAt: "2026-11-19T00:00:00.000Z",
      itemId: TurnItemId.make("item-other"),
      attachmentId: "other-att",
      title: "Latency table",
      height: 300,
      mode: "code" as const,
      pinned: false,
      threadId: ThreadId.make("thread-other"),
      threadTitle: "Perf",
      projectId: ProjectId.make("app"),
      projectTitle: "App",
    },
  ];
  mocks.read.mockImplementation(async ({ environmentId, input }) => {
    if (environmentId !== remote) {
      return { _tag: "Success", value: { entries: [], nextCursor: null } };
    }
    const entries = makeEntries();
    return {
      _tag: "Success",
      value: {
        entries: input.pinned ? entries.filter((entry) => entry.pinned) : entries,
        nextCursor: null,
      },
    };
  });
  mocks.updateSettings.mockImplementation(async ({ input }) => {
    const patchEntry = input.patch.htmlLibraryEntries?.["pin-att"];
    pinnedAt = patchEntry?.pinnedAt;
    return {
      _tag: "Success",
      value: {
        ...DEFAULT_SERVER_SETTINGS,
        htmlLibraryEntries: patchEntry ? { "pin-att": patchEntry } : {},
      },
    };
  });

  await using screen = await render(
    <SidebarProvider>
      <HtmlLibraryPage />
    </SidebarProvider>,
  );

  await expect.element(screen.getByText("Architecture diagram")).toBeVisible();
  await expect.element(screen.getByText("Latency table")).toBeVisible();
  await expect.element(screen.getByRole("heading", { name: "Pinned" })).not.toBeInTheDocument();

  const actionButtons = screen.getByRole("button", { name: "Page actions" });
  await userEvent.click(actionButtons.nth(0));
  await userEvent.click(page.getByRole("menuitem", { name: "Pin" }));

  await expect.element(screen.getByRole("heading", { name: "Pinned" })).toBeVisible();
  await expect.element(screen.getByRole("heading", { name: "Recent" })).toBeVisible();
  expect(mocks.updateSettings).toHaveBeenCalledTimes(1);
  expect(mocks.updateSettings.mock.calls[0]?.[0]).toMatchObject({
    environmentId: remote,
    input: {
      patch: {
        htmlLibraryEntries: {
          "pin-att": {
            threadId: ThreadId.make("thread-pin"),
            itemId: TurnItemId.make("item-pin"),
            pinnedAt: expect.any(String),
          },
        },
      },
    },
  });
  // Pinned entry appears once (in Pinned) and is hidden from Recent below it.
  expect(screen.getByRole("button", { name: /Architecture diagram/ }).elements()).toHaveLength(1);
  expect(screen.getByRole("button", { name: /Latency table/ }).elements()).toHaveLength(1);

  await userEvent.click(screen.getByRole("button", { name: "Page actions" }).nth(0));
  await userEvent.click(page.getByRole("menuitem", { name: "Unpin" }));
  await expect.element(screen.getByRole("heading", { name: "Pinned" })).not.toBeInTheDocument();
  expect(mocks.updateSettings.mock.calls[1]?.[0]).toEqual({
    environmentId: remote,
    input: { patch: { htmlLibraryEntries: { "pin-att": null } } },
  });
  expect(screen.getByRole("button", { name: /Architecture diagram/ }).elements()).toHaveLength(1);
});

it("switches to Files via URL search param and opens workspace files in the source thread", async () => {
  using _settings = setup();
  mocks.read.mockImplementation(async ({ environmentId }) => {
    if (environmentId !== remote) {
      return { _tag: "Success", value: { entries: [], nextCursor: null } };
    }
    return {
      _tag: "Success",
      value: {
        entries: [
          {
            path: "C:\\work\\budget\\reports\\q4.xlsx",
            fileName: "q4.xlsx",
            itemId: TurnItemId.make("item-in"),
            threadId: ThreadId.make("thread-budget"),
            threadTitle: "Q4 budget",
            projectId: ProjectId.make("proj-budget"),
            projectTitle: "Finance",
            workspaceRoot: "C:\\work\\budget",
            mode: "work" as const,
            updatedAt: "2026-11-22T20:00:00.000Z",
          },
          {
            path: "C:\\outside\\scratch.txt",
            fileName: "scratch.txt",
            itemId: TurnItemId.make("item-out"),
            threadId: ThreadId.make("thread-budget"),
            threadTitle: "Q4 budget",
            projectId: ProjectId.make("proj-budget"),
            projectTitle: "Finance",
            workspaceRoot: "C:\\work\\budget",
            mode: "work" as const,
            updatedAt: "2026-11-22T19:00:00.000Z",
          },
        ],
        nextCursor: null,
      },
    };
  });

  await using screen = await render(
    <SidebarProvider>
      <HtmlLibraryPage />
    </SidebarProvider>,
    { router: "/library" },
  );
  using openFileSpy = vi.spyOn(useRightPanelStore.getState(), "openFile");

  await userEvent.click(screen.getByRole("button", { name: "Files", exact: true }));
  await expect.element(screen.getByText("q4.xlsx")).toBeVisible();
  await expect.element(screen.getByText("reports")).toBeVisible();
  await expect.element(screen.getByText("scratch.txt")).toBeVisible();
  expect(screen.router?.state.location.searchStr).toBe("?view=files");

  const threadLinks = screen.getByRole("link", { name: "Open source thread" }).elements();
  expect(threadLinks).toHaveLength(2);
  expect(threadLinks[0]?.getAttribute("href")).toBe("/remote/thread-budget");

  await userEvent.click(screen.getByRole("button", { name: /q4\.xlsx/ }));
  expect(openFileSpy).toHaveBeenCalledWith(
    { environmentId: remote, threadId: ThreadId.make("thread-budget") },
    "reports/q4.xlsx",
  );
  expect(screen.router?.state.location.pathname).toBe("/remote/thread-budget");
});

it("opens a page dialog from the ?open= search param, clears it on close while keeping mode/view, and closes on Back", async () => {
  using _settings = setup();
  const chartEntry = {
    updatedAt: "2026-11-20T00:00:00.000Z",
    itemId: TurnItemId.make("item-open"),
    attachmentId: "open-att",
    title: "Revenue forecast",
    height: 300,
    mode: "work" as const,
    pinned: true,
    pinnedAt: "2026-11-21T00:00:00.000Z",
    threadId: ThreadId.make("thread-open"),
    threadTitle: "Planning",
    projectId: ProjectId.make("finance"),
    projectTitle: "Finance",
  };
  mocks.read.mockImplementation(async ({ environmentId, input }) => {
    if (environmentId !== remote) {
      return { _tag: "Success", value: { entries: [], nextCursor: null } };
    }
    return {
      _tag: "Success",
      value: {
        entries: input.mode === "work" ? [chartEntry] : [],
        nextCursor: null,
      },
    };
  });
  mocks.asset.mockReturnValue({
    _tag: "Success",
    url: "https://build-machine.test/open-att.html",
    expiresAt: Number.MAX_SAFE_INTEGER,
  });

  const openKey = libraryEntryKey({ environmentId: remote, attachmentId: "open-att" });
  const initialHref = libraryUrlWithOpen("/library", "?view=pages&mode=work", "", openKey);
  await using screen = await render(
    <SidebarProvider>
      <HtmlLibraryPage />
    </SidebarProvider>,
    { router: initialHref },
  );

  const dialog = page.getByRole("dialog", { name: "Expanded Revenue forecast preview" });
  await expect.element(dialog).toBeVisible();
  await userEvent.click(dialog.getByRole("button", { name: "Close" }));
  await expect.element(dialog).not.toBeInTheDocument();
  expect(screen.router?.state.location.pathname).toBe("/library");
  expect(screen.router?.state.location.searchStr).toBe("?view=pages&mode=work");

  // Re-mounting at the cleaned URL does not reopen the dialog.
  await screen.rerender(
    <SidebarProvider key="refreshed">
      <HtmlLibraryPage />
    </SidebarProvider>,
  );
  await expect.element(screen.getByText("Revenue forecast")).toBeVisible();
  await expect.element(dialog).not.toBeInTheDocument();

  // Pushing ?open= again opens the dialog, and navigating Back closes it.
  await screen.router!.navigate({ href: initialHref });
  await expect.element(dialog).toBeVisible();
  screen.router!.history.back();
  await expect.element(dialog).not.toBeInTheDocument();
  expect(screen.router?.state.location.searchStr).toBe("?view=pages&mode=work");

  // Ask for changes navigates straight to the source thread without racing a /library replace.
  await screen.router!.navigate({ href: initialHref });
  await expect.element(dialog).toBeVisible();
  await userEvent.click(dialog.getByRole("button", { name: "Ask for changes" }));
  await vi.waitFor(() =>
    expect(screen.router?.state.location.pathname).toBe("/remote/thread-open"),
  );
});

const linkedEntry = {
  updatedAt: "2025-01-02T00:00:00.000Z",
  itemId: TurnItemId.make("item-linked"),
  attachmentId: "linked-att",
  title: "Older report",
  height: 300,
  mode: "code" as const,
  pinned: false,
  threadId: ThreadId.make("thread-linked"),
  threadTitle: "Reports",
  projectId: ProjectId.make("reports"),
  projectTitle: "Reports",
};
const linkedKey = (environmentId: EnvironmentId = remote) =>
  libraryDirectOpenKey({ ...linkedEntry, environmentId });

it("opens a four-part link to an older unpinned page with one exact request, then clears it on close", async () => {
  using _settings = setup();
  mocks.read.mockImplementation(async ({ environmentId, input }) => ({
    _tag: "Success",
    value: {
      entries: environmentId === remote && input.exact ? [linkedEntry] : [],
      nextCursor: null,
    },
  }));
  mocks.asset.mockReturnValue({
    _tag: "Success",
    url: "https://build-machine.test/linked-att.html",
    expiresAt: Number.MAX_SAFE_INTEGER,
  });

  await using screen = await render(
    <SidebarProvider>
      <HtmlLibraryPage />
    </SidebarProvider>,
    { router: libraryUrlWithOpen("/library", "?mode=work", "", linkedKey()) },
  );

  const dialog = page.getByRole("dialog", { name: "Expanded Older report preview" });
  await expect.element(dialog).toBeVisible();
  const exactCalls = mocks.read.mock.calls.filter(([target]) => target.input.exact);
  expect(exactCalls).toEqual([
    [
      {
        environmentId: remote,
        input: {
          mode: "all",
          exact: {
            threadId: linkedEntry.threadId,
            itemId: linkedEntry.itemId,
            attachmentId: linkedEntry.attachmentId,
          },
        },
      },
      expect.anything(),
    ],
  ]);
  expect(mocks.asset.mock.calls.at(-1)?.[0]).toBe(remote);

  await userEvent.click(dialog.getByRole("button", { name: "Close" }));
  await expect.element(dialog).not.toBeInTheDocument();
  expect(screen.router?.state.location.searchStr).toBe("?mode=work");
});

it("says a linked page is unavailable when the server lacks it, the environment is offline, or the link is invalid", async () => {
  using _settings = setup();
  // An older server ignores exact and answers with a different page.
  mocks.read.mockImplementation(async () => ({
    _tag: "Success",
    value: {
      entries: [{ ...linkedEntry, itemId: TurnItemId.make("other-item") }],
      nextCursor: null,
    },
  }));

  await using screen = await render(
    <SidebarProvider>
      <HtmlLibraryPage />
    </SidebarProvider>,
    { router: libraryUrlWithOpen("/library", "", "", linkedKey()) },
  );
  const unavailable = page.getByRole("dialog", { name: "Page unavailable" });
  await expect.element(unavailable).toBeVisible();
  await expect
    .element(unavailable.getByText("It may have been removed, or you may not have access to it."))
    .toBeVisible();
  expect(mocks.asset).not.toHaveBeenCalled();
  await userEvent.click(unavailable.getByRole("button", { name: "Close" }));
  await expect.element(unavailable).not.toBeInTheDocument();
  expect(screen.router?.state.location.searchStr).toBe("");

  // A page on an environment this device is not connected to is never requested.
  mocks.read.mockClear();
  await screen.router!.navigate({
    href: libraryUrlWithOpen("/library", "", "", linkedKey(offline)),
  });
  await expect.element(unavailable).toBeVisible();
  await expect
    .element(unavailable.getByText("Its environment is offline or could not be reached."))
    .toBeVisible();
  expect(mocks.read.mock.calls.filter(([target]) => target.environmentId === offline)).toHaveLength(
    0,
  );

  // An environment this account does not have, and a malformed key, are also just unavailable.
  await screen.router!.navigate({
    href: libraryUrlWithOpen("/library", "", "", linkedKey(EnvironmentId.make("stranger"))),
  });
  await expect
    .element(unavailable.getByText("It may have been removed, or you may not have access to it."))
    .toBeVisible();
  await screen.router!.navigate({ href: libraryUrlWithOpen("/library", "", "", "[1,2,3]") });
  await expect
    .element(unavailable.getByText("It may have been removed, or you may not have access to it."))
    .toBeVisible();
});

it("does not flash the earlier page when the same link is reopened, even if the refresh fails", async () => {
  using _settings = setup();
  let fail = false;
  let release: (() => void) | null = null;
  mocks.read.mockImplementation(({ input }) => {
    if (!input.exact) {
      return Promise.resolve({ _tag: "Success", value: { entries: [], nextCursor: null } });
    }
    if (!fail) {
      return Promise.resolve({
        _tag: "Success",
        value: { entries: [linkedEntry], nextCursor: null },
      });
    }
    return new Promise((_, reject) => {
      release = () => reject(new Error("offline"));
    });
  });
  mocks.asset.mockReturnValue({
    _tag: "Success",
    url: "https://build-machine.test/linked-att.html",
    expiresAt: Number.MAX_SAFE_INTEGER,
  });

  await using screen = await render(
    <SidebarProvider>
      <HtmlLibraryPage />
    </SidebarProvider>,
    { router: libraryUrlWithOpen("/library", "", "", linkedKey()) },
  );
  const opened = page.getByRole("dialog", { name: "Expanded Older report preview" });
  await expect.element(opened).toBeVisible();

  await screen.router!.navigate({ href: "/library" });
  await expect.element(opened).not.toBeInTheDocument();
  fail = true;
  screen.router!.history.back();
  await expect.element(page.getByRole("dialog", { name: "Loading preview…" })).toBeVisible();
  await expect.element(opened).not.toBeInTheDocument();
  expect(mocks.read.mock.calls.filter(([target]) => target.input.exact)).toHaveLength(2);

  release!();
  await expect.element(page.getByRole("dialog", { name: "Page unavailable" })).toBeVisible();
  await expect.element(opened).not.toBeInTheDocument();
});

it("ignores a linked page that resolves after the link was closed or changed", async () => {
  using _settings = setup();
  const otherEntry = {
    ...linkedEntry,
    itemId: TurnItemId.make("item-other"),
    attachmentId: "other-att",
    title: "Other report",
  };
  const pending = new Map<string, (value: unknown) => void>();
  mocks.read.mockImplementation(({ input }) => {
    const exact = input.exact;
    if (!exact) {
      return Promise.resolve({ _tag: "Success", value: { entries: [], nextCursor: null } });
    }
    return new Promise((resolve) => pending.set(exact.attachmentId, resolve));
  });
  mocks.asset.mockReturnValue({
    _tag: "Success",
    url: "https://build-machine.test/page.html",
    expiresAt: Number.MAX_SAFE_INTEGER,
  });
  const answer = (entry: typeof linkedEntry) =>
    pending.get(entry.attachmentId)?.({
      _tag: "Success",
      value: { entries: [entry], nextCursor: null },
    });

  await using screen = await render(
    <SidebarProvider>
      <HtmlLibraryPage />
    </SidebarProvider>,
    { router: libraryUrlWithOpen("/library", "", "", linkedKey()) },
  );
  await expect.element(page.getByRole("dialog", { name: "Loading preview…" })).toBeVisible();

  // Closed while loading: the late answer opens nothing.
  await screen.router!.navigate({ href: "/library" });
  answer(linkedEntry);
  await expect
    .element(page.getByRole("dialog", { name: "Loading preview…" }))
    .not.toBeInTheDocument();
  await expect
    .element(page.getByRole("dialog", { name: "Expanded Older report preview" }))
    .not.toBeInTheDocument();

  // Changed while loading: only the latest link's answer opens.
  await screen.router!.navigate({ href: libraryUrlWithOpen("/library", "", "", linkedKey()) });
  await screen.router!.navigate({
    href: libraryUrlWithOpen(
      "/library",
      "",
      "",
      libraryDirectOpenKey({ ...otherEntry, environmentId: remote }),
    ),
  });
  answer(linkedEntry);
  answer(otherEntry);
  await expect
    .element(page.getByRole("dialog", { name: "Expanded Other report preview" }))
    .toBeVisible();
  await expect
    .element(page.getByRole("dialog", { name: "Expanded Older report preview" }))
    .not.toBeInTheDocument();
});

it("copies a private link to the page without filters or signed URLs", async () => {
  using _settings = setup();
  mocks.copy.mockResolvedValue(true);
  mocks.read.mockImplementation(async ({ environmentId }) => ({
    _tag: "Success",
    value: { entries: environmentId === remote ? [linkedEntry] : [], nextCursor: null },
  }));

  await using screen = await render(
    <SidebarProvider>
      <HtmlLibraryPage />
    </SidebarProvider>,
    { router: "/library?mode=code&view=pages" },
  );
  await expect.element(screen.getByText("Older report")).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Page actions" }));
  await userEvent.click(page.getByRole("menuitem", { name: "Copy link" }));

  await vi.waitFor(() => expect(mocks.copy).toHaveBeenCalledTimes(1));
  const copied = new URL(mocks.copy.mock.calls[0]?.[0]);
  expect(copied.origin).toBe(window.location.origin);
  expect(copied.pathname).toBe("/library");
  expect([...copied.searchParams]).toEqual([["open", linkedKey()]]);
  expect(copied.hash).toBe("");
  expect(copied.href).not.toMatch(/token|signature|credential|\.html/i);
});

const newerEntry = {
  ...linkedEntry,
  updatedAt: "2025-01-03T00:00:00.000Z",
  itemId: TurnItemId.make("item-newer"),
  attachmentId: "newer-att",
  artifactId: "linked-att",
  title: "Newer report",
};
const linkedArtifactKey = (environmentId: EnvironmentId = remote) =>
  libraryArtifactKey({ ...linkedEntry, environmentId });

it("opens an artifact link on the newest version with one latest request, then clears it on close", async () => {
  using _settings = setup();
  mocks.read.mockImplementation(async ({ environmentId, input }) => ({
    _tag: "Success",
    value: {
      entries: environmentId === remote && input.latest ? [newerEntry] : [],
      nextCursor: null,
    },
  }));
  mocks.asset.mockReturnValue({
    _tag: "Success",
    url: "https://build-machine.test/newer-att.html",
    expiresAt: Number.MAX_SAFE_INTEGER,
  });

  await using screen = await render(
    <SidebarProvider>
      <HtmlLibraryPage />
    </SidebarProvider>,
    { router: libraryUrlWithArtifact("/library", "?mode=work", "", linkedArtifactKey()) },
  );

  const dialog = page.getByRole("dialog", { name: "Expanded Newer report preview" });
  await expect.element(dialog).toBeVisible();
  const latestCalls = mocks.read.mock.calls.filter(([target]) => target.input.latest);
  expect(latestCalls).toEqual([
    [
      {
        environmentId: remote,
        input: { mode: "all", latest: { artifactId: "linked-att" } },
      },
      expect.anything(),
    ],
  ]);
  expect(mocks.asset.mock.calls.at(-1)?.[0]).toBe(remote);
  // The newest version is already open, so there is nothing newer to point at.
  expect(page.getByText("A newer version exists.").elements()).toHaveLength(0);

  await userEvent.click(dialog.getByRole("button", { name: "Close" }));
  await expect.element(dialog).not.toBeInTheDocument();
  expect(screen.router?.state.location.searchStr).toBe("?mode=work");

  // Pushing the link again reopens it and Back closes it; a link carrying both parameters names no page.
  const artifactHref = libraryUrlWithArtifact("/library", "?mode=work", "", linkedArtifactKey());
  await screen.router!.navigate({ href: artifactHref });
  await expect.element(dialog).toBeVisible();
  screen.router!.history.back();
  await expect.element(dialog).not.toBeInTheDocument();
  const both = `/library?open=${encodeURIComponent(linkedKey())}&artifact=${encodeURIComponent(linkedArtifactKey())}`;
  await screen.router!.navigate({ href: both });
  await expect.element(page.getByRole("dialog", { name: "Page unavailable" })).toBeVisible();
});

it("tells a version link that a newer version exists and links to it", async () => {
  using _settings = setup();
  mocks.read.mockImplementation(async ({ environmentId, input }) => ({
    _tag: "Success",
    value: {
      entries:
        environmentId !== remote
          ? []
          : input.latest
            ? [newerEntry]
            : input.exact
              ? [linkedEntry]
              : [],
      nextCursor: null,
    },
  }));
  mocks.asset.mockReturnValue({
    _tag: "Success",
    url: "https://build-machine.test/page.html",
    expiresAt: Number.MAX_SAFE_INTEGER,
  });

  await using screen = await render(
    <SidebarProvider>
      <HtmlLibraryPage />
    </SidebarProvider>,
    { router: libraryUrlWithOpen("/library", "", "", linkedKey()) },
  );
  const older = page.getByRole("dialog", { name: "Expanded Older report preview" });
  await expect.element(older).toBeVisible();
  await expect.element(older.getByText("A newer version exists.")).toBeVisible();

  await userEvent.click(older.getByRole("button", { name: "Open latest" }));
  await expect
    .element(page.getByRole("dialog", { name: "Expanded Newer report preview" }))
    .toBeVisible();
  expect(new URLSearchParams(screen.router?.state.location.searchStr).get("artifact")).toBe(
    linkedArtifactKey(),
  );
  expect(new URLSearchParams(screen.router?.state.location.searchStr).has("open")).toBe(false);
  // Back returns to the version that was linked.
  screen.router!.history.back();
  await expect.element(older).toBeVisible();
});

it("shows no newer-version note on the newest version, or when an older server ignores latest", async () => {
  using _settings = setup();
  // An older server ignores `latest` and answers with an unrelated first page.
  mocks.read.mockImplementation(async ({ environmentId, input }) => ({
    _tag: "Success",
    value: {
      entries:
        environmentId !== remote
          ? []
          : input.latest
            ? [{ ...newerEntry, artifactId: "something-else", attachmentId: "unrelated" }]
            : input.exact
              ? [linkedEntry]
              : [],
      nextCursor: null,
    },
  }));
  mocks.asset.mockReturnValue({
    _tag: "Success",
    url: "https://build-machine.test/page.html",
    expiresAt: Number.MAX_SAFE_INTEGER,
  });

  await using screen = await render(
    <SidebarProvider>
      <HtmlLibraryPage />
    </SidebarProvider>,
    { router: libraryUrlWithOpen("/library", "", "", linkedKey()) },
  );
  const older = page.getByRole("dialog", { name: "Expanded Older report preview" });
  await expect.element(older).toBeVisible();
  await vi.waitFor(() =>
    expect(mocks.read.mock.calls.filter(([target]) => target.input.latest)).toHaveLength(1),
  );
  expect(page.getByText("A newer version exists.").elements()).toHaveLength(0);

  // The same mismatch behind an artifact link is a missing page, not someone else's page.
  await screen.router!.navigate({
    href: libraryUrlWithArtifact("/library", "", "", linkedArtifactKey()),
  });
  const unavailable = page.getByRole("dialog", { name: "Page unavailable" });
  await expect.element(unavailable).toBeVisible();
  await expect
    .element(unavailable.getByText("It may have been removed, or you may not have access to it."))
    .toBeVisible();
  expect(mocks.asset.mock.calls.every(([environmentId]) => environmentId === remote)).toBe(true);
});

it("copies a link to the latest version beside the version link", async () => {
  using _settings = setup();
  mocks.copy.mockResolvedValue(true);
  mocks.read.mockImplementation(async ({ environmentId }) => ({
    _tag: "Success",
    value: { entries: environmentId === remote ? [newerEntry] : [], nextCursor: null },
  }));

  await using screen = await render(
    <SidebarProvider>
      <HtmlLibraryPage />
    </SidebarProvider>,
    { router: "/library?mode=code&view=pages" },
  );
  await expect.element(screen.getByText("Newer report")).toBeVisible();
  await userEvent.click(screen.getByRole("button", { name: "Page actions" }));
  await userEvent.click(page.getByRole("menuitem", { name: "Copy link to latest" }));

  await vi.waitFor(() => expect(mocks.copy).toHaveBeenCalledTimes(1));
  const copied = new URL(mocks.copy.mock.calls[0]?.[0]);
  expect(copied.pathname).toBe("/library");
  expect([...copied.searchParams]).toEqual([["artifact", linkedArtifactKey()]]);
  expect(copied.hash).toBe("");
});

it("trusts the server over a loaded newer row that Open latest could not reach", async () => {
  using _settings = setup();
  mocks.read.mockImplementation(async ({ environmentId, input }) => {
    // The newer row is listed, but the page belongs to another project, so latest finds nothing.
    const entries = input.latest ? [] : input.pinned ? [] : [newerEntry, linkedEntry];
    return {
      _tag: "Success",
      value: { entries: environmentId === remote ? entries : [], nextCursor: null },
    };
  });
  mocks.asset.mockReturnValue({
    _tag: "Success",
    url: "https://build-machine.test/page.html",
    expiresAt: Number.MAX_SAFE_INTEGER,
  });
  const latestCalls = () => mocks.read.mock.calls.filter(([target]) => target.input.latest);
  await using screen = await render(
    <SidebarProvider>
      <HtmlLibraryPage />
    </SidebarProvider>,
    { router: "/library" },
  );
  await userEvent.click(screen.getByRole("button", { name: /Older report/ }));
  const older = page.getByRole("dialog", { name: "Expanded Older report preview" });
  await expect.element(older).toBeVisible();
  await vi.waitFor(() => expect(latestCalls()).toHaveLength(1));
  expect(page.getByText("A newer version exists.").elements()).toHaveLength(0);
});

it("shows the newer-version note on an older version opened from its row", async () => {
  using _settings = setup();
  let listed: (typeof linkedEntry)[] = [newerEntry, linkedEntry];
  let latestSignal: AbortSignal | undefined;
  mocks.read.mockImplementation(async ({ environmentId, input }, options) => {
    if (input.latest) latestSignal = options.signal;
    // The newest version is not answered until asked for when the list does not hold it.
    const entries = input.latest ? [newerEntry] : input.pinned ? [] : listed;
    return {
      _tag: "Success",
      value: { entries: environmentId === remote ? entries : [], nextCursor: null },
    };
  });
  mocks.asset.mockReturnValue({
    _tag: "Success",
    url: "https://build-machine.test/page.html",
    expiresAt: Number.MAX_SAFE_INTEGER,
  });
  const latestCalls = () => mocks.read.mock.calls.filter(([target]) => target.input.latest);
  const older = page.getByRole("dialog", { name: "Expanded Older report preview" });

  {
    await using screen = await render(
      <SidebarProvider>
        <HtmlLibraryPage />
      </SidebarProvider>,
      { router: "/library" },
    );
    await userEvent.click(screen.getByRole("button", { name: /Older report/ }));
    await expect.element(older.getByText("A newer version exists.")).toBeVisible();
    expect(latestCalls()).toHaveLength(1);
    await userEvent.click(older.getByRole("button", { name: "Close" }));
    await userEvent.click(screen.getByRole("button", { name: /Newer report/ }));
    const newest = page.getByRole("dialog", { name: "Expanded Newer report preview" });
    await expect.element(newest).toBeVisible();
    await vi.waitFor(() => expect(latestCalls()).toHaveLength(2));
    expect(page.getByText("A newer version exists.").elements()).toHaveLength(0);
  }

  mocks.read.mockClear();
  listed = [linkedEntry];
  await using screen = await render(
    <SidebarProvider>
      <HtmlLibraryPage />
    </SidebarProvider>,
    { router: "/library" },
  );
  await userEvent.click(screen.getByRole("button", { name: /Older report/ }));
  await expect.element(older.getByText("A newer version exists.")).toBeVisible();
  expect(latestCalls()).toHaveLength(1);
  await userEvent.click(older.getByRole("button", { name: "Close" }));
  await expect.element(older).not.toBeInTheDocument();
  expect(latestSignal?.aborted).toBe(true);

  await userEvent.click(screen.getByRole("button", { name: /Older report/ }));
  await userEvent.click(older.getByRole("button", { name: "Open latest" }));
  await expect
    .element(page.getByRole("dialog", { name: "Expanded Newer report preview" }))
    .toBeVisible();
  expect(new URLSearchParams(screen.router?.state.location.searchStr).get("artifact")).toBe(
    linkedArtifactKey(),
  );
});
