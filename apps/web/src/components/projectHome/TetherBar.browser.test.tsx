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
  type ServerSettings,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import { Atom } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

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
  shell: null as Pick<EnvironmentThreadShell, "projectId" | "latestRun" | "runtime"> | null,
  detail: null as unknown,
  connectedIds: [] as ReadonlyArray<EnvironmentId>,
  settingsAtom: null as Atom.Atom<ServerSettings> | null,
  permissionAtom: null as Atom.Atom<boolean> | null,
  read: vi.fn<
    (
      target: { readonly environmentId: EnvironmentId; readonly input: Record<string, unknown> },
      call?: { readonly signal?: AbortSignal },
      family?: unknown,
    ) => Promise<unknown>
  >(),
  command: vi.fn<
    (
      target: { readonly environmentId: EnvironmentId; readonly input: Record<string, unknown> },
      call?: { readonly signal?: AbortSignal },
      command?: unknown,
    ) => Promise<unknown>
  >(),
}));

vi.mock("~/state/entities", () => ({
  useQuietThreadShell: () => mocks.shell,
}));

vi.mock("~/state/threads", () => ({
  useEnvironmentThread: () => mocks.detail,
}));

vi.mock("~/state/environments", () => ({
  useConnectedEnvironmentIds: () => mocks.connectedIds,
}));

vi.mock("~/state/server", () => ({
  serverEnvironment: {
    settingsValueAtom: () => mocks.settingsAtom!,
  },
}));

vi.mock("~/state/orchestration", async (original) => {
  const actual = await original<typeof import("~/state/orchestration")>();
  return {
    ...actual,
    threadTetherSet: {
      ...actual.threadTetherSet,
      permissionAtom: () => mocks.permissionAtom!,
    },
  };
});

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

function makeShell(status: OrchestrationV2RunStatus): NonNullable<typeof mocks.shell> {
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
  mocks.shell = makeShell(options?.runStatus ?? "running");
  mocks.detail = { ...EMPTY_ENVIRONMENT_THREAD_STATE, data: Option.none() };
  mocks.connectedIds = [envId];
  const configuredCoordinator =
    options?.coordinatorThreadId === undefined ? coordinatorId : options.coordinatorThreadId;
  mocks.settingsAtom = Atom.make({
    ...DEFAULT_SERVER_SETTINGS,
    projectSettingsOverrides:
      configuredCoordinator === null
        ? {}
        : { [projectId]: { coordinatorThreadId: configuredCoordinator } },
  });
  mocks.permissionAtom = Atom.make(options?.canSetTether ?? true);
}

describe("TetherBar", () => {
  it("shows Detach when tethered and detaches on click, then lets the user re-arm notification", async () => {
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
    await expect.element(bar.getByText("Tethered to coordinator · notify on finish")).toBeVisible();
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
    const notifyButton = bar.getByRole("button", { name: "Notify coordinator on finish" });
    await expect.element(notifyButton).toBeVisible();

    await userEvent.click(notifyButton);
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
    await expect.element(bar.getByText("Tethered to coordinator · notify on finish")).toBeVisible();
    await expect.element(bar.getByRole("button", { name: "Detach" })).toBeVisible();
  });

  it("refetches when the child's run finishes and hides Notify once terminal", async () => {
    setup({ runStatus: "running" });
    let pending = true;
    mocks.read.mockImplementation(async () => ({ _tag: "Success", value: { tethered: pending } }));

    const parentRef = scopeThreadRef(envId, coordinatorId);
    await using screen = await render(<TetherBar parentRef={parentRef} threadId={childId} />);

    const bar = screen.getByRole("region", { name: "Coordinator tether" });
    await expect.element(bar.getByText("Tethered to coordinator · notify on finish")).toBeVisible();
    const readsBeforeFinish = mocks.read.mock.calls.length;

    // Simulate child run completion consuming the wake on the server.
    pending = false;
    mocks.shell = makeShell("completed");
    await screen.rerender(<TetherBar parentRef={parentRef} threadId={childId} />);

    await expect.element(bar.getByText("Not tethered")).toBeVisible();
    expect(mocks.read.mock.calls.length).toBeGreaterThan(readsBeforeFinish);
    await expect
      .element(bar.getByRole("button", { name: "Notify coordinator on finish" }))
      .not.toBeInTheDocument();
  });

  it("hides action buttons without operate permission and stays hidden for non-coordinators", async () => {
    setup({ runStatus: "running", canSetTether: false });
    mocks.read.mockResolvedValue({ _tag: "Success", value: { tethered: true } });

    const parentRef = scopeThreadRef(envId, coordinatorId);
    await using readOnlyScreen = await render(
      <TetherBar parentRef={parentRef} threadId={childId} />,
    );
    const bar = readOnlyScreen.getByRole("region", { name: "Coordinator tether" });
    await expect.element(bar.getByText("Tethered to coordinator · notify on finish")).toBeVisible();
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
});
