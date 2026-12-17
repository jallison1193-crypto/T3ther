import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { ProjectThreadBoardColumn } from "@t3tools/client-runtime/project-thread-board";
import type {
  EnvironmentProject,
  EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/shell";
import { EMPTY_ENVIRONMENT_THREAD_STATE } from "@t3tools/client-runtime/state/threads";
import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../../test/render";
import { RightPanelSheet } from "../RightPanelSheet";
import type { useSettingsProjectGroups } from "../settings/useSettingsProjectGroups";
import { CoordinatorHeaderTabs, CoordinatorTabsRow } from "./CoordinatorHeaderTabs";
import { ProjectThreadsView } from "./ProjectThreadsView";
import { ProjectViewHeader } from "./ProjectViewHeader";
import ThreadBesidePane from "./ThreadBesidePane";

const envId = EnvironmentId.make("env:local");
const projectId = ProjectId.make("project:mobile-audit");
const coordinatorId = ThreadId.make("thread:coordinator");
const waitingThreadId = ThreadId.make("thread:waiting");
const workingThreadId = ThreadId.make("thread:working");

type ProjectGroup = ReturnType<typeof useSettingsProjectGroups>[number];

const projectGroup: ProjectGroup = {
  projectKey: "mobile-board-audit",
  displayName: "Mobile Board Audit",
  environmentId: envId,
  title: "Mobile Board Audit",
  memberProjects: [],
  memberProjectRefs: [],
  workspaceRoot: "/repo/mobile-board-audit",
  faviconPath: null,
  projectIcon: { kind: "monogram", text: "MB", color: "emerald" },
  isScratch: false,
} as unknown as ProjectGroup;

const environmentProject: EnvironmentProject = {
  environmentId: envId,
  id: projectId,
  title: "Mobile Board Audit",
  workspaceRoot: "/repo/mobile-board-audit",
  isScratch: false,
  icon: null,
} as unknown as EnvironmentProject;

function makeThreadShell(id: ThreadId, title: string): EnvironmentThreadShell {
  return {
    environmentId: envId,
    id,
    projectId,
    title,
    updatedAt: "2026-12-16T18:00:00.000Z",
    createdAt: "2026-12-16T17:00:00.000Z",
    archivedAt: null,
    hasPendingApproval: false,
    hasPendingUserInput: id === waitingThreadId,
    latestRun: {
      runId: RunId.make("run:1"),
      status: id === workingThreadId ? "running" : "completed",
      requestedAt: null,
      startedAt: null,
      completedAt: id === workingThreadId ? null : "2026-12-16T18:00:00.000Z",
      assistantMessageId: null,
    },
    runtime: {
      status: id === workingThreadId ? "running" : "idle",
      activeRunId: id === workingThreadId ? RunId.make("run:1") : null,
      providerInstanceId: ProviderInstanceId.make("codex"),
      providerName: null,
      lastError: null,
      updatedAt: "2026-12-16T18:00:00.000Z",
    },
    lineage: { sideChat: false },
  } as unknown as EnvironmentThreadShell;
}

const mocks = vi.hoisted(() => ({
  board: vi.fn<
    () => {
      readonly group: ProjectGroup | null;
      readonly columns: Record<ProjectThreadBoardColumn, ReadonlyArray<EnvironmentThreadShell>>;
      readonly openCount: number;
      readonly digest: {
        readonly needsYou: ReadonlyArray<EnvironmentThreadShell>;
        readonly failed: ReadonlyArray<EnvironmentThreadShell>;
        readonly finished: ReadonlyArray<EnvironmentThreadShell>;
      };
    }
  >(),
  shell: vi.fn<() => { readonly title: string } | null>(),
  coordinatorThreadId: vi.fn<() => ThreadId | null>(),
}));

vi.mock("@effect/atom-react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@effect/atom-react")>()),
  useAtomValue: () => DEFAULT_SERVER_SETTINGS,
}));

vi.mock("@t3tools/client-runtime/coordinator-thread", () => ({
  coordinatorThreadIdOf: () => mocks.coordinatorThreadId(),
}));

vi.mock("./useProjectThreadBoard", () => ({
  useProjectThreadBoard: () => mocks.board(),
}));

vi.mock("~/hooks/useSettings", () => ({
  useEnvironmentSettings: () => DEFAULT_SERVER_SETTINGS,
}));

vi.mock("~/state/environments", () => ({
  useEnvironments: () => ({ isReady: true, environments: [], presentationById: new Map() }),
  readEnvironment: () => null,
}));

vi.mock("~/hooks/useThreadActions", () => ({
  useAcknowledgeThreadWoke: () => vi.fn(),
}));

vi.mock("~/state/entities", () => ({
  useQuietThreadShell: () => mocks.shell(),
}));

vi.mock("~/state/threads", () => ({
  useEnvironmentThread: () => ({ ...EMPTY_ENVIRONMENT_THREAD_STATE, data: Option.none() }),
}));

vi.mock("../ChatView", () => ({
  default: () => <div data-testid="stub-chat-view">Chat content</div>,
}));

vi.mock("./TetherBar", () => ({
  TetherBar: () => <div data-testid="stub-tether-bar">Tether bar</div>,
}));

function setupBoard() {
  const waitingThread = makeThreadShell(waitingThreadId, "Mobile Board Audit Scope Questions");
  const workingThread = makeThreadShell(workingThreadId, "Implement responsive tabs");
  mocks.board.mockReturnValue({
    group: projectGroup,
    columns: {
      review: [],
      waiting: [waitingThread],
      working: [workingThread],
      idle: [],
      done: [],
    },
    openCount: 2,
    digest: {
      needsYou: [waitingThread],
      failed: [],
      finished: [],
    },
  });
  mocks.shell.mockReturnValue({ title: "Mobile Board Audit Scope Questions" });
}

describe("ProjectHome mobile web layouts", () => {
  it("moves ProjectViewHeader tabs to a full-width second row on phones and keeps desktop inline", async () => {
    setupBoard();
    await page.viewport(393, 852);
    await using screen = await render(
      <ProjectViewHeader projectKey="mobile-board-audit" group={projectGroup} view="threads" />,
    );

    const headerEl = screen.container.querySelector("header") as HTMLElement;
    const row1El = headerEl.firstElementChild as HTMLElement;
    const tabsRowEl = screen.container.querySelector("[data-project-view-tabs-row]") as HTMLElement;
    expect(tabsRowEl).not.toBeNull();
    expect(Number.parseFloat(getComputedStyle(row1El).paddingRight)).toBe(0);
    expect(tabsRowEl.getBoundingClientRect().top).toBeGreaterThanOrEqual(
      headerEl.getBoundingClientRect().bottom - 1,
    );

    const convTab = screen.getByRole("button", { name: "Conversation" }).element();
    const threadsTab = screen.getByRole("button", { name: /Threads/ }).element();
    const libraryTab = screen.getByRole("button", { name: "Library" }).element();
    const settingsBtn = screen.getByRole("button", { name: "Project settings" }).element();

    const widths = [convTab, threadsTab, libraryTab].map((el) => el.getBoundingClientRect().width);
    expect(Math.max(...widths) - Math.min(...widths)).toBeLessThanOrEqual(2);
    expect(settingsBtn.getBoundingClientRect().left).toBeGreaterThanOrEqual(
      libraryTab.getBoundingClientRect().right - 1,
    );
    expect(settingsBtn.getBoundingClientRect().right).toBeLessThanOrEqual(393);

    await page.viewport(375, 667);
    await vi.waitFor(() => {
      expect(settingsBtn.getBoundingClientRect().right).toBeLessThanOrEqual(375);
    });

    await page.viewport(1280, 800);
    await vi.waitFor(() => {
      expect(screen.container.querySelector("[data-project-view-tabs-row]")).toBeNull();
    });
    expect(Number.parseFloat(getComputedStyle(row1El).paddingRight)).toBe(96);
    const desktopTabsRect = screen
      .getByRole("group", { name: "Project view" })
      .element()
      .getBoundingClientRect();
    expect(desktopTabsRect.top).toBeGreaterThanOrEqual(headerEl.getBoundingClientRect().top);
    expect(desktopTabsRect.bottom).toBeLessThanOrEqual(headerEl.getBoundingClientRect().bottom);
  });

  it("gives the coordinator's tabs their own row below the header on phones", async () => {
    setupBoard();
    mocks.coordinatorThreadId.mockReturnValue(coordinatorId);
    await page.viewport(393, 852);
    await using screen = await render(
      <div className="flex flex-col">
        <header className="flex h-[52px] shrink-0 items-center">
          <CoordinatorHeaderTabs environmentId={envId} project={environmentProject} />
        </header>
        <CoordinatorTabsRow
          environmentId={envId}
          project={environmentProject}
          threadId={coordinatorId}
        />
        <div data-testid="timeline">Timeline</div>
      </div>,
    );

    const header = screen.container.querySelector("header") as HTMLElement;
    const tabs = screen.getByRole("group", { name: "Project view" });
    await expect.element(tabs).toBeVisible();
    expect(header.contains(tabs.element())).toBe(false);
    const row = screen.container.querySelector("[data-project-view-tabs-row]") as HTMLElement;
    // In the layout flow, so it pushes the timeline down instead of covering it.
    expect(
      screen.getByTestId("timeline").element().getBoundingClientRect().top,
    ).toBeGreaterThanOrEqual(row.getBoundingClientRect().bottom);

    await page.viewport(1280, 800);
    await vi.waitFor(() => {
      expect(screen.container.querySelector("[data-project-view-tabs-row]")).toBeNull();
      expect(header.contains(tabs.element())).toBe(true);
    });
  });

  it("adds no coordinator row for other threads", async () => {
    setupBoard();
    mocks.coordinatorThreadId.mockReturnValue(coordinatorId);
    await page.viewport(393, 852);
    await using screen = await render(
      <CoordinatorTabsRow
        environmentId={envId}
        project={environmentProject}
        threadId={workingThreadId}
      />,
    );

    expect(screen.container.querySelector("[data-project-view-tabs-row]")).toBeNull();
  });

  it("shows a single vertical collapsible list of non-empty groups below md and 5 columns on desktop", async () => {
    setupBoard();
    await page.viewport(393, 852);
    await using screen = await render(<ProjectThreadsView projectKey="mobile-board-audit" />);

    const listEl = screen.container.querySelector(
      '[data-threads-board-layout="list"]',
    ) as HTMLElement;
    expect(listEl).not.toBeNull();
    expect(listEl.scrollWidth).toBeLessThanOrEqual(listEl.clientWidth + 1);

    const waitingTrigger = screen.getByRole("button", { name: /Waiting on you/ });
    const workingTrigger = screen.getByRole("button", { name: /Working/ });
    await expect.element(waitingTrigger).toBeVisible();
    await expect.element(workingTrigger).toBeVisible();
    expect(screen.container.querySelector('section[aria-label="Ready for review"]')).toBeNull();
    expect(screen.container.querySelector('section[aria-label="Idle"]')).toBeNull();
    expect(screen.container.querySelector('section[aria-label="Done"]')).toBeNull();

    const waitingCard = screen.getByRole("button", { name: /Mobile Board Audit Scope Questions/ });
    await expect.element(waitingCard).toBeVisible();

    await userEvent.click(waitingTrigger);
    await expect.element(waitingCard).not.toBeInTheDocument();

    await userEvent.click(waitingTrigger);
    await expect.element(waitingCard).toBeVisible();

    await page.viewport(1280, 800);
    await vi.waitFor(() => {
      expect(
        screen.container.querySelector('[data-threads-board-layout="columns"]'),
      ).not.toBeNull();
    });
    expect(screen.container.querySelectorAll("section").length).toBe(5);
  });

  it("hides ThreadBesidePane duplicate header inside the phone sheet while keeping Back and desktop controls", async () => {
    setupBoard();
    const onCloseSheet = vi.fn();
    const onCloseThread = vi.fn();
    await page.viewport(393, 852);
    const parentRef = scopeThreadRef(envId, coordinatorId);
    await using screen = await render(
      <RightPanelSheet open animationDurationMs={0} onClose={onCloseSheet}>
        <ThreadBesidePane
          parentRef={parentRef}
          threadId={waitingThreadId}
          parentPanel={{
            hostRef: parentRef,
            openToolDiff: () => {},
            runShellCommand: () => {},
          }}
          onClose={onCloseThread}
        />
      </RightPanelSheet>,
    );

    const dialog = page.getByRole("dialog");
    const besideHeader = dialog
      .element()
      .querySelector("[data-thread-beside-header]") as HTMLElement;
    expect(besideHeader).not.toBeNull();
    await expect.element(besideHeader).not.toBeVisible();

    const backButton = page.getByRole("button", { name: "Back" });
    await expect.element(backButton).toBeVisible();
    await userEvent.click(backButton);
    expect(onCloseSheet).toHaveBeenCalledTimes(1);

    // The hidden header's "open full size" moves to the sheet's Back bar.
    await page.getByRole("button", { name: "Open full size" }).click();
    await vi.waitFor(() =>
      expect(decodeURIComponent(screen.router?.state.location.pathname ?? "")).toBe(
        `/${envId}/${waitingThreadId}`,
      ),
    );

    await page.viewport(1280, 800);
    await expect.element(besideHeader).toBeVisible();
    await expect.element(backButton).not.toBeInTheDocument();

    const closeThreadBtn = page.getByRole("button", { name: "Close thread" });
    await userEvent.click(closeThreadBtn);
    expect(onCloseThread).toHaveBeenCalledTimes(1);
  });
});
