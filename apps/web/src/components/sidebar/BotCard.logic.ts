import type {
  BotDailyUsage,
  EnvironmentId,
  ProjectId,
  ResolvedBotLimits,
  ScheduledTask,
} from "@t3tools/contracts";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import { getLocale, mSource as m, msg, part, plural } from "gt-react";

import { formatBotTokenCount } from "~/bots/bots.logic";
import type { MessageResolver } from "~/i18n/messages";
import { getFormattingLocale } from "~/i18n/runtime";
import { resolveHour12 } from "~/timestampFormat";

export type BotScheduledTaskInput = Pick<ScheduledTask, "projectId" | "enabled" | "nextRunAt">;

const MINUTE_MS = 60_000;
const DAY_MS = 86_400_000;

export function collectConnectedBotEnvironmentIds(
  bots: ReadonlyArray<{ readonly environmentId: EnvironmentId }>,
  isConnected: (environmentId: EnvironmentId) => boolean,
): ReadonlyArray<EnvironmentId> {
  const seen = new Set<EnvironmentId>();
  const connected: EnvironmentId[] = [];
  for (const bot of bots) {
    if (seen.has(bot.environmentId)) continue;
    seen.add(bot.environmentId);
    if (isConnected(bot.environmentId)) {
      connected.push(bot.environmentId);
    }
  }
  return connected.toSorted((left, right) => (left < right ? -1 : left > right ? 1 : 0));
}

export function pickBotNextRunAt(
  tasks: ReadonlyArray<BotScheduledTaskInput> | null | undefined,
  projectId: ProjectId,
): string | null {
  if (tasks == null) return null;
  let earliestIso: string | null = null;
  let earliestMs = Number.POSITIVE_INFINITY;
  for (const task of tasks) {
    if (task.projectId !== projectId || !task.enabled || task.nextRunAt === null) continue;
    const ms = Date.parse(task.nextRunAt);
    if (Number.isNaN(ms) || ms >= earliestMs) continue;
    earliestMs = ms;
    earliestIso = task.nextRunAt;
  }
  return earliestIso;
}

function calendarDayInZone(
  date: Date,
  timeZone: string | undefined,
): { readonly year: number; readonly index: number } {
  if (!timeZone) {
    const year = date.getFullYear();
    return { year, index: Date.UTC(year, date.getMonth(), date.getDate()) / DAY_MS };
  }
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone,
    year: "numeric",
    month: "numeric",
    day: "numeric",
  }).formatToParts(date);
  const read = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((entry) => entry.type === type)?.value);
  const year = read("year");
  return { year, index: Date.UTC(year, read("month") - 1, read("day")) / DAY_MS };
}

function formatBotClockTime(
  date: Date,
  timestampFormat: TimestampFormat,
  locale: string,
  timeZone: string | undefined,
): string {
  const hour12 = resolveHour12(timestampFormat);
  const clockOptions: Intl.DateTimeFormatOptions = hour12
    ? { hour: "numeric", minute: "2-digit", hour12: true }
    : { hour: "numeric", minute: "2-digit", hourCycle: "h23" };
  return new Intl.DateTimeFormat(locale, {
    ...clockOptions,
    ...(timeZone ? { timeZone } : {}),
  }).format(date);
}

export function formatBotNextRunLabel(input: {
  readonly paused: boolean;
  readonly tasksLoaded: boolean;
  readonly nextRunAt: string | null;
  readonly nowMs: number;
  readonly timestampFormat: TimestampFormat;
  readonly locale?: string | undefined;
  readonly timeZone?: string | undefined;
  readonly resolve?: MessageResolver | undefined;
}): string | null {
  if (input.paused || !input.tasksLoaded) return null;
  const resolve = input.resolve ?? m;
  if (input.nextRunAt === null) return resolve(msg("No schedule"));

  const targetMs = Date.parse(input.nextRunAt);
  if (Number.isNaN(targetMs)) return resolve(msg("No schedule"));

  const diffMs = targetMs - input.nowMs;
  if (diffMs <= 0) return resolve(msg("Next run soon"));
  if (diffMs < MINUTE_MS) return resolve(msg("Next run in under a minute"));

  const minutes = Math.ceil(diffMs / MINUTE_MS);
  if (minutes < 60) return resolve(msg`Next run in ${{ minutes }}m`);

  const hours = Math.round(minutes / 60);
  if (hours < 24) return resolve(msg`Next run in ${{ hours }}h`);

  const locale = input.locale ?? getFormattingLocale() ?? getLocale();
  const target = new Date(targetMs);
  const now = new Date(input.nowMs);
  const time = formatBotClockTime(target, input.timestampFormat, locale, input.timeZone);
  const today = calendarDayInZone(now, input.timeZone);
  const targetDay = calendarDayInZone(target, input.timeZone);
  const dayDiff = targetDay.index - today.index;

  let when: string;
  if (dayDiff <= 0) {
    when = time;
  } else if (dayDiff < 7) {
    const weekday = new Intl.DateTimeFormat(locale, {
      weekday: "short",
      ...(input.timeZone ? { timeZone: input.timeZone } : {}),
    }).format(target);
    when = `${weekday} ${time}`;
  } else {
    const datePart = new Intl.DateTimeFormat(locale, {
      month: "short",
      day: "numeric",
      ...(targetDay.year !== today.year ? { year: "numeric" } : {}),
      ...(input.timeZone ? { timeZone: input.timeZone } : {}),
    }).format(target);
    when = `${datePart} ${time}`;
  }

  return resolve(msg`Next run ${{ when }}`);
}

export function clampMeterFraction(used: number, limit: number): number {
  if (!Number.isFinite(used) || !Number.isFinite(limit) || limit <= 0) return 0;
  return Math.min(1, Math.max(0, used / limit));
}

export interface BotUsageMeter {
  readonly kind: "runs" | "tokens";
  readonly used: number;
  readonly limit: number | null;
  readonly fraction: number | null;
  readonly percent: number | null;
  readonly atLimit: boolean;
  readonly label: string;
}

export interface BotUsageMeters {
  readonly runs: BotUsageMeter;
  readonly tokens: BotUsageMeter;
}

export function buildBotUsageMeters(
  usage: Pick<BotDailyUsage, "runs" | "tokens"> | null | undefined,
  limits: ResolvedBotLimits,
  resolve: MessageResolver = m,
): BotUsageMeters | null {
  if (usage == null) return null;
  const runsUsed = Math.max(0, Math.trunc(usage.runs));
  const tokensUsed = Math.max(0, Math.trunc(usage.tokens));
  const tokensText = formatBotTokenCount(tokensUsed);

  const runsLimit = limits.mode === "none" ? null : limits.runsPerDay;
  const runsFraction = runsLimit === null ? null : clampMeterFraction(runsUsed, runsLimit);
  const runsMeter: BotUsageMeter = {
    kind: "runs",
    used: runsUsed,
    limit: runsLimit,
    fraction: runsFraction,
    percent: runsFraction === null ? null : Math.round(runsFraction * 1000) / 10,
    atLimit: runsLimit !== null && runsLimit > 0 && runsUsed >= runsLimit,
    label:
      runsLimit !== null
        ? resolve(
            msg`${plural(
              { count: runsLimit },
              {
                one: part`${{ used: runsUsed }} / ${{ limit: runsLimit }} run`,
                other: part`${{ used: runsUsed }} / ${{ limit: runsLimit }} runs`,
              },
            )}`,
          )
        : resolve(
            msg`${plural(
              { count: runsUsed },
              {
                one: part`${{ count: runsUsed }} run`,
                other: part`${{ count: runsUsed }} runs`,
              },
            )}`,
          ),
  };

  const tokensLimit = limits.mode === "runs_and_tokens" ? limits.tokensPerDay : null;
  const tokensFraction = tokensLimit === null ? null : clampMeterFraction(tokensUsed, tokensLimit);
  const tokensLimitText = tokensLimit === null ? null : formatBotTokenCount(tokensLimit);
  const tokensMeter: BotUsageMeter = {
    kind: "tokens",
    used: tokensUsed,
    limit: tokensLimit,
    fraction: tokensFraction,
    percent: tokensFraction === null ? null : Math.round(tokensFraction * 1000) / 10,
    atLimit: tokensLimit !== null && tokensLimit > 0 && tokensUsed >= tokensLimit,
    label:
      tokensLimit !== null && tokensLimitText !== null
        ? resolve(
            msg`${plural(
              { count: tokensLimit },
              {
                one: part`${{ used: tokensText }} / ${{ limit: tokensLimitText }} token`,
                other: part`${{ used: tokensText }} / ${{ limit: tokensLimitText }} tokens`,
              },
            )}`,
          )
        : resolve(
            msg`${plural(
              { count: tokensUsed },
              {
                one: part`${{ tokens: tokensText }} token`,
                other: part`${{ tokens: tokensText }} tokens`,
              },
            )}`,
          ),
  };

  return { runs: runsMeter, tokens: tokensMeter };
}
