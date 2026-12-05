import { EnvironmentId, ProjectId, type ResolvedBotLimits } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  buildBotUsageMeters,
  clampMeterFraction,
  collectConnectedBotEnvironmentIds,
  formatBotNextRunLabel,
  pickBotNextRunAt,
  type BotScheduledTaskInput,
} from "./BotCard.logic";

const ENV_A = EnvironmentId.make("env-a");
const ENV_B = EnvironmentId.make("env-b");
const ENV_OFFLINE = EnvironmentId.make("env-offline");
const BOT_A = ProjectId.make("bot-a");
const BOT_B = ProjectId.make("bot-b");

describe("BotCard.logic", () => {
  it("deduplicates and stably sorts connected bot environments", () => {
    const connected = new Set<EnvironmentId>([ENV_A, ENV_B]);
    expect(
      collectConnectedBotEnvironmentIds(
        [
          { environmentId: ENV_B },
          { environmentId: ENV_OFFLINE },
          { environmentId: ENV_A },
          { environmentId: ENV_B },
        ],
        (id) => connected.has(id),
      ),
    ).toEqual([ENV_A, ENV_B]);
    expect(collectConnectedBotEnvironmentIds([], () => true)).toEqual([]);
  });

  it("picks the earliest enabled scheduled nextRunAt for the given bot", () => {
    const tasks: ReadonlyArray<BotScheduledTaskInput> = [
      { projectId: BOT_B, enabled: true, nextRunAt: "2026-12-05T13:00:00.000Z" },
      { projectId: BOT_A, enabled: false, nextRunAt: "2026-12-05T13:30:00.000Z" },
      { projectId: BOT_A, enabled: true, nextRunAt: null },
      { projectId: BOT_A, enabled: true, nextRunAt: "not-a-date" },
      { projectId: BOT_A, enabled: true, nextRunAt: "2026-12-06T09:00:00.000Z" },
      { projectId: BOT_A, enabled: true, nextRunAt: "2026-12-05T15:00:00.000Z" },
    ];

    expect(pickBotNextRunAt(tasks, BOT_A)).toBe("2026-12-05T15:00:00.000Z");
    expect(pickBotNextRunAt(tasks, BOT_B)).toBe("2026-12-05T13:00:00.000Z");
    expect(pickBotNextRunAt(tasks, ProjectId.make("bot-c"))).toBeNull();
    expect(pickBotNextRunAt(null, BOT_A)).toBeNull();
  });

  it("formats next run labels for relative, weekday, far future, unscheduled, loading, and paused states", () => {
    // Saturday 2026-12-05 14:00 UTC
    const nowMs = Date.parse("2026-12-05T14:00:00.000Z");
    const base = {
      paused: false,
      tasksLoaded: true,
      nowMs,
      timestampFormat: "24-hour" as const,
      locale: "en-US",
      timeZone: "UTC",
    };

    expect(
      formatBotNextRunLabel({ ...base, paused: true, nextRunAt: "2026-12-05T16:00:00.000Z" }),
    ).toBeNull();
    expect(formatBotNextRunLabel({ ...base, tasksLoaded: false, nextRunAt: null })).toBeNull();
    expect(formatBotNextRunLabel({ ...base, nextRunAt: null })).toBe("No schedule");
    expect(formatBotNextRunLabel({ ...base, nextRunAt: "invalid" })).toBe("No schedule");
    expect(formatBotNextRunLabel({ ...base, nextRunAt: "2026-12-05T13:59:00.000Z" })).toBe(
      "Next run soon",
    );
    expect(formatBotNextRunLabel({ ...base, nextRunAt: "2026-12-05T14:00:30.000Z" })).toBe(
      "Next run in under a minute",
    );
    expect(formatBotNextRunLabel({ ...base, nextRunAt: "2026-12-05T14:15:00.000Z" })).toBe(
      "Next run in 15m",
    );
    expect(formatBotNextRunLabel({ ...base, nextRunAt: "2026-12-05T14:59:30.000Z" })).toBe(
      "Next run in 1h",
    );
    expect(formatBotNextRunLabel({ ...base, nextRunAt: "2026-12-05T16:00:00.000Z" })).toBe(
      "Next run in 2h",
    );
    expect(formatBotNextRunLabel({ ...base, nextRunAt: "2026-12-07T09:00:00.000Z" })).toBe(
      "Next run Mon 09:00",
    );
    expect(
      formatBotNextRunLabel({
        ...base,
        timestampFormat: "12-hour",
        nextRunAt: "2026-12-07T09:00:00.000Z",
      }),
    ).toBe("Next run Mon 9:00 AM");
    expect(formatBotNextRunLabel({ ...base, nextRunAt: "2026-12-15T09:00:00.000Z" })).toBe(
      "Next run Dec 15 09:00",
    );
    expect(formatBotNextRunLabel({ ...base, nextRunAt: "2027-01-05T09:00:00.000Z" })).toBe(
      "Next run Jan 5, 2027 09:00",
    );
  });

  it("clamps meter fractions and builds runs/tokens meters across all limit modes", () => {
    expect(clampMeterFraction(-2, 10)).toBe(0);
    expect(clampMeterFraction(3, 10)).toBe(0.3);
    expect(clampMeterFraction(15, 10)).toBe(1);
    expect(clampMeterFraction(5, 0)).toBe(0);
    expect(clampMeterFraction(Number.NaN, 10)).toBe(0);

    const bothLimits: ResolvedBotLimits = {
      mode: "runs_and_tokens",
      runsPerDay: 10,
      tokensPerDay: 200_000,
    };
    expect(buildBotUsageMeters(null, bothLimits)).toBeNull();

    expect(buildBotUsageMeters({ runs: 3, tokens: 12_000 }, bothLimits)).toEqual({
      runs: {
        kind: "runs",
        used: 3,
        limit: 10,
        fraction: 0.3,
        percent: 30,
        atLimit: false,
        label: "3 / 10 runs",
      },
      tokens: {
        kind: "tokens",
        used: 12_000,
        limit: 200_000,
        fraction: 0.06,
        percent: 6,
        atLimit: false,
        label: "12k / 200k tokens",
      },
    });

    // At-limit and over-limit clamp to 100% and flag atLimit.
    expect(buildBotUsageMeters({ runs: 12, tokens: 200_000 }, bothLimits)).toMatchObject({
      runs: { fraction: 1, percent: 100, atLimit: true, label: "12 / 10 runs" },
      tokens: { fraction: 1, percent: 100, atLimit: true, label: "200k / 200k tokens" },
    });

    // runs_only: runs gets a bar, tokens shows count with no bar.
    expect(
      buildBotUsageMeters(
        { runs: 1, tokens: 12_000 },
        { mode: "runs_only", runsPerDay: 1, tokensPerDay: 200_000 },
      ),
    ).toEqual({
      runs: {
        kind: "runs",
        used: 1,
        limit: 1,
        fraction: 1,
        percent: 100,
        atLimit: true,
        label: "1 / 1 run",
      },
      tokens: {
        kind: "tokens",
        used: 12_000,
        limit: null,
        fraction: null,
        percent: null,
        atLimit: false,
        label: "12k tokens",
      },
    });

    // none: neither runs nor tokens shows a bar.
    expect(
      buildBotUsageMeters(
        { runs: 1, tokens: 1 },
        { mode: "none", runsPerDay: 10, tokensPerDay: 200_000 },
      ),
    ).toEqual({
      runs: {
        kind: "runs",
        used: 1,
        limit: null,
        fraction: null,
        percent: null,
        atLimit: false,
        label: "1 run",
      },
      tokens: {
        kind: "tokens",
        used: 1,
        limit: null,
        fraction: null,
        percent: null,
        atLimit: false,
        label: "1 token",
      },
    });
  });
});
