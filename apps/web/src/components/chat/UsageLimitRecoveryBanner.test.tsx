import { RunId } from "@t3tools/contracts";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import { describe, expect, it, vi } from "vite-plus/test";

import { formatUsageLimitReset, usageLimitRecoveryBannerItem } from "./UsageLimitRecoveryBanner";

const stoppedAt = new Date(2026, 9, 20, 12, 0);

function resetLabel(
  resetAt: Date | null,
  timestampFormat: TimestampFormat,
  now: Date,
  resetPassed = false,
) {
  return formatUsageLimitReset(
    resetAt?.toISOString() ?? null,
    timestampFormat,
    now.getTime(),
    resetPassed,
  );
}

describe("formatUsageLimitReset", () => {
  const resetAt = new Date(2026, 9, 20, 15, 0);
  it.each([
    { format: "12-hour", time: "3:00 PM" },
    { format: "24-hour", time: "15:00" },
  ] satisfies Array<{ format: TimestampFormat; time: string }>)(
    "shows relative and local time with the $format setting",
    ({ format, time }) => {
      expect(resetLabel(resetAt, format, stoppedAt)).toBe(`Resets in 3h 0m · ${time}`);
    },
  );

  it("shows the local day for tomorrow's reset", () => {
    expect(resetLabel(new Date(2026, 9, 21, 12, 0), "24-hour", stoppedAt)).toBe(
      "Resets in 1d 0h · tomorrow at 12:00",
    );
  });

  it("keeps a passed reset visible in past tense", () => {
    expect(resetLabel(resetAt, "24-hour", new Date(2026, 9, 20, 15, 14), true)).toBe("Reset 15:00");
  });

  it("reports an unknown reset", () => {
    expect(resetLabel(null, "24-hour", stoppedAt)).toBe("Reset time unknown");
  });
});

describe("usageLimitRecoveryBannerItem", () => {
  it("keeps Resumes copy until a later snooze wake time, then falls back to Reset", () => {
    const resetAt = new Date(2026, 9, 20, 15, 0);
    const snoozedUntil = new Date(2026, 9, 20, 16, 0);
    const runId = RunId.make("run-1");
    const makeScheduled = () =>
      usageLimitRecoveryBannerItem({
        runId,
        errorCode: null,
        isRetry: false,
        providerName: "Codex",
        resetAt: resetAt.toISOString(),
        stoppedAt: stoppedAt.toISOString(),
        settled: false,
        requestPending: false,
        snoozedUntil: snoozedUntil.toISOString(),
        recovery: {
          runId,
          resetAt: resetAt.toISOString(),
          autoResume: true,
        },
        timestampFormat: "24-hour",
        onChange: vi.fn(),
        onRetry: vi.fn(),
        onSwitchModel: vi.fn(),
      });
    {
      using _between = vi
        .spyOn(Date, "now")
        .mockReturnValue(new Date(2026, 9, 20, 15, 14).getTime());
      expect(makeScheduled().description).toBe("Resumes 16:00");
    }
    {
      using _afterSnooze = vi
        .spyOn(Date, "now")
        .mockReturnValue(new Date(2026, 9, 20, 16, 5).getTime());
      expect(makeScheduled().description).toBeUndefined();
    }
  });
});
