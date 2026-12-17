import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/shell";
import { EMPTY_ENVIRONMENT_THREAD_STATE } from "@t3tools/client-runtime/state/threads";
import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type OrchestrationV2RunStatus,
  type ScopedThreadRef,
  type ServerSettings,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import { Atom } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { threadTetherRead, threadTetherSet } from "~/state/orchestration";
import { render } from "../../../test/render";
import { TetherBar } from "./TetherBar";

const envId = EnvironmentId.make("env:local");
const projectId = ProjectId.make("project:harbor");
const coordinatorId = ThreadId.make("thread:coordinator");
const outsiderId = ThreadId.make("thread:outsider");
const childId = ThreadId.make("thread:child");
const runId = RunId.make("run:1");

const mocks = vi.hoisted(() => ({
  shell:
    vi.fn<
      (
        ref: ScopedThreadRef,
      ) => Pick<EnvironmentThreadShell, "projectId" | "latestRun" | "runtime"> | null
    >(),
  detail: vi.fn<
    (threadId: ThreadId) => {
      readonly data: Option.Option<{
        readonly thread: { readonly projectId: ProjectId };
        readonly runs: ReadonlyArray<unknown>;
      }>;
    }
  >(),
  connectedIds: vi.fn<() => ReadonlyArray<EnvironmentId>>(),
  settingsAtom: vi.fn<() => Atom.Atom<ServerSettings>>(),
  permissionAtom: vi.fn<() => Atom.Atom<boolean>>(),
  read: vi.fn<
    (
      target: { readonly environmentId: EnvironmentId; readonly input: Record<string, unknown> },
      call?: { readonly signal?: AbortSignal },
      family?: unknown,
    ) => Promise<unknown>
  >(),
  command:
    vi.fn<
      (
        target: { readonly environmentId: EnvironmentId; readonly input: Record<string, unknown> },
        call?: { readonly signal?: AbortSignal },
        command?: unknown,
      ) => Promise<unknown>
    >(),
}));

vi.mock("~/state/entities", () => ({
  useQuietThreadShell: (ref: ScopedThreadRef) => mocks.shell(ref),
}));

vi.mock("~/state/threads", () => ({
  useEnvironmentThread: (_environmentId: EnvironmentId, threadId: ThreadId) =>
    mocks.detail(threadId),
}));

vi.mock("~/state/environments", () => ({
  useConnectedEnvironmentIds: () => mocks.connectedIds(),
}));

vi.mock("~/state/server", () => ({
  serverEnvironment: {
    settingsValueAtom: () => mocks.settingsAtom(),
  },
}));

vi.mock("~/state/orchestration", () => ({
  threadTetherRead: vi.fn(),
  threadTetherSet: { permissionAtom: () => mocks.permissionAtom() },
}));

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
  useAtomCommand:
    (command: unknown) =>
    (
      target: { readonly environmentId: EnvironmentId; readonly input: Record<string, unknown> },
      call?: { readonly signal?: AbortSignal },
    ) =>
      mocks.command(target, call, command),
}));

function makeShell(
  status: OrchestrationV2RunStatus,
): Pick<EnvironmentThreadShell, "projectId" | "latestRun" | "runtime"> {
  const isActive = status === "running" || status === "queued" || status === "starting";
  return {
    projectId,
    latestRun: {
      runId,
      status,
      requestedAt: null,
      startedAt: null,
      completedAt: isActive ? null : "2026-12-05T00:01:00.000Z",
      assistantMessageId: null,
    },
    runtime: {
      status: isActive ? status : "idle",
      activeRunId: isActive ? runId : null,
      providerInstanceId: ProviderInstanceId.make("codex"),
      providerName: null,
      lastError: null,
      updatedAt: "2026-12-05T00:00:00.000Z",
    },
  };
}

function setup(options?: {
  readonly runStatus?: OrchestrationV2RunStatus;
  readonly coordinatorThreadId?: ThreadId | null;
  readonly canSetTether?: boolean;
}) {
  mocks.read.mockReset();
  mocks.command.mockReset();
  mocks.shell.mockReturnValue(makeShell(options?.runStatus ?? "running"));
  mocks.detail.mockReturnValue({ ...EMPTY_ENVIRONMENT_THREAD_STATE, data: Option.none() });
  mocks.connectedIds.mockReturnValue([envId]);
  const configuredCoordinator =
    options?.coordinatorThreadId === undefined ? coordinatorId : options.coordinatorThreadId;
  mocks.settingsAtom.mockReturnValue(
    Atom.make({
      ...DEFAULT_SERVER_SETTINGS,
      projectSettingsOverrides:
        configuredCoordinator === null
          ? {}
          : { [projectId]: { coordinatorThreadId: configuredCoordinator } },
    }),
  );
  mocks.permissionAtom.mockReturnValue(Atom.make(options?.canSetTether ?? true));
}

async function emulateTouch() {
  await cdp().send("Emulation.setTouchEmulationEnabled", { enabled: true });
  return {
    [Symbol.asyncDispose]: async () => {
      await cdp().send("Emulation.setTouchEmulationEnabled", { enabled: false });
    },
  };
}

describe("TetherBar", () => {
  it("shows Detach when tethered and detaches on click, then lets the user tether again", async () => {
    setup({ runStatus: "running" });
    let pending = true;
    mocks.read.mockImplementation(async (_target, _call, family) => {
      expect(family).toBe(threadTetherRead);
      return { _tag: "Success", value: { tethered: pending } };
    });
    mocks.command.mockImplementation(async ({ input }, _call, command) => {
      expect(command).toBe(threadTetherSet);
      pending = Boolean(input.tethered);
      return { _tag: "Success", value: { tethered: pending } };
    });

    const parentRef = scopeThreadRef(envId, coordinatorId);
    await using screen = await render(<TetherBar parentRef={parentRef} threadId={childId} />);

    const bar = screen.getByRole("region", { name: "Coordinator tether" });
    await expect
      .element(bar.getByText("Tethered to coordinator · reports every run"))
      .toBeVisible();
    const detachButton = bar.getByRole("button", { name: "Detach" });
    await expect.element(detachButton).toBeVisible();

    await userEvent.click(detachButton);

    expect(mocks.command).toHaveBeenCalledWith(
      {
        environmentId: envId,
        input: {
          childThreadId: childId,
          notifyThreadId: coordinatorId,
          tethered: false,
        },
      },
      undefined,
      threadTetherSet,
    );
    await expect.element(bar.getByText("Not tethered")).toBeVisible();
    const tetherButton = bar.getByRole("button", { name: "Tether to coordinator" });
    await expect.element(tetherButton).toBeVisible();

    await userEvent.click(tetherButton);
    expect(mocks.command).toHaveBeenLastCalledWith(
      {
        environmentId: envId,
        input: {
          childThreadId: childId,
          notifyThreadId: coordinatorId,
          tethered: true,
        },
      },
      undefined,
      threadTetherSet,
    );
    await expect
      .element(bar.getByText("Tethered to coordinator · reports every run"))
      .toBeVisible();
    await expect.element(bar.getByRole("button", { name: "Detach" })).toBeVisible();
  });

  it("keeps persistent tether status after a run finishes and allows tethering a finished thread", async () => {
    setup({ runStatus: "running" });
    let pending = true;
    mocks.read.mockImplementation(async () => ({ _tag: "Success", value: { tethered: pending } }));
    mocks.command.mockImplementation(async ({ input }) => {
      pending = Boolean(input.tethered);
      return { _tag: "Success", value: { tethered: pending } };
    });

    const parentRef = scopeThreadRef(envId, coordinatorId);
    await using screen = await render(<TetherBar parentRef={parentRef} threadId={childId} />);

    const bar = screen.getByRole("region", { name: "Coordinator tether" });
    await expect
      .element(bar.getByText("Tethered to coordinator · reports every run"))
      .toBeVisible();
    const readsBeforeFinish = mocks.read.mock.calls.length;

    mocks.shell.mockReturnValue(makeShell("completed"));
    await screen.rerender(<TetherBar parentRef={parentRef} threadId={childId} />);

    expect(mocks.read.mock.calls.length).toBeGreaterThan(readsBeforeFinish);
    await expect
      .element(bar.getByText("Tethered to coordinator · reports every run"))
      .toBeVisible();

    // Detaching a finished thread still offers Tether to coordinator for future runs
    await userEvent.click(bar.getByRole("button", { name: "Detach" }));
    await expect.element(bar.getByText("Not tethered")).toBeVisible();
    const tetherButton = bar.getByRole("button", { name: "Tether to coordinator" });
    await expect.element(tetherButton).toBeVisible();

    await userEvent.click(tetherButton);
    await expect
      .element(bar.getByText("Tethered to coordinator · reports every run"))
      .toBeVisible();
  });

  it("hides action buttons without operate permission and stays hidden for non-coordinators", async () => {
    setup({ runStatus: "running", canSetTether: false });
    mocks.read.mockResolvedValue({ _tag: "Success", value: { tethered: true } });

    const parentRef = scopeThreadRef(envId, coordinatorId);
    await using readOnlyScreen = await render(
      <TetherBar parentRef={parentRef} threadId={childId} />,
    );
    const bar = readOnlyScreen.getByRole("region", { name: "Coordinator tether" });
    await expect
      .element(bar.getByText("Tethered to coordinator · reports every run"))
      .toBeVisible();
    await expect.element(bar.getByRole("button", { name: "Detach" })).not.toBeInTheDocument();
    await readOnlyScreen.unmount();

    setup({ runStatus: "running", coordinatorThreadId: coordinatorId });
    await using nonCoordScreen = await render(
      <TetherBar parentRef={scopeThreadRef(envId, outsiderId)} threadId={childId} />,
    );
    expect(mocks.read).not.toHaveBeenCalled();
    await expect
      .element(nonCoordScreen.getByRole("region", { name: "Coordinator tether" }))
      .not.toBeInTheDocument();
  });

  it("says when the thread reports to another coordinator and lets this one take it over", async () => {
    setup({ runStatus: "completed" });
    let status: { tethered: boolean; reportsToThreadId?: ThreadId } = {
      tethered: false,
      reportsToThreadId: outsiderId,
    };
    mocks.read.mockImplementation(async () => ({ _tag: "Success", value: status }));
    mocks.command.mockImplementation(async () => {
      status = { tethered: true };
      return { _tag: "Success", value: status };
    });

    await using screen = await render(
      <TetherBar parentRef={scopeThreadRef(envId, coordinatorId)} threadId={childId} />,
    );
    const bar = screen.getByRole("region", { name: "Coordinator tether" });
    await expect.element(bar.getByText("Reports to another coordinator")).toBeVisible();

    await userEvent.click(bar.getByRole("button", { name: "Tether to coordinator" }));
    await expect
      .element(bar.getByText("Tethered to coordinator · reports every run"))
      .toBeVisible();
  });

  it("lets another project's coordinator detach the thread it launched", async () => {
    setup({ runStatus: "running" });
    const homeProjectId = ProjectId.make("project:home");
    mocks.shell.mockImplementation((ref) =>
      ref.threadId === coordinatorId
        ? { ...makeShell("completed"), projectId: homeProjectId }
        : makeShell("running"),
    );
    mocks.settingsAtom.mockReturnValue(
      Atom.make({
        ...DEFAULT_SERVER_SETTINGS,
        projectSettingsOverrides: { [homeProjectId]: { coordinatorThreadId: coordinatorId } },
      }),
    );
    let status: { tethered: boolean; reportsToThreadId?: ThreadId } = {
      tethered: true,
      reportsToThreadId: coordinatorId,
    };
    mocks.read.mockImplementation(async () => ({ _tag: "Success", value: status }));
    mocks.command.mockImplementation(async () => {
      status = { tethered: false };
      return { _tag: "Success", value: status };
    });

    await using screen = await render(
      <TetherBar parentRef={scopeThreadRef(envId, coordinatorId)} threadId={childId} />,
    );
    const bar = screen.getByRole("region", { name: "Coordinator tether" });
    await userEvent.click(bar.getByRole("button", { name: "Detach" }));

    // It can't tether a thread it doesn't coordinate, so there is nothing left to offer.
    await expect
      .element(screen.getByRole("region", { name: "Coordinator tether" }))
      .not.toBeInTheDocument();
  });

  it("offers another project's coordinator nothing for a one-time notification", async () => {
    setup({ runStatus: "running" });
    const homeProjectId = ProjectId.make("project:home");
    mocks.shell.mockImplementation((ref) =>
      ref.threadId === coordinatorId
        ? { ...makeShell("completed"), projectId: homeProjectId }
        : makeShell("running"),
    );
    mocks.settingsAtom.mockReturnValue(
      Atom.make({
        ...DEFAULT_SERVER_SETTINGS,
        projectSettingsOverrides: { [homeProjectId]: { coordinatorThreadId: coordinatorId } },
      }),
    );
    // Starts as a held tether so the status is known to have loaded before it changes.
    let status: { tethered: boolean; reportsToThreadId?: ThreadId } = {
      tethered: true,
      reportsToThreadId: coordinatorId,
    };
    mocks.read.mockImplementation(async () => ({ _tag: "Success", value: status }));

    const parentRef = scopeThreadRef(envId, coordinatorId);
    await using screen = await render(<TetherBar parentRef={parentRef} threadId={childId} />);
    const region = screen.getByRole("region", { name: "Coordinator tether" });
    await expect.element(region).toBeVisible();

    status = { tethered: true };
    mocks.shell.mockImplementation((ref) =>
      ref.threadId === coordinatorId
        ? { ...makeShell("completed"), projectId: homeProjectId }
        : makeShell("completed"),
    );
    await screen.rerender(<TetherBar parentRef={parentRef} threadId={childId} />);

    await expect.element(region).not.toBeInTheDocument();
  });

  it("finds the launching project in the thread detail when its shell is missing", async () => {
    setup({ runStatus: "running" });
    const homeProjectId = ProjectId.make("project:home");
    mocks.shell.mockImplementation((ref) =>
      ref.threadId === coordinatorId ? null : makeShell("running"),
    );
    mocks.detail.mockImplementation((threadId) =>
      threadId === coordinatorId
        ? {
            data: Option.some({ thread: { projectId: homeProjectId }, runs: [] }),
          }
        : EMPTY_ENVIRONMENT_THREAD_STATE,
    );
    mocks.settingsAtom.mockReturnValue(
      Atom.make({
        ...DEFAULT_SERVER_SETTINGS,
        projectSettingsOverrides: { [homeProjectId]: { coordinatorThreadId: coordinatorId } },
      }),
    );
    mocks.read.mockResolvedValue({
      _tag: "Success",
      value: { tethered: true, reportsToThreadId: coordinatorId },
    });

    await using screen = await render(
      <TetherBar parentRef={scopeThreadRef(envId, coordinatorId)} threadId={childId} />,
    );
    const bar = screen.getByRole("region", { name: "Coordinator tether" });
    await expect.element(bar.getByRole("button", { name: "Detach" })).toBeVisible();
  });

  it("gives coarse pointers 44px targets and readable single-line text at phone width", async () => {
    setup({ runStatus: "running" });
    let pending = true;
    mocks.read.mockImplementation(async () => ({ _tag: "Success", value: { tethered: pending } }));
    mocks.command.mockImplementation(async ({ input }) => {
      pending = Boolean(input.tethered);
      return { _tag: "Success", value: { tethered: pending } };
    });

    await page.viewport(375, 667);
    await using _touch = await emulateTouch();
    const parentRef = scopeThreadRef(envId, coordinatorId);
    await using screen = await render(<TetherBar parentRef={parentRef} threadId={childId} />);

    const bar = screen.getByRole("region", { name: "Coordinator tether" });
    const expectTouchTarget = async (name: string) => {
      const button = bar.getByRole("button", { name });
      await expect.element(button).toBeVisible();
      const element = button.element();
      const rect = element.getBoundingClientRect();
      const x = rect.left + rect.width / 2;
      const middle = rect.top + rect.height / 2;
      for (const y of [middle - 21, middle + 21]) {
        expect(element.contains(document.elementFromPoint(x, y))).toBe(true);
      }
      expect(Number.parseFloat(getComputedStyle(element).fontSize)).toBeGreaterThanOrEqual(12);
      expect(getComputedStyle(element).whiteSpace).toBe("nowrap");
      expect(bar.element().getBoundingClientRect().height).toBeGreaterThanOrEqual(44);
      expect(bar.element().scrollWidth).toBeLessThanOrEqual(bar.element().clientWidth);
      return button;
    };

    const detach = await expectTouchTarget("Detach");
    const label = bar.getByText("Tethered to coordinator · reports every run").element();
    expect(Number.parseFloat(getComputedStyle(label).fontSize)).toBeGreaterThanOrEqual(12);
    expect(label.scrollWidth).toBeLessThanOrEqual(label.clientWidth);

    await userEvent.click(detach);
    await expectTouchTarget("Tether to coordinator");
  });
});
