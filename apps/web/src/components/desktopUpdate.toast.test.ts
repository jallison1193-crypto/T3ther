import type { DesktopUpdateCheckResult, DesktopUpdateState } from "@t3tools/contracts";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { checkForDesktopUpdate } from "./desktopUpdate.toast";
import { toastManager } from "./ui/toast";

const upToDate: DesktopUpdateState = {
  enabled: true,
  status: "up-to-date",
  channel: "latest",
  currentVersion: "1.0.0",
  hostArch: "x64",
  appArch: "x64",
  runningUnderArm64Translation: false,
  availableVersion: null,
  downloadedVersion: null,
  releaseNotes: [],
  omittedReleaseCount: 0,
  downloadPercent: null,
  checkedAt: "2026-12-16T10:30:00.000Z",
  message: null,
  errorContext: null,
  canRetry: false,
};

const unreachable: DesktopUpdateState = {
  ...upToDate,
  status: "error",
  errorContext: "check",
  message: "Electron updater failed to check for updates on channel default.",
  checkUnreachable: true,
};

const answer = (result: DesktopUpdateCheckResult) => ({
  checkForUpdate: () => Promise.resolve(result),
});

describe("checkForDesktopUpdate", () => {
  const add = vi.spyOn(toastManager, "add");
  const shown = () => add.mock.lastCall?.[0];

  beforeEach(() => {
    add.mockClear();
  });

  it("says the app is up to date, with its version", async () => {
    await checkForDesktopUpdate(answer({ checked: true, state: upToDate }));
    expect(shown()).toMatchObject({
      type: "success",
      title: "You're up to date.",
      description: "T3ther 1.0.0 is the newest version.",
    });
  });

  it("gives a plain reason for a failed check and retries from the toast", async () => {
    const checkForUpdate = vi
      .fn<() => Promise<DesktopUpdateCheckResult>>()
      .mockResolvedValueOnce({ checked: true, state: unreachable })
      .mockResolvedValue({ checked: true, state: upToDate });
    await checkForDesktopUpdate({ checkForUpdate });
    expect(shown()).toMatchObject({
      type: "error",
      description: "Could not reach the update server. Check your internet connection.",
    });

    shown()?.actionProps?.onClick?.({} as never);
    await vi.waitFor(() => expect(shown()).toMatchObject({ type: "success" }));
    expect(checkForUpdate).toHaveBeenCalledTimes(2);
  });

  it("reports a check the app could not start", async () => {
    await checkForDesktopUpdate({ checkForUpdate: () => Promise.reject(new Error("IPC closed")) });
    expect(shown()).toMatchObject({ type: "error", title: "Could not check for updates" });
    expect(shown()?.actionProps).toBeDefined();
  });

  it("answers a click while another check is running", async () => {
    await checkForDesktopUpdate(
      answer({ checked: false, state: { ...upToDate, status: "checking" } }),
    );
    expect(shown()).toMatchObject({ type: "info", title: "Already checking for updates" });
  });

  it("leaves a found update to the update button", async () => {
    await checkForDesktopUpdate(
      answer({
        checked: true,
        state: { ...upToDate, status: "available", availableVersion: "1.1.0" },
      }),
    );
    expect(add).not.toHaveBeenCalled();
  });
});
