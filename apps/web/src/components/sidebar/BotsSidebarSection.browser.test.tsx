import { RegistryContext } from "@effect/atom-react";
import {
  PrimaryConnectionTarget,
  type EnvironmentPresentation as BaseEnvironmentPresentation,
} from "@t3tools/client-runtime/connection";
import {
  BOT_DAILY_RUN_LIMIT_REASON,
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  ScheduledTaskId,
  ServerConfig,
  ThreadId,
  type BotUsageResult,
  type ScheduledTask,
  type ScheduledTaskListResult,
  type ServerSettings,
} from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";

import type { BotSidebarEntry } from "~/bots/bots.logic";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import type { EnvironmentPresentation } from "~/state/environments";
import { act, render } from "../../../test/render";
import { SidebarProvider } from "../ui/sidebar";
import { BotsSidebarSection } from "./BotsSidebarSection";
import type { ProjectsSidebarGroupInput, ProjectsSidebarThread } from "./ProjectsSidebar.logic";

const ENV_LOCAL = EnvironmentId.make("env-local");
const ENV_REMOTE = EnvironmentId.make("env-remote");
const BOT_DIGEST = ProjectId.make("bot-digest");
const BOT_LIMIT = ProjectId.make("bot-limit");
const BOT_PAUSED = ProjectId.make("bot-paused");

const decodeServerConfig = Schema.decodeSync(ServerConfig);

function makeServerConfig(
  environmentId: EnvironmentId,
  overrides: ServerSettings["projectSettingsOverrides"],
) {
  const decoded = decodeServerConfig({
    environment: {
      environmentId,
      label: environmentId,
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
    cwd: "/workspace/bots",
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
    ...decoded,
    settings: {
      ...DEFAULT_SERVER_SETTINGS,
      botsEnabled: true,
      projectSettingsOverrides: overrides,
    },
  };
}

function makeEnvironmentPresentation(
  environmentId: EnvironmentId,
  phase: "connected" | "offline",
  overrides: ServerSettings["projectSettingsOverrides"] = {},
): EnvironmentPresentation {
  return {
    environmentId,
    label: environmentId,
    displayUrl: "http://localhost:3773",
    pinned: false,
    relayManaged: false,
    entry: {
      target: new PrimaryConnectionTarget({
        environmentId,
        label: environmentId,
        httpBaseUrl: "http://localhost:3773",
        wsBaseUrl: "ws://localhost:3773/ws",
      }),
      profile: Option.none(),
      enabled: true,
    },
    connection: { phase, error: null, traceId: null },
    refusedRouteIds: [],
    serverConfig: phase === "connected" ? makeServerConfig(environmentId, overrides) : null,
  };
}

interface Mocks {
  nowMinute: string;
  canCreate: boolean;
  readonly openNewBotDialog: ReturnType<typeof vi.fn<() => void>>;
  readonly presentations: Map<EnvironmentId, BaseEnvironmentPresentation>;
  writableEnvironments: EnvironmentPresentation[];
  scheduledTasksCalls: EnvironmentId[];
  readonly scheduledTasksAtoms: Map<
    EnvironmentId,
    Atom.Writable<AsyncResult.AsyncResult<ScheduledTaskListResult>>
  >;
  botUsageCalls: Array<{
    readonly environmentId: EnvironmentId;
    readonly projectId: ProjectId;
  }>;
  readonly botUsageAtoms: Map<string, Atom.Writable<AsyncResult.AsyncResult<BotUsageResult>>>;
}

const mocks: Mocks = vi.hoisted(() => ({
  nowMinute: "2026-12-05T14:00",
  canCreate: true,
  openNewBotDialog: vi.fn<() => void>(),
  presentations: new Map(),
  writableEnvironments: [],
  scheduledTasksCalls: [],
  scheduledTasksAtoms: new Map(),
  botUsageCalls: [],
  botUsageAtoms: new Map(),
}));

function getScheduledTasksAtom(
  environmentId: EnvironmentId,
): Atom.Writable<AsyncResult.AsyncResult<ScheduledTaskListResult>> {
  const existing = mocks.scheduledTasksAtoms.get(environmentId);
  if (existing !== undefined) return existing;
  const created = Atom.make<AsyncResult.AsyncResult<ScheduledTaskListResult>>(
    AsyncResult.initial(),
  ).pipe(Atom.keepAlive);
  mocks.scheduledTasksAtoms.set(environmentId, created);
  return created;
}

function getBotUsageAtom(
  environmentId: EnvironmentId,
  projectId: ProjectId,
): Atom.Writable<AsyncResult.AsyncResult<BotUsageResult>> {
  const key = `${environmentId}:${projectId}`;
  const existing = mocks.botUsageAtoms.get(key);
  if (existing !== undefined) return existing;
  const created = Atom.make<AsyncResult.AsyncResult<BotUsageResult>>(AsyncResult.initial()).pipe(
    Atom.keepAlive,
  );
  mocks.botUsageAtoms.set(key, created);
  return created;
}

vi.mock(import("~/hooks/useNowMinute"), () => ({
  useNowMinute: () => mocks.nowMinute,
}));

vi.mock(import("~/bots/newBotDialogState"), () => ({
  openNewBotDialog: () => mocks.openNewBotDialog(),
}));

vi.mock(import("~/bots/useBots"), () => ({
  useAnyBotsEnabled: () => true,
  useBotWritableEnvironments: () => (mocks.canCreate ? mocks.writableEnvironments : []),
}));

vi.mock(import("~/state/environments"), async (original) => ({
  ...(await original()),
  useEnvironments: () => ({
    isReady: true,
    networkStatus: "online",
    environments: mocks.writableEnvironments,
    presentationById: new Map(mocks.presentations),
  }),
}));

vi.mock(import("~/state/server"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      scheduledTasksLive: ({ environmentId }: { readonly environmentId: EnvironmentId }) => {
        mocks.scheduledTasksCalls.push(environmentId);
        return getScheduledTasksAtom(environmentId);
      },
      botUsage: ({
        environmentId,
        input,
      }: {
        readonly environmentId: EnvironmentId;
        readonly input: { readonly projectId: ProjectId };
      }) => {
        mocks.botUsageCalls.push({ environmentId, projectId: input.projectId });
        return getBotUsageAtom(environmentId, input.projectId);
      },
    },
  };
});

function makeTask(
  id: string,
  projectId: ProjectId,
  nextRunAt: string | null,
  enabled = true,
): ScheduledTask {
  return {
    id: ScheduledTaskId.make(id),
    title: `Task ${id}`,
    prompt: "Run checks",
    enabled,
    schedule:
      nextRunAt === null
        ? { type: "webhook", signature: null }
        : { type: "interval", everyMs: 3_600_000 },
    projectId,
    threadId: null,
    sendMode: "auto",
    workspaceStrategy: { type: "root" },
    modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5.4" },
    runtimeMode: "approval-required",
    interactionMode: "default",
    createdBy: "user",
    creationSource: "web",
    createdAt: "2026-12-01T00:00:00.000Z",
    updatedAt: "2026-12-01T00:00:00.000Z",
    nextRunAt,
    lastRunAt: null,
    lastRunStatus: "never",
    lastRunError: null,
    runCount: 0,
  };
}

function makeThread(
  id: string,
  environmentId: EnvironmentId,
  projectId: ProjectId,
  title: string,
): ProjectsSidebarThread {
  const threadId = ThreadId.make(id);
  return {
    environmentId,
    id: threadId,
    projectId,
    title,
    lineage: {
      parentThreadId: null,
      relationshipToParent: null,
      rootThreadId: threadId,
    },
    archivedAt: null,
    deletedAt: null,
    settledOverride: null,
    lastVisitedAt: "2026-12-05T12:00:00.000Z",
    updatedAt: "2026-12-05T12:00:00.000Z",
    pinnedAt: null,
    hasActionableProposedPlan: false,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    pendingSubagentRequest: null,
    interactionMode: "default",
    latestRun: null,
    runtime: null,
  };
}

function makeBotEntry(input: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly name: string;
  readonly paused?: boolean;
  readonly runThreads?: ReadonlyArray<ProjectsSidebarThread>;
}): BotSidebarEntry<ProjectsSidebarGroupInput, ProjectsSidebarThread> {
  const projectKey = `${input.environmentId}:${input.projectId}`;
  return {
    group: {
      projectKey,
      displayName: input.name,
      archived: false,
      memberProjects: [{ environmentId: input.environmentId, id: input.projectId }],
    },
    environmentId: input.environmentId,
    projectId: input.projectId,
    name: input.name,
    paused: input.paused ?? false,
    runThreads: input.runThreads ?? [],
  };
}

function setup() {
  mocks.nowMinute = "2026-12-05T14:00";
  mocks.canCreate = true;
  mocks.openNewBotDialog.mockReset();
  mocks.presentations.clear();
  mocks.writableEnvironments = [makeEnvironmentPresentation(ENV_LOCAL, "connected")];
  mocks.scheduledTasksCalls = [];
  mocks.scheduledTasksAtoms.clear();
  mocks.botUsageCalls = [];
  mocks.botUsageAtoms.clear();
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    timestampFormat: "24-hour",
    panelAnimationDurationMs: 0,
  });
}

function seedConnectedSettings(
  environmentId: EnvironmentId,
  overrides: ServerSettings["projectSettingsOverrides"],
) {
  mocks.presentations.set(
    environmentId,
    makeEnvironmentPresentation(environmentId, "connected", overrides),
  );
}

describe("BotsSidebarSection", () => {
  it("renders bot cards with status, next run, and limit meters, while keeping card navigation and run expansion working", async () => {
    setup();
    await page.viewport(1280, 800);
    seedConnectedSettings(ENV_LOCAL, {
      [BOT_DIGEST]: {
        bot: {
          limits: { mode: "runs_and_tokens", runsPerDay: 10, tokensPerDay: 200_000 },
        },
      },
      [BOT_LIMIT]: {
        bot: {
          limits: { mode: "runs_only", runsPerDay: 10 },
        },
      },
      [BOT_PAUSED]: {
        bot: {
          paused: true,
          limits: { mode: "none" },
        },
      },
    });

    const registry = AtomRegistry.make();
    using _registry = { [Symbol.dispose]: () => registry.dispose() };
    registry.set(
      getScheduledTasksAtom(ENV_LOCAL),
      AsyncResult.success({
        tasks: [
          makeTask("later", BOT_DIGEST, "2026-12-07T09:00:00.000Z"),
          makeTask("soon", BOT_DIGEST, "2026-12-05T16:00:00.000Z"),
          makeTask("hook", BOT_DIGEST, null),
          makeTask("paused-task", BOT_PAUSED, "2026-12-05T15:00:00.000Z"),
        ],
      }),
    );
    registry.set(
      getBotUsageAtom(ENV_LOCAL, BOT_DIGEST),
      AsyncResult.success({
        projectId: BOT_DIGEST,
        limits: { mode: "runs_and_tokens", runsPerDay: 10, tokensPerDay: 200_000 },
        usage: { runs: 3, tokens: 12_000, dayStartAt: "2026-12-05T00:00:00.000Z" },
      }),
    );
    registry.set(
      getBotUsageAtom(ENV_LOCAL, BOT_LIMIT),
      AsyncResult.success({
        projectId: BOT_LIMIT,
        limits: { mode: "runs_only", runsPerDay: 10 },
        usage: { runs: 10, tokens: 42_000, dayStartAt: "2026-12-05T00:00:00.000Z" },
        blockedByPolicy: BOT_DAILY_RUN_LIMIT_REASON,
        blockedReasonCode: "daily_run_limit",
      }),
    );
    registry.set(
      getBotUsageAtom(ENV_LOCAL, BOT_PAUSED),
      AsyncResult.success({
        projectId: BOT_PAUSED,
        limits: { mode: "none" },
        usage: { runs: 2, tokens: 1_500, dayStartAt: "2026-12-05T00:00:00.000Z" },
      }),
    );

    const runThread = makeThread("run-1", ENV_LOCAL, BOT_DIGEST, "Morning PR check");
    const bots = [
      makeBotEntry({
        environmentId: ENV_LOCAL,
        projectId: BOT_DIGEST,
        name: "PR Digest",
        runThreads: [runThread],
      }),
      makeBotEntry({
        environmentId: ENV_LOCAL,
        projectId: BOT_LIMIT,
        name: "Issue Watcher",
      }),
      makeBotEntry({
        environmentId: ENV_LOCAL,
        projectId: BOT_PAUSED,
        name: "Triage Bot",
        paused: true,
      }),
    ];

    const onOpenBot = vi.fn();
    const onToggleBot = vi.fn();
    const onOpenThread = vi.fn();

    const renderSection = (expandedByProjectKey: Record<string, boolean>) => (
      <RegistryContext.Provider value={registry}>
        <SidebarProvider>
          <div className="w-64">
            <BotsSidebarSection
              bots={bots}
              expandedByProjectKey={expandedByProjectKey}
              activeProjectKey={bots[0]!.group.projectKey}
              activeThreadKey={null}
              onToggleBot={onToggleBot}
              onOpenBot={onOpenBot}
              onOpenThread={onOpenThread}
            />
          </div>
        </SidebarProvider>
      </RegistryContext.Provider>
    );

    await using screen = await render(renderSection({}));

    // All three bots share one environment, so scheduledTasksLive is subscribed once.
    expect(mocks.scheduledTasksCalls).toEqual([ENV_LOCAL]);

    const cards = [...screen.container.querySelectorAll("[data-bot-card]")];
    expect(cards).toHaveLength(3);

    // Card 1: Active, earliest next run, both run & token bars.
    const digestCard = cards[0]!;
    expect(digestCard.getAttribute("data-active")).toBe("true");
    expect(digestCard.querySelector('[data-bot-status="active"]')?.textContent).toBe("Active");
    expect(digestCard.textContent).toContain("Next run in 2h");
    expect(digestCard.textContent).toContain("3 / 10 runs");
    expect(digestCard.textContent).toContain("12k / 200k tokens");
    expect(
      digestCard.querySelector<HTMLElement>('[data-bot-meter="runs"] [data-bot-meter-fill]')?.style
        .width,
    ).toBe("30%");
    expect(
      digestCard.querySelector<HTMLElement>('[data-bot-meter="tokens"] [data-bot-meter-fill]')
        ?.style.width,
    ).toBe("6%");

    // Card 2: Blocked, no schedule, runs_only -> runs bar only, tokens count with no bar.
    const limitCard = cards[1]!;
    expect(limitCard.querySelector('[data-bot-status="blocked"]')?.textContent).toBe(
      "Daily run limit reached",
    );
    expect(limitCard.textContent).toContain("No schedule");
    expect(limitCard.textContent).toContain("10 / 10 runs");
    expect(limitCard.textContent).toContain("42k tokens");
    expect(
      limitCard.querySelector<HTMLElement>('[data-bot-meter="runs"] [data-bot-meter-fill]')?.style
        .width,
    ).toBe("100%");
    expect(limitCard.querySelector('[data-bot-meter="tokens"]')).toBeNull();

    // Card 3: Paused, omits next run line, unlimited -> counts with no bars.
    const pausedCard = cards[2]!;
    expect(pausedCard.querySelector('[data-bot-status="paused"]')?.textContent).toBe("Paused");
    expect(pausedCard.textContent).not.toContain("Next run");
    expect(pausedCard.textContent).not.toContain("No schedule");
    expect(pausedCard.textContent).toContain("2 runs");
    expect(pausedCard.textContent).toContain("1.5k tokens");
    expect(pausedCard.querySelector("[data-bot-meter]")).toBeNull();

    // Clicking the card opens the bot home.
    await screen.getByText("3 / 10 runs").click();
    expect(onOpenBot).toHaveBeenCalledExactlyOnceWith(bots[0]!.group.projectKey);

    // Clicking the expand chevron toggles expansion without opening the bot home.
    await screen.getByRole("button", { name: "Expand PR Digest" }).click();
    expect(onToggleBot).toHaveBeenCalledExactlyOnceWith(bots[0]!.group.projectKey);
    expect(onOpenBot).toHaveBeenCalledTimes(1);

    // Expanding shows run threads and clicking a run opens it; empty bot shows "No runs yet".
    await screen.rerender(
      renderSection({
        [bots[0]!.group.projectKey]: true,
        [bots[1]!.group.projectKey]: true,
      }),
    );
    await screen.getByRole("button", { name: /Morning PR check/ }).click();
    expect(onOpenThread).toHaveBeenCalledExactlyOnceWith(runThread);
    await expect.element(screen.getByText("No runs yet")).toBeVisible();

    // "New bot" button still works.
    await screen.getByRole("button", { name: "New bot" }).click();
    expect(mocks.openNewBotDialog).toHaveBeenCalledTimes(1);
  });

  it("subscribes once per connected environment and handles disconnect and reconnect", async () => {
    setup();
    await page.viewport(1280, 800);
    seedConnectedSettings(ENV_LOCAL, { [BOT_DIGEST]: { bot: {} } });
    seedConnectedSettings(ENV_REMOTE, { [BOT_LIMIT]: { bot: {} } });

    const registry = AtomRegistry.make();
    using _registry = { [Symbol.dispose]: () => registry.dispose() };
    registry.set(
      getScheduledTasksAtom(ENV_LOCAL),
      AsyncResult.success({
        tasks: [makeTask("local-task", BOT_DIGEST, "2026-12-05T16:00:00.000Z")],
      }),
    );
    registry.set(getScheduledTasksAtom(ENV_REMOTE), AsyncResult.success({ tasks: [] }));

    const bots = [
      makeBotEntry({ environmentId: ENV_LOCAL, projectId: BOT_DIGEST, name: "Local Bot" }),
      makeBotEntry({
        environmentId: ENV_LOCAL,
        projectId: BOT_PAUSED,
        name: "Local Bot 2",
        paused: true,
      }),
      makeBotEntry({ environmentId: ENV_REMOTE, projectId: BOT_LIMIT, name: "Remote Bot" }),
    ];

    const ui = () => (
      <RegistryContext.Provider value={registry}>
        <SidebarProvider>
          <BotsSidebarSection
            bots={bots}
            expandedByProjectKey={{}}
            activeProjectKey={null}
            activeThreadKey={null}
            onToggleBot={vi.fn()}
            onOpenBot={vi.fn()}
            onOpenThread={vi.fn()}
          />
        </SidebarProvider>
      </RegistryContext.Provider>
    );

    await using screen = await render(ui());
    expect(mocks.scheduledTasksCalls).toEqual([ENV_LOCAL, ENV_REMOTE]);
    await expect.element(screen.getByText("No schedule")).toBeVisible();

    // Disconnecting ENV_REMOTE hides its unscheduled label rather than falsely reporting No schedule.
    mocks.presentations.set(ENV_REMOTE, makeEnvironmentPresentation(ENV_REMOTE, "offline"));
    await screen.rerender(ui());
    await expect.element(screen.getByText("No schedule")).not.toBeInTheDocument();

    // Reconnecting restores live schedule data.
    seedConnectedSettings(ENV_REMOTE, { [BOT_LIMIT]: { bot: {} } });
    await act(() => {
      registry.set(
        getScheduledTasksAtom(ENV_REMOTE),
        AsyncResult.success({
          tasks: [makeTask("remote-task", BOT_LIMIT, "2026-12-05T14:30:00.000Z")],
        }),
      );
    });
    await screen.rerender(ui());
    await expect.element(screen.getByText("Next run in 30m")).toBeVisible();
  });

  it("keeps the empty state and New bot button working", async () => {
    setup();
    await page.viewport(1280, 800);
    await using screen = await render(
      <SidebarProvider>
        <BotsSidebarSection
          bots={[]}
          expandedByProjectKey={{}}
          activeProjectKey={null}
          activeThreadKey={null}
          onToggleBot={vi.fn()}
          onOpenBot={vi.fn()}
          onOpenThread={vi.fn()}
        />
      </SidebarProvider>,
    );
    expect(mocks.scheduledTasksCalls).toEqual([]);
    await expect
      .element(screen.getByText("No bots yet. Create one to run on a schedule or webhook."))
      .toBeVisible();
    await screen.getByRole("button", { name: "New bot" }).click();
    expect(mocks.openNewBotDialog).toHaveBeenCalledTimes(1);

    mocks.canCreate = false;
    await screen.rerender(
      <SidebarProvider>
        <BotsSidebarSection
          bots={[]}
          expandedByProjectKey={{}}
          activeProjectKey={null}
          activeThreadKey={null}
          onToggleBot={vi.fn()}
          onOpenBot={vi.fn()}
          onOpenThread={vi.fn()}
        />
      </SidebarProvider>,
    );
    await expect.element(screen.getByRole("button", { name: "New bot" })).not.toBeInTheDocument();
  });

  it("renders translated next-run and meter copy in non-English locales", async () => {
    setup();
    await page.viewport(1280, 800);
    seedConnectedSettings(ENV_LOCAL, {
      [BOT_DIGEST]: {
        bot: {
          limits: { mode: "runs_and_tokens", runsPerDay: 10, tokensPerDay: 200_000 },
        },
      },
      [BOT_LIMIT]: {
        bot: {
          limits: { mode: "none" },
        },
      },
    });

    const registry = AtomRegistry.make();
    using _registry = { [Symbol.dispose]: () => registry.dispose() };
    registry.set(
      getScheduledTasksAtom(ENV_LOCAL),
      AsyncResult.success({
        tasks: [makeTask("soon", BOT_DIGEST, "2026-12-05T16:00:00.000Z")],
      }),
    );
    registry.set(
      getBotUsageAtom(ENV_LOCAL, BOT_DIGEST),
      AsyncResult.success({
        projectId: BOT_DIGEST,
        limits: { mode: "runs_and_tokens", runsPerDay: 10, tokensPerDay: 200_000 },
        usage: { runs: 3, tokens: 12_000, dayStartAt: "2026-12-05T00:00:00.000Z" },
      }),
    );

    const bots = [
      makeBotEntry({ environmentId: ENV_LOCAL, projectId: BOT_DIGEST, name: "PR Digest" }),
      makeBotEntry({ environmentId: ENV_LOCAL, projectId: BOT_LIMIT, name: "Issue Watcher" }),
    ];

    await using screen = await render(
      <RegistryContext.Provider value={registry}>
        <SidebarProvider>
          <BotsSidebarSection
            bots={bots}
            expandedByProjectKey={{}}
            activeProjectKey={null}
            activeThreadKey={null}
            onToggleBot={vi.fn()}
            onOpenBot={vi.fn()}
            onOpenThread={vi.fn()}
          />
        </SidebarProvider>
      </RegistryContext.Provider>,
      { locale: "de" },
    );

    await expect.element(screen.getByText("Nächste Ausführung in 2 Std.")).toBeVisible();
    await expect.element(screen.getByText("3 / 10 Ausführungen")).toBeVisible();
    await expect.element(screen.getByText("12k / 200k Tokens")).toBeVisible();
    await expect.element(screen.getByText("Kein Zeitplan")).toBeVisible();
  });
});
