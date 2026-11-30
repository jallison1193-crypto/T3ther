import { type BotRecord, type ProjectId, resolveBotDailySummary } from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Schedule from "effect/Schedule";
import type * as Scope from "effect/Scope";
import * as SqlClient from "effect/sql/SqlClient";

import { ThreadLaunchService } from "../orchestration-v2/ThreadLaunchService.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettingsService from "../serverSettings.ts";
import { BotService } from "./BotService.ts";
import { queryBotDailyUsage } from "./botUsage.ts";
import {
  DAILY_SUMMARY_ID_PREFIX,
  DAILY_SUMMARY_MAX_RUNS,
  DAILY_SUMMARY_TITLE,
  type DailySummaryFacts,
  type DailySummaryRun,
  buildDailySummaryPrompt,
  dailySummaryCommandId,
  dailySummaryDate,
  dailySummaryMessageId,
  dailySummaryRunState,
  dailySummaryWindowStart,
  hasDailySummaryNews,
  isDailySummaryDue,
  usageBeforeToday,
} from "./botDailySummary.logic.ts";

const TICK_INTERVAL = Duration.minutes(1);
const LAST_MESSAGE_SOURCE_CHARS = 2_000;

export class BotDailySummary extends Context.Service<
  BotDailySummary,
  {
    /** Sends the summary of every enabled bot that is due at `now` and has not sent today's. */
    readonly tick: (now: DateTime.Zoned) => Effect.Effect<void>;
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
  }
>()("t3/bots/BotDailySummary") {}

const SUMMARY_MESSAGE_PATTERN = `${DAILY_SUMMARY_ID_PREFIX}%`;

export const queryDailySummaryFacts = Effect.fn("BotDailySummary.queryFacts")(function* (
  sql: SqlClient.SqlClient,
  projectId: ProjectId,
  now: DateTime.Zoned,
) {
  const [previous] = yield* sql<{ readonly created_at: string | null }>`
    SELECT MAX(m.created_at) AS created_at
    FROM orchestration_v2_projection_threads t
    JOIN orchestration_v2_projection_messages m ON m.thread_id = t.thread_id
    WHERE t.project_id = ${projectId}
      AND m.message_id LIKE ${SUMMARY_MESSAGE_PATTERN}
  `.pipe(NodeSqliteClient.readOnly);
  const windowStart = dailySummaryWindowStart({
    now,
    previousSummaryAt: previous?.created_at ?? null,
  });
  const windowStartIso = DateTime.formatIso(windowStart);

  const runThreads = sql`
    FROM orchestration_v2_projection_threads t
    WHERE t.project_id = ${projectId}
      AND t.deleted_at IS NULL
      AND t.updated_at >= ${windowStartIso}
      AND json_extract(t.payload_json, '$.lineage.parentThreadId') IS NULL
      AND COALESCE(json_extract(t.payload_json, '$.lineage.sideChat'), 0) = 0
      AND NOT EXISTS (
        SELECT 1 FROM orchestration_v2_projection_messages s
        WHERE s.thread_id = t.thread_id AND s.message_id LIKE ${SUMMARY_MESSAGE_PATTERN}
      )
  `;

  const [runRows, countRows, waitingRows, usageToday, usageSinceYesterday] = yield* Effect.all(
    [
      sql<{
        readonly title: string;
        readonly created_at: string;
        readonly run_status: string | null;
        readonly last_text: string | null;
      }>`
        SELECT
          t.title,
          t.created_at,
          (
            SELECT r.status FROM orchestration_v2_projection_runs r
            WHERE r.thread_id = t.thread_id
            ORDER BY r.ordinal DESC LIMIT 1
          ) AS run_status,
          (
            SELECT substr(json_extract(m.payload_json, '$.text'), 1, ${LAST_MESSAGE_SOURCE_CHARS})
            FROM orchestration_v2_projection_messages m
            WHERE m.thread_id = t.thread_id AND m.role = 'assistant'
            ORDER BY m.created_at DESC, m.message_id DESC LIMIT 1
          ) AS last_text
        ${runThreads}
        ORDER BY t.created_at DESC
        LIMIT ${DAILY_SUMMARY_MAX_RUNS}
      `.pipe(NodeSqliteClient.readOnly),
      sql<{ readonly run_count: number }>`
        SELECT COUNT(*) AS run_count ${runThreads}
      `.pipe(NodeSqliteClient.readOnly),
      sql<{ readonly waiting_count: number }>`
        SELECT COUNT(*) AS waiting_count
        FROM orchestration_v2_projection_runtime_requests q
        JOIN orchestration_v2_projection_threads t ON t.thread_id = q.thread_id
        WHERE t.project_id = ${projectId}
          AND t.deleted_at IS NULL
          AND t.archived_at IS NULL
          AND q.status = 'pending'
      `.pipe(NodeSqliteClient.readOnly),
      queryBotDailyUsage(sql, projectId, now),
      queryBotDailyUsage(sql, projectId, DateTime.subtract(now, { days: 1 })),
    ],
    { concurrency: "unbounded" },
  );

  const runs = runRows.map((row): DailySummaryRun => ({
    title: row.title,
    state: dailySummaryRunState(row.run_status),
    startedAt: Option.getOrElse(DateTime.make(row.created_at), () => windowStart),
    lastMessage: row.last_text,
  }));
  const totalRuns = Math.trunc(Number(countRows[0]?.run_count ?? 0));
  return {
    windowStart,
    runs,
    omittedRuns: Math.max(0, totalRuns - runs.length),
    waitingOnOwner: Math.trunc(Number(waitingRows[0]?.waiting_count ?? 0)),
    usageToday,
    usageYesterday: usageBeforeToday(usageSinceYesterday, usageToday),
  } satisfies DailySummaryFacts;
});

const make = Effect.gen(function* () {
  const bots = yield* BotService;
  const serverSettings = yield* ServerSettingsService.ServerSettingsService;
  const threadLaunch = yield* ThreadLaunchService;
  const threads = yield* ThreadManagementService;
  const sql = yield* SqlClient.SqlClient;
  const localNow = DateTime.withCurrentZoneLocal(DateTime.nowInCurrentZone);
  // A day with nothing to report is decided once; later ticks of that day's window skip it.
  const decidedToSkip = yield* Ref.make<ReadonlySet<string>>(new Set());

  const summarize = Effect.fn("BotDailySummary.summarize")(function* (
    bot: BotRecord,
    now: DateTime.Zoned,
  ) {
    const projectId = bot.projectId;
    const date = dailySummaryDate(now);
    const key = `${projectId}:${date}`;
    if ((yield* Ref.get(decidedToSkip)).has(key)) return;
    const commandId = dailySummaryCommandId(projectId, date);
    if (yield* threads.hasReceipt(commandId)) return;

    const blocked = yield* bots.triggerBlock(projectId);
    if (blocked !== undefined) {
      yield* Effect.logDebug("bot daily summary blocked", { projectId, reason: blocked });
      return;
    }
    const settings = yield* serverSettings.getSettings;
    const modelSelection =
      settings.projectSettingsOverrides[projectId]?.defaultModelSelection ??
      settings.defaultModelSelection;
    if (modelSelection === undefined || modelSelection === null) {
      yield* Effect.logDebug("bot daily summary skipped, no model", { projectId });
      return;
    }

    const facts = yield* queryDailySummaryFacts(sql, projectId, now);
    if (!hasDailySummaryNews(facts)) {
      yield* Ref.update(decidedToSkip, (keys) => new Set(keys).add(key));
      yield* Effect.logDebug("bot daily summary skipped, nothing to report", { projectId });
      return;
    }

    yield* threadLaunch.launch({
      commandId,
      projectId,
      title: DAILY_SUMMARY_TITLE,
      modelSelection,
      // The bot gate holds every bot thread here; storing it also fits any managed ceiling.
      runtimeMode: "approval-required",
      interactionMode: "default",
      workspaceStrategy: { type: "root" },
      initialMessage: {
        messageId: dailySummaryMessageId(projectId, date),
        text: buildDailySummaryPrompt({ now, facts }),
        attachments: [],
      },
      createdBy: "agent",
      creationSource: "server",
    });
    yield* Effect.logInfo("bot daily summary started", { projectId, date });
  });

  const tick: BotDailySummary["Service"]["tick"] = Effect.fn("BotDailySummary.tick")(
    function* (now) {
      const settings = yield* serverSettings.getSettings;
      if (!settings.botsEnabled) return;
      const anyEnabled = Object.values(settings.projectSettingsOverrides).some(
        (overrides) => overrides?.bot?.dailySummary?.enabled === true,
      );
      if (!anyEnabled) return;
      const date = dailySummaryDate(now);
      yield* Ref.update(
        decidedToSkip,
        (keys) => new Set([...keys].filter((key) => key.endsWith(`:${date}`))),
      );
      const due = (yield* bots.list()).filter((bot) => {
        const summary = resolveBotDailySummary(bot);
        return summary.enabled && isDailySummaryDue({ now, timeOfDay: summary.timeOfDay });
      });
      yield* Effect.forEach(
        due,
        (bot) =>
          summarize(bot, now).pipe(
            Effect.catchCause((cause) =>
              Effect.logWarning("bot daily summary failed", { projectId: bot.projectId, cause }),
            ),
          ),
        { discard: true },
      );
    },
    Effect.catchCause((cause) => Effect.logWarning("bot daily summary tick failed", { cause })),
  );

  const start: BotDailySummary["Service"]["start"] = Effect.fn("BotDailySummary.start")(
    function* () {
      yield* forkParked(
        localNow.pipe(
          Effect.flatMap(tick),
          Effect.repeat(Schedule.spaced(TICK_INTERVAL)),
          Effect.asVoid,
        ),
      );
    },
  );

  return { tick, start } satisfies BotDailySummary["Service"];
});

export const layer = Layer.effect(BotDailySummary, make);
