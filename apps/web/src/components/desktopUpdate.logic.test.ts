import { describe, expect, it } from "vite-plus/test";
import type { DesktopUpdateState } from "@t3tools/contracts";

import {
  canCheckForUpdate,
  getDesktopUpdateButtonTooltip,
  getDesktopUpdateCheckFailure,
  getDesktopUpdateReleaseHistoryUrl,
  getDesktopUpdateActionError,
  getDesktopUpdateReleaseUrl,
  getDesktopUpdateVersionButtonLabel,
  getDesktopUpdateVersionStatus,
  installDesktopUpdate,
  resolveDesktopUpdateButtonAction,
} from "./desktopUpdate.logic";

const baseState: DesktopUpdateState = {
  enabled: true,
  status: "idle",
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
  checkedAt: null,
  message: null,
  errorContext: null,
  canRetry: false,
};

describe("desktop update button state", () => {
  it("keeps retry action available after a download error", () => {
    const state: DesktopUpdateState = {
      ...baseState,
      status: "error",
      availableVersion: "1.1.0",
      message: "network timeout",
      errorContext: "download",
      canRetry: true,
    };
    expect(resolveDesktopUpdateButtonAction(state)).toBe("download");
    expect(getDesktopUpdateButtonTooltip(state)).toContain("Click to retry");
  });

  it("shows the download failure after returning to available", () => {
    const state: DesktopUpdateState = {
      ...baseState,
      status: "available",
      availableVersion: "1.1.0",
      message: "network timeout",
      errorContext: "download",
      canRetry: true,
    };
    expect(resolveDesktopUpdateButtonAction(state)).toBe("download");
    expect(getDesktopUpdateButtonTooltip(state)).toBe("Download failed for 1.1.0. Click to retry.");
    expect(getDesktopUpdateButtonTooltip({ ...state, notAppliedVersion: "1.1.0" })).toBe(
      "Update 1.1.0 did not apply. Click to retry.",
    );
  });

  it("shows the install failure after the desktop returns to downloaded", () => {
    // reduceDesktopUpdateStateOnInstallFailure: a refused macOS install prompt lands here.
    const state: DesktopUpdateState = {
      ...baseState,
      status: "downloaded",
      availableVersion: "1.1.0",
      downloadedVersion: "1.1.0",
      message: "Desktop updater install operation reported an error.",
      errorContext: "install",
      canRetry: true,
    };
    expect(resolveDesktopUpdateButtonAction(state)).toBe("install");
    expect(getDesktopUpdateButtonTooltip(state)).toBe("Install failed for 1.1.0. Click to retry.");
  });

  it("reports an install the desktop refuses after accepting it", async () => {
    const downloaded: DesktopUpdateState = {
      ...baseState,
      status: "downloaded",
      availableVersion: "1.1.0",
      downloadedVersion: "1.1.0",
    };
    const failed: DesktopUpdateState = {
      ...downloaded,
      message: "OSStatus error -60006.",
      errorContext: "install",
      canRetry: true,
    };
    const listeners = new Set<(state: DesktopUpdateState) => void>();
    const emit = (state: DesktopUpdateState) => listeners.forEach((listener) => listener(state));
    const install = installDesktopUpdate({
      onUpdateState: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
      installUpdate: async () => {
        // A retry's pre-install check can restore the previous failure before the restart starts.
        emit(failed);
        return { accepted: true, completed: false, state: downloaded };
      },
    });
    let settled = false;
    void install.then(() => {
      settled = true;
    });
    await Promise.resolve();
    await Promise.resolve();
    expect(settled).toBe(false);
    emit(failed);
    const result = await install;
    expect(getDesktopUpdateActionError(result)).toBe("OSStatus error -60006.");
    expect(listeners.size).toBe(0);
  });

  it("never calls a build on the other track up to date", () => {
    // A Stable build whose switch to Nightly did not finish; the updater discards every release.
    const state: DesktopUpdateState = {
      ...baseState,
      status: "up-to-date",
      channel: "nightly",
      currentVersion: "0.1.5",
      checkedAt: "2026-11-18T00:00:00.000Z",
    };
    expect(getDesktopUpdateButtonTooltip(state)).not.toBe("Up to date");
    expect(
      getDesktopUpdateButtonTooltip({ ...state, currentVersion: "0.1.6-nightly.20261118.1" }),
    ).toBe("Up to date");
  });

  it("prefers a newly available release over a stale downloaded version", () => {
    const state: DesktopUpdateState = {
      ...baseState,
      status: "available",
      availableVersion: "1.2.0",
      downloadedVersion: "1.1.0",
    };
    expect(resolveDesktopUpdateButtonAction(state)).toBe("download");
  });

  it("hides the install action while checking for a newer release", () => {
    const state: DesktopUpdateState = {
      ...baseState,
      status: "checking",
      availableVersion: "1.1.0",
      downloadedVersion: "1.1.0",
      downloadPercent: 100,
    };
    expect(resolveDesktopUpdateButtonAction(state)).toBe("none");
  });
});

describe("desktop update UI helpers", () => {
  it.each(["owner/repo/extra", "owner#notes/repo", "owner/repo?tab=notes"])(
    "falls back to upstream for an invalid configured repository: %s",
    (repository) => {
      expect(getDesktopUpdateReleaseHistoryUrl(repository)).toBe(
        "https://github.com/pingdotgg/t3code/releases",
      );
      expect(getDesktopUpdateReleaseUrl("1.2.3", repository)).toBe(
        "https://github.com/pingdotgg/t3code/releases/tag/v1.2.3",
      );
    },
  );
});

describe("canCheckForUpdate", () => {
  it("returns true once an update has been downloaded so newer releases can be found", () => {
    expect(
      canCheckForUpdate({
        ...baseState,
        status: "downloaded",
        availableVersion: "1.1.0",
        downloadedVersion: "1.1.0",
      }),
    ).toBe(true);
  });
});

describe("desktop update check failure", () => {
  const failed: DesktopUpdateState = {
    ...baseState,
    status: "error",
    errorContext: "check",
    message: "Electron updater failed to check for updates on channel default.",
  };

  it("says no release is published instead of showing the raw error", () => {
    expect(getDesktopUpdateCheckFailure({ ...failed, noPublishedRelease: true })).toEqual({
      summary: "No published release found yet.",
      detail: failed.message,
    });
    expect(getDesktopUpdateButtonTooltip({ ...failed, noPublishedRelease: true })).toBe(
      "No published release found yet.",
    );
  });

  it("uses a generic summary for other check errors and none otherwise", () => {
    expect(getDesktopUpdateCheckFailure(failed)?.summary).toBe("Could not check for updates.");
    expect(getDesktopUpdateCheckFailure({ ...baseState, status: "up-to-date" })).toBeNull();
    expect(getDesktopUpdateCheckFailure({ ...failed, errorContext: "download" })).toBeNull();
  });
});

describe("Settings version row", () => {
  const row = (changes: Partial<DesktopUpdateState>) => {
    const state = { ...baseState, ...changes };
    return {
      ...getDesktopUpdateVersionStatus(state, { formatCheckedAt: () => "10:30" }),
      button: getDesktopUpdateVersionButtonLabel(state, { appOffTrack: false }),
    };
  };

  it("shows a running check", () => {
    expect(row({ status: "checking" })).toMatchObject({
      summary: "Checking for updates…",
      button: "Checking…",
    });
  });

  it("says when an up to date result was checked", () => {
    expect(row({ status: "up-to-date", checkedAt: "2026-12-16T10:30:00.000Z" })).toEqual({
      summary: "You're up to date.",
      detail: "Last checked at 10:30.",
      progress: null,
      button: "Up to Date",
    });
  });

  it("does not call a build off its saved track up to date", () => {
    const state = { ...baseState, status: "up-to-date" as const, channel: "nightly" as const };
    expect(getDesktopUpdateVersionStatus(state, { formatCheckedAt: String }).summary).toBe(
      "Current version of the application.",
    );
    expect(getDesktopUpdateVersionButtonLabel(state, { appOffTrack: true })).toBe(
      "Check for Updates",
    );
  });

  it("offers Download for an available update", () => {
    expect(row({ status: "available", availableVersion: "1.1.0" })).toMatchObject({
      summary: "Update 1.1.0 is available.",
      button: "Download",
    });
  });

  it("shows download progress", () => {
    expect(
      row({ status: "downloading", availableVersion: "1.1.0", downloadPercent: 42.7 }),
    ).toEqual({
      summary: "Downloading update (42%)",
      detail: "1.1.0",
      progress: 42,
      button: "Downloading…",
    });
  });

  it("offers Restart to update once downloaded", () => {
    expect(
      row({ status: "downloaded", availableVersion: "1.1.0", downloadedVersion: "1.1.0" }),
    ).toMatchObject({
      summary: "Update 1.1.0 is downloaded. Restart to install it.",
      button: "Restart to update",
    });
  });

  it("explains a failed download or install and offers Try again", () => {
    expect(
      row({
        status: "available",
        availableVersion: "1.1.0",
        errorContext: "download",
        message: "disk full",
      }),
    ).toMatchObject({
      summary: "Could not download update 1.1.0.",
      detail: "disk full",
      button: "Try again",
    });
    expect(
      row({
        status: "downloaded",
        downloadedVersion: "1.1.0",
        errorContext: "install",
        message: "installer exited",
      }),
    ).toMatchObject({ summary: "Could not install update 1.1.0.", button: "Try again" });
    expect(
      row({ status: "available", availableVersion: "1.1.0", notAppliedVersion: "1.1.0" }),
    ).toMatchObject({ summary: "Update 1.1.0 did not apply.", button: "Try again" });
  });

  it("gives a plain reason when a check cannot reach the server", () => {
    expect(
      row({
        status: "error",
        errorContext: "check",
        message: "Electron updater failed to check for updates on channel default.",
        checkUnreachable: true,
      }),
    ).toMatchObject({
      summary: "Could not reach the update server. Check your internet connection.",
      button: "Try again",
    });
  });

  it("shows a background updater error that has no context", () => {
    expect(row({ status: "error", message: "feed is broken" })).toMatchObject({
      summary: "Could not check for updates.",
      detail: "feed is broken",
      button: "Try again",
    });
  });
});
