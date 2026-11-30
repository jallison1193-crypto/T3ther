import {
  type BotRecord,
  type CommandId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import { describe, expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import { idleThreadProjection, liveThreadShell } from "../mcp/McpToolAccess.testkit.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as BotDailySummary from "./BotDailySummary.ts";
import { BotService } from "./BotService.ts";
import { queryBotDailyUsage } from "./botUsage.ts";

const BOT_ID = ProjectId.make("project:bot");
const OTHER_ID = ProjectId.make("project:other");
const MODEL = { instanceId: ProviderInstanceId.make("claudeAgent"), model: "claude-haiku-4-5" };
const NY = DateTime.zoneMakeNamedUnsafe("America/New_York");
const at = (iso: string) => DateTime.setZone(DateTime.makeUnsafe(iso), NY);
const NOW = at("2026-11-30T13:00:00Z");
const RECENT = "2026-11-30T02:00:00.000Z";

const ENABLED = { enabled: true, timeOfDay: "08:00" };

const botRecord = (dailySummary: BotRecord["dailySummary"]): BotRecord => ({
  projectId: BOT_ID,
  name: "Inbox Bot",
  goal: "Keep the inbox tidy",
  modelSelection: MODEL,
  paused: false,
  ...(dailySummary === undefined ? {} : { dailySummary }),
  workspaceRoot: "/tmp/bots/inbox",
  createdAt: RECENT,
  updatedAt: RECENT,
});

const makeHarness = Effect.fn("BotDailySummaryTest.makeHarness")(function* (options?: {
  readonly bot?: BotRecord;
  readonly botsEnabled?: boolean;
  readonly blockReason?: string;
}) {
  const launches: Array<ThreadLaunchService.ThreadLaunchInput> = [];
  const receipts = new Set<CommandId>();
  const bot = options?.bot ?? botRecord(ENABLED);
  const deps = Layer.mergeAll(
    SqlitePersistence.layerMemory,
    ServerSettings.layerTest({
      botsEnabled: options?.botsEnabled ?? true,
      defaultModelSelection: MODEL,
      projectSettingsOverrides:
        bot.dailySummary === undefined
          ? {}
          : { [bot.projectId]: { bot: { dailySummary: bot.dailySummary } } },
    }),
    Layer.mock(BotService)({
      list: () => Effect.succeed([bot]),
      triggerBlock: () => Effect.succeed(options?.blockReason),
    }),
    Layer.mock(ThreadLaunchService.ThreadLaunchService)({
      launch: (input) =>
        Effect.sync(() => {
          launches.push(input);
          receipts.add(input.commandId);
          const threadId = ThreadId.make(`thread:summary-${launches.length}`);
          return {
            threadId,
            projection: idleThreadProjection(liveThreadShell(threadId)),
            resumed: false,
          };
        }),
    }),
    Layer.mock(ThreadManagementService)({
      hasReceipt: (commandId) => Effect.sync(() => receipts.has(commandId)),
    }),
  );
  const context = yield* Layer.build(BotDailySummary.layer.pipe(Layer.provideMerge(deps)));
  const service = yield* BotDailySummary.BotDailySummary.pipe(Effect.provide(context));
  const sql = yield* SqlClient.SqlClient.pipe(Effect.provide(context));
  return { service, sql, launches, receipts };
});

const seedThread = (
  sql: SqlClient.SqlClient,
  input: {
    readonly id: string;
    readonly projectId?: ProjectId;
    readonly title?: string;
    readonly createdAt?: string;
    readonly updatedAt?: string;
    readonly deletedAt?: string | null;
    readonly lineage?: string;
    readonly runStatus?: string | null;
    readonly assistantText?: string | null;
  },
) =>
  Effect.gen(function* () {
    const createdAt = input.createdAt ?? RECENT;
    yield* sql`
      INSERT INTO orchestration_v2_projection_threads (
        thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
        active_provider_thread_id, created_at, updated_at, archived_at, deleted_at, payload_json
      ) VALUES (
        ${input.id}, ${input.projectId ?? BOT_ID}, ${input.title ?? input.id}, 'claudeAgent',
        'approval-required', 'default', NULL, ${createdAt}, ${input.updatedAt ?? createdAt}, NULL,
        ${input.deletedAt ?? null}, ${input.lineage ?? "{}"}
      )
    `;
    if (input.runStatus !== null) {
      yield* sql`
        INSERT INTO orchestration_v2_projection_runs (
          run_id, thread_id, ordinal, provider, provider_thread_id, status, requested_at, completed_at, payload_json
        ) VALUES (
          ${`run:${input.id}`}, ${input.id}, 1, 'claudeAgent', NULL, ${input.runStatus ?? "completed"},
          ${createdAt}, NULL, '{}'
        )
      `;
    }
    if (input.assistantText !== null && input.assistantText !== undefined) {
      yield* sql`
        INSERT INTO orchestration_v2_projection_messages (
          message_id, thread_id, run_id, node_id, role, streaming, created_at, updated_at, payload_json
        ) VALUES (
          ${`message:${input.id}`}, ${input.id}, ${`run:${input.id}`}, NULL, 'assistant', 0,
          ${createdAt}, ${createdAt}, ${JSON.stringify({ text: input.assistantText })}
        )
      `;
    }
  });

const seedSummaryThread = (sql: SqlClient.SqlClient, createdAt: string, date: string) =>
  Effect.gen(function* () {
    yield* seedThread(sql, {
      id: `thread:summary-${date}`,
      title: "Daily summary",
      createdAt,
      runStatus: "completed",
    });
    yield* sql`
      INSERT INTO orchestration_v2_projection_messages (
        message_id, thread_id, run_id, node_id, role, streaming, created_at, updated_at, payload_json
      ) VALUES (
        ${`bot-summary:${BOT_ID}:${date}`}, ${`thread:summary-${date}`}, NULL, NULL, 'user', 0,
        ${createdAt}, ${createdAt}, '{"text":"prompt"}'
      )
    `;
    yield* sql`
      INSERT INTO orchestration_v2_projection_provider_turns (
        provider_turn_id, thread_id, provider_thread_id, node_id, run_attempt_id, ordinal, status, started_at, completed_at, payload_json
      ) VALUES (
        ${`pt:summary-${date}`}, ${`thread:summary-${date}`}, 'pth:summary', 'node:summary', 'att:summary', 1, 'completed',
        ${createdAt}, ${createdAt}, '{"turnTokenUsage":{"inputTokens":300,"outputTokens":100}}'
      )
    `;
  });

describe("BotDailySummary", () => {
  it.effect("reads the runs, waiting requests and usage that belong to this bot's window", () =>
    Effect.gen(function* () {
      const { sql } = yield* makeHarness();
      yield* seedThread(sql, {
        id: "thread:done",
        title: "Sort mail",
        createdAt: "2026-11-30T03:00:00.000Z",
        runStatus: "completed",
        assistantText: "Sorted 12 emails.",
      });
      yield* seedThread(sql, {
        id: "thread:waiting",
        title: "Book flight",
        createdAt: "2026-11-30T09:00:00.000Z",
        runStatus: "waiting",
        assistantText: null,
      });
      yield* seedThread(sql, {
        id: "thread:child",
        createdAt: RECENT,
        lineage: '{"lineage":{"parentThreadId":"thread:done"}}',
      });
      yield* seedThread(sql, { id: "thread:deleted", deletedAt: RECENT });
      yield* seedThread(sql, {
        id: "thread:old",
        createdAt: "2026-11-28T03:00:00.000Z",
      });
      yield* seedThread(sql, { id: "thread:elsewhere", projectId: OTHER_ID });
      yield* sql`
        INSERT INTO orchestration_v2_projection_runtime_requests (
          runtime_request_id, thread_id, node_id, provider_turn_id, kind, status, created_at, resolved_at, payload_json
        ) VALUES
          ('request:1', 'thread:waiting', 'node:1', NULL, 'approval', 'pending', ${RECENT}, NULL, '{}'),
          ('request:2', 'thread:waiting', 'node:2', NULL, 'approval', 'resolved', ${RECENT}, ${RECENT}, '{}'),
          ('request:3', 'thread:elsewhere', 'node:3', NULL, 'approval', 'pending', ${RECENT}, NULL, '{}')
      `;

      const facts = yield* BotDailySummary.queryDailySummaryFacts(sql, BOT_ID, NOW);

      expect(facts.runs.map((run) => [run.title, run.state, run.lastMessage])).toEqual([
        ["Book flight", "waiting on you", null],
        ["Sort mail", "finished", "Sorted 12 emails."],
      ]);
      expect(facts.omittedRuns).toBe(0);
      expect(facts.waitingOnOwner).toBe(1);
      expect(DateTime.formatIso(facts.windowStart)).toBe("2026-11-29T13:00:00.000Z");
    }).pipe(Effect.scoped),
  );

  it.effect("shows the 20 newest runs and counts the rest", () =>
    Effect.gen(function* () {
      const { sql } = yield* makeHarness();
      for (let index = 1; index <= 22; index += 1) {
        yield* seedThread(sql, {
          id: `thread:run-${index}`,
          title: `Run ${index}`,
          createdAt: `2026-11-30T05:${String(index).padStart(2, "0")}:00.000Z`,
        });
      }
      const facts = yield* BotDailySummary.queryDailySummaryFacts(sql, BOT_ID, NOW);
      expect(facts.runs).toHaveLength(20);
      expect(facts.runs[0]?.title).toBe("Run 22");
      expect(facts.omittedRuns).toBe(2);
    }).pipe(Effect.scoped),
  );

  it.effect("starts the window at the previous summary and leaves summary threads out", () =>
    Effect.gen(function* () {
      const { sql } = yield* makeHarness();
      yield* seedSummaryThread(sql, "2026-11-30T01:00:00.000Z", "2026-11-29");
      yield* seedThread(sql, { id: "thread:before", createdAt: "2026-11-29T20:00:00.000Z" });
      yield* seedThread(sql, { id: "thread:after", createdAt: "2026-11-30T06:00:00.000Z" });

      const facts = yield* BotDailySummary.queryDailySummaryFacts(sql, BOT_ID, NOW);

      expect(DateTime.formatIso(facts.windowStart)).toBe("2026-11-30T01:00:00.000Z");
      expect(facts.runs.map((run) => run.title)).toEqual(["thread:after"]);
    }).pipe(Effect.scoped),
  );

  it.effect("counts a summary's tokens but not its run toward the daily limits", () =>
    Effect.gen(function* () {
      const { sql } = yield* makeHarness();
      yield* seedSummaryThread(sql, "2026-11-30T05:00:00.000Z", "2026-11-30");
      const usage = yield* queryBotDailyUsage(sql, BOT_ID, NOW);
      expect(usage.runs).toBe(0);
      expect(usage.tokens).toBe(400);
    }).pipe(Effect.scoped),
  );

  it.effect("launches one deterministic, gated summary run per bot and day", () =>
    Effect.gen(function* () {
      const { service, sql, launches } = yield* makeHarness();
      yield* seedThread(sql, {
        id: "thread:done",
        title: "Sort mail",
        runStatus: "completed",
        assistantText: "Sorted 12 emails.",
      });

      yield* service.tick(NOW);
      yield* service.tick(at("2026-11-30T13:01:00Z"));

      expect(launches).toHaveLength(1);
      const launch = launches[0]!;
      expect(launch.commandId).toBe("bot-summary:project:bot:2026-11-30");
      expect(launch.initialMessage?.messageId).toBe("bot-summary:project:bot:2026-11-30");
      expect(launch.projectId).toBe(BOT_ID);
      expect(launch.title).toBe("Daily summary");
      expect(launch.modelSelection).toEqual(MODEL);
      expect(launch.runtimeMode).toBe("approval-required");
      expect(launch.initialMessage?.scheduledTaskId).toBeUndefined();
      expect(launch.initialMessage?.text).toContain('"Sort mail" | finished');
      expect(launch.initialMessage?.text).toContain("Sorted 12 emails.");
    }).pipe(Effect.scoped),
  );

  it.effect("sends again the next day", () =>
    Effect.gen(function* () {
      const { service, sql, launches } = yield* makeHarness();
      yield* seedThread(sql, { id: "thread:one", createdAt: RECENT });
      yield* service.tick(NOW);
      yield* seedThread(sql, { id: "thread:two", createdAt: "2026-12-01T05:00:00.000Z" });
      yield* service.tick(at("2026-12-01T13:00:00Z"));

      expect(launches.map((launch) => launch.commandId)).toEqual([
        "bot-summary:project:bot:2026-11-30",
        "bot-summary:project:bot:2026-12-01",
      ]);
    }).pipe(Effect.scoped),
  );

  it.effect("does nothing when the bot has no summary, it is not due, or bots are off", () =>
    Effect.gen(function* () {
      const off = yield* makeHarness({ bot: botRecord({ enabled: false, timeOfDay: "08:00" }) });
      yield* seedThread(off.sql, { id: "thread:one" });
      yield* off.service.tick(NOW);
      expect(off.launches).toEqual([]);

      const unset = yield* makeHarness({ bot: botRecord(undefined) });
      yield* seedThread(unset.sql, { id: "thread:one" });
      yield* unset.service.tick(NOW);
      expect(unset.launches).toEqual([]);

      const early = yield* makeHarness();
      yield* seedThread(early.sql, { id: "thread:one" });
      yield* early.service.tick(at("2026-11-30T12:59:00Z"));
      yield* early.service.tick(at("2026-11-30T19:00:00Z"));
      expect(early.launches).toEqual([]);

      const botsOff = yield* makeHarness({ botsEnabled: false });
      yield* seedThread(botsOff.sql, { id: "thread:one" });
      yield* botsOff.service.tick(NOW);
      expect(botsOff.launches).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect("skips a bot that the trigger gate blocks", () =>
    Effect.gen(function* () {
      const blocked = yield* makeHarness({ blockReason: "This bot is paused" });
      yield* seedThread(blocked.sql, { id: "thread:one" });
      yield* blocked.service.tick(NOW);
      expect(blocked.launches).toEqual([]);
    }).pipe(Effect.scoped),
  );

  it.effect("sends nothing on a quiet day, and decides a day only once", () =>
    Effect.gen(function* () {
      const { service, sql, launches } = yield* makeHarness();
      yield* service.tick(NOW);
      expect(launches).toEqual([]);

      yield* seedThread(sql, { id: "thread:late", createdAt: "2026-11-30T13:30:00.000Z" });
      yield* service.tick(at("2026-11-30T14:00:00Z"));
      expect(launches).toEqual([]);

      yield* service.tick(at("2026-12-01T13:00:00Z"));
      expect(launches).toHaveLength(1);
    }).pipe(Effect.scoped),
  );

  it.effect("sends when only something waits on the owner", () =>
    Effect.gen(function* () {
      const { service, sql, launches } = yield* makeHarness();
      yield* seedThread(sql, {
        id: "thread:stale",
        createdAt: "2026-11-20T00:00:00.000Z",
        updatedAt: "2026-11-20T00:00:00.000Z",
        runStatus: "waiting",
      });
      yield* sql`
        INSERT INTO orchestration_v2_projection_runtime_requests (
          runtime_request_id, thread_id, node_id, provider_turn_id, kind, status, created_at, resolved_at, payload_json
        ) VALUES ('request:1', 'thread:stale', 'node:1', NULL, 'approval', 'pending', ${RECENT}, NULL, '{}')
      `;
      yield* service.tick(NOW);
      expect(launches).toHaveLength(1);
      expect(launches[0]?.initialMessage?.text).toContain("Waiting on your owner: 1 approvals");
      expect(launches[0]?.initialMessage?.text).toContain("Runs: none in this period");
    }).pipe(Effect.scoped),
  );
});
