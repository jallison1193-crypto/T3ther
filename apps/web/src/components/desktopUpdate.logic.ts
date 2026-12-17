import { desktopTrackMismatchText } from "@t3tools/client-runtime/state/server";
import type {
  DesktopBridge,
  DesktopUpdateActionResult,
  DesktopUpdateState,
} from "@t3tools/contracts";
import { desktopUpdateChannelOf } from "@t3tools/shared/cliRelease";
import { mSource, msg } from "gt-react";

import type { MessageResolver } from "../i18n/messages";
import { channelSwitchLabel } from "./sidebar/updateEverything.logic";

export type DesktopUpdateButtonAction = "download" | "install" | "none";

const unreachableMessage = msg(
  "Could not reach the update server. Check your internet connection.",
);

const DEFAULT_DESKTOP_RELEASE_REPOSITORY = "pingdotgg/t3code";
const GITHUB_REPOSITORY_SEGMENT = /^[A-Za-z0-9._-]+$/u;

function isValidRepositorySegment(value: string | undefined): value is string {
  return (
    value !== undefined && value !== "." && value !== ".." && GITHUB_REPOSITORY_SEGMENT.test(value)
  );
}

function desktopReleaseRepositoryUrl(repository: string | undefined): string {
  const configuredRepository = repository?.trim() ?? "";
  const [owner, name, ...extra] = configuredRepository.split("/");
  const releaseRepository =
    isValidRepositorySegment(owner) && isValidRepositorySegment(name) && extra.length === 0
      ? configuredRepository
      : DEFAULT_DESKTOP_RELEASE_REPOSITORY;
  return `https://github.com/${releaseRepository}/releases`;
}

/** The download RPC can beat the updater's downloadedVersion event; fall back to the requested version. */
export function getDesktopUpdateDownloadedVersion(state: DesktopUpdateState): string | null {
  return state.downloadedVersion ?? state.availableVersion;
}

export function getDesktopUpdateReleaseUrl(
  version: string | null,
  repository: string | undefined = import.meta.env.T3CODE_DESKTOP_UPDATE_REPOSITORY,
): string | null {
  const normalizedVersion = version?.trim();
  if (!normalizedVersion) return null;
  return `${desktopReleaseRepositoryUrl(repository)}/tag/v${encodeURIComponent(normalizedVersion)}`;
}

export function getDesktopUpdateReleaseHistoryUrl(
  repository: string | undefined = import.meta.env.T3CODE_DESKTOP_UPDATE_REPOSITORY,
): string {
  return desktopReleaseRepositoryUrl(repository);
}

export function resolveDesktopUpdateButtonAction(
  state: DesktopUpdateState,
): DesktopUpdateButtonAction {
  if (
    state.downloadedVersion &&
    (state.status === "downloaded" ||
      (state.status === "error" &&
        (state.errorContext === null || state.errorContext === "install")))
  ) {
    return "install";
  }
  if (state.status === "available") {
    return "download";
  }
  if (state.status === "error") {
    if (state.errorContext === "download" && state.availableVersion) {
      return "download";
    }
  }
  return "none";
}

export function shouldShowArm64IntelBuildWarning(state: DesktopUpdateState | null): boolean {
  return state?.hostArch === "arm64" && state.appArch === "x64";
}

export function isDesktopUpdateButtonDisabled(state: DesktopUpdateState | null): boolean {
  return state?.status === "downloading";
}

export function getArm64IntelBuildWarningDescription(
  state: DesktopUpdateState,
  resolve: MessageResolver = mSource,
): string {
  if (!shouldShowArm64IntelBuildWarning(state)) {
    return resolve(msg("This install is using the correct architecture."));
  }

  const action = resolveDesktopUpdateButtonAction(state);
  if (action === "download") {
    return resolve(
      msg(
        "This Mac has Apple Silicon, but T3ther is still running the Intel build under Rosetta. Download the available update to switch to the native Apple Silicon build.",
      ),
    );
  }
  if (action === "install") {
    return resolve(
      msg(
        "This Mac has Apple Silicon, but T3ther is still running the Intel build under Rosetta. Restart to install the downloaded Apple Silicon build.",
      ),
    );
  }
  return resolve(
    msg(
      "This Mac has Apple Silicon, but T3ther is still running the Intel build under Rosetta. The next app update will replace it with the native Apple Silicon build.",
    ),
  );
}

export const manualUpdateGuidance = msg(
  "This copy can’t install updates. Run the AppImage directly or install the .deb on Ubuntu or Debian.",
);

export function getDesktopUpdateButtonTooltip(
  state: DesktopUpdateState,
  resolve: MessageResolver = mSource,
): string {
  if (
    state.notAppliedVersion !== undefined &&
    (state.status === "available" || state.status === "downloaded") &&
    getDesktopUpdateDownloadedVersion(state) === state.notAppliedVersion
  ) {
    return resolve(
      msg`Update ${{ version: state.notAppliedVersion }} did not apply. Click to retry.`,
    );
  }
  if (
    (state.status === "available" || state.status === "error") &&
    state.errorContext === "download" &&
    state.availableVersion
  ) {
    return resolve(
      msg`Download failed for ${{ version: state.availableVersion }}. Click to retry.`,
    );
  }
  if (state.status === "available") {
    return state.availableVersion === null
      ? resolve(msg("Update available ready to download"))
      : resolve(msg`Update ${{ version: state.availableVersion }} ready to download`);
  }
  if (state.status === "downloading") {
    return typeof state.downloadPercent === "number"
      ? resolve(msg`Downloading update (${{ percent: Math.floor(state.downloadPercent) }}%)`)
      : resolve(msg("Downloading update"));
  }
  if (state.status === "downloaded") {
    if (state.errorContext === "install" && state.downloadedVersion) {
      return resolve(
        msg`Install failed for ${{ version: state.downloadedVersion }}. Click to retry.`,
      );
    }
    const version = state.downloadedVersion ?? state.availableVersion;
    return version === null
      ? resolve(msg("Update ready downloaded. Click to restart and install."))
      : resolve(msg`Update ${{ version }} downloaded. Click to restart and install.`);
  }
  if (state.status === "error") {
    if (state.errorContext === "install" && state.downloadedVersion) {
      return resolve(
        msg`Install failed for ${{ version: state.downloadedVersion }}. Click to retry.`,
      );
    }
    if (state.downloadedVersion) {
      return resolve(
        msg`Update ${{ version: state.downloadedVersion }} downloaded. Click to restart and install.`,
      );
    }
    if (state.trackMismatch !== undefined) {
      return resolve(
        desktopTrackMismatchText({
          buildChannel: state.trackMismatch.buildChannel,
          savedChannel: state.channel,
        }),
      );
    }
    if (state.noPublishedRelease) return resolve(msg("No published release found yet."));
    if (state.checkUnreachable) return resolve(unreachableMessage);
    return state.message ?? resolve(msg("Update failed"));
  }
  if (state.status === "manual") return resolve(msg("Manual update required"));
  const disabledReason = getDesktopUpdateDisabledReason(state, undefined, resolve);
  if (disabledReason) {
    return disabledReason;
  }
  // Automatic installs need a reviewed switch. Manual notices already follow the saved track.
  const buildChannel = desktopUpdateChannelOf(state.currentVersion);
  if (state.enabled && state.status === "up-to-date" && buildChannel !== state.channel) {
    return resolve(
      msg`This ${{ build: channelSwitchLabel(buildChannel, resolve) }} build ignores ${{ track: channelSwitchLabel(state.channel, resolve) }} releases. Review the update track in Settings to finish the switch.`,
    );
  }
  return resolve(msg("Up to date"));
}

/** The hover card prints the version on its own line, so the plain titles leave it out. */
export function getDesktopUpdateCardTitle(
  state: DesktopUpdateState,
  resolve: MessageResolver = mSource,
): string {
  if (
    state.errorContext === null &&
    state.notAppliedVersion !== getDesktopUpdateDownloadedVersion(state)
  ) {
    if (state.status === "available") return resolve(msg("Update ready to download"));
    if (state.status === "downloaded") return resolve(msg("Update ready to install"));
  }
  return getDesktopUpdateButtonTooltip(state, resolve);
}

export function getDesktopUpdateInstallConfirmationMessage(
  state: Pick<DesktopUpdateState, "availableVersion" | "downloadedVersion">,
  resolve: MessageResolver = mSource,
): string {
  const version = state.downloadedVersion ?? state.availableVersion;
  return version
    ? resolve(
        msg`Install update ${{ version }} and restart T3ther?

Any running tasks will be interrupted. Make sure you're ready before continuing.`,
      )
    : resolve(
        msg(
          "Install update and restart T3ther?\n\nAny running tasks will be interrupted. Make sure you're ready before continuing.",
        ),
      );
}

export function getDesktopUpdateActionError(
  result: DesktopUpdateActionResult,
  expectedVersion?: string,
  resolve: MessageResolver = mSource,
): string | null {
  if (!result.accepted) {
    return expectedVersion !== undefined && result.state.downloadedVersion !== expectedVersion
      ? getDesktopUpdateButtonTooltip(result.state, resolve)
      : null;
  }
  if (result.completed) return null;
  if (typeof result.state.message !== "string") return null;
  const message = result.state.message.trim();
  return message.length > 0 ? message : null;
}

/**
 * macOS can refuse the restart after installUpdate resolves; the desktop then reports it as a
 * later state with errorContext "install". Success quits the app, so this never resolves then.
 */
export async function installDesktopUpdate(
  bridge: Pick<DesktopBridge, "installUpdate" | "onUpdateState">,
  expectedVersion?: string,
): Promise<DesktopUpdateActionResult> {
  let awaitingFailure = false;
  let reportFailure: (state: DesktopUpdateState) => void = () => {};
  const failure = new Promise<DesktopUpdateState>((resolve) => {
    reportFailure = resolve;
  });
  const unsubscribe = bridge.onUpdateState((state) => {
    if (awaitingFailure && state.errorContext === "install") reportFailure(state);
  });
  try {
    const result = await bridge.installUpdate(expectedVersion);
    if (!result.accepted || result.completed || getDesktopUpdateActionError(result) !== null) {
      return result;
    }
    awaitingFailure = true;
    return { ...result, state: await failure };
  } finally {
    unsubscribe();
  }
}

export function canCheckForUpdate(state: DesktopUpdateState | null): boolean {
  if (!state) return false;
  return (
    state.status !== "checking" && state.status !== "downloading" && state.status !== "disabled"
  );
}

/** `managedDenial` is this machine's policy refusing updates (`managedUpdatesDenial`); it wins. */
export function getDesktopUpdateDisabledReason(
  state: Pick<DesktopUpdateState, "enabled" | "status" | "message"> | null,
  managedDenial?: string,
  resolve: MessageResolver = mSource,
): string | null {
  if (managedDenial !== undefined) return managedDenial;
  if (!state || state.status !== "disabled") return null;
  return (
    state.message?.trim() || resolve(msg("Automatic updates are not available in this build."))
  );
}

/** What a failed manual check shows on the Settings Version row; the raw message stays secondary. */
export function getDesktopUpdateCheckFailure(
  state: DesktopUpdateState | null,
  resolve: MessageResolver = mSource,
): { summary: string; detail: string | null } | null {
  if (
    !state ||
    state.status !== "error" ||
    // A background updater error has no context; it still needs to be seen.
    (state.errorContext !== "check" && state.errorContext !== null) ||
    state.downloadedVersion !== null ||
    state.trackMismatch !== undefined
  ) {
    return null;
  }
  return {
    summary: state.noPublishedRelease
      ? resolve(msg("No published release found yet."))
      : state.checkUnreachable
        ? resolve(unreachableMessage)
        : resolve(msg("Could not check for updates.")),
    detail: state.message?.trim() || null,
  };
}

/** The Settings Version row: what the updater is doing or last did, in one line plus detail. */
export function getDesktopUpdateVersionStatus(
  state: DesktopUpdateState | null,
  {
    managedDenial,
    formatCheckedAt,
  }: {
    readonly managedDenial?: string | undefined;
    readonly formatCheckedAt: (isoDate: string) => string;
  },
  resolve: MessageResolver = mSource,
): { summary: string; detail: string | null; progress: number | null } {
  const line = (summary: string, detail: string | null = null) => ({
    summary,
    detail,
    progress: null,
  });
  const current = resolve(msg("Current version of the application."));
  const disabledReason = getDesktopUpdateDisabledReason(state, managedDenial, resolve);
  if (!state) return line(disabledReason ?? current);
  const version = getDesktopUpdateDownloadedVersion(state);
  if (state.status === "downloading") {
    const percent = Math.floor(state.downloadPercent ?? 0);
    return {
      summary: resolve(msg`Downloading update (${{ percent }}%)`),
      detail: version,
      progress: percent,
    };
  }
  const action = resolveDesktopUpdateButtonAction(state);
  if (action !== "none") {
    if (version === null) return line(getDesktopUpdateButtonTooltip(state, resolve));
    const detail = state.message?.trim() || null;
    if (state.notAppliedVersion === version) {
      return line(resolve(msg`Update ${{ version }} did not apply.`));
    }
    if (state.errorContext === "install") {
      return line(resolve(msg`Could not install update ${{ version }}.`), detail);
    }
    if (state.errorContext === "download") {
      return line(resolve(msg`Could not download update ${{ version }}.`), detail);
    }
    return line(
      action === "install"
        ? resolve(msg`Update ${{ version }} is downloaded. Restart to install it.`)
        : resolve(msg`Update ${{ version }} is available.`),
    );
  }
  if (state.status === "checking") return line(resolve(msg("Checking for updates…")));
  const failure = getDesktopUpdateCheckFailure(state, resolve);
  if (failure) return line(failure.summary, failure.detail);
  if (disabledReason) return line(disabledReason);
  if (state.status === "error") return line(getDesktopUpdateButtonTooltip(state, resolve));
  // A build off its saved track ignores releases, so "up to date" would be false there.
  if (
    state.status === "up-to-date" &&
    desktopUpdateChannelOf(state.currentVersion) === state.channel
  ) {
    return line(
      resolve(msg("You're up to date.")),
      state.checkedAt
        ? resolve(msg`Last checked at ${{ time: formatCheckedAt(state.checkedAt) }}.`)
        : null,
    );
  }
  return line(current);
}

export function getDesktopUpdateVersionButtonLabel(
  state: DesktopUpdateState | null,
  { appOffTrack }: { readonly appOffTrack: boolean },
  resolve: MessageResolver = mSource,
): string {
  const action = state ? resolveDesktopUpdateButtonAction(state) : "none";
  if (state?.status === "downloading") return resolve(msg("Downloading…"));
  if (state && action !== "none") {
    const failed =
      state.errorContext === "download" ||
      state.errorContext === "install" ||
      (state.notAppliedVersion !== undefined &&
        state.notAppliedVersion === getDesktopUpdateDownloadedVersion(state));
    if (failed) return resolve(msg("Try again"));
    return action === "install" ? resolve(msg("Restart to update")) : resolve(msg("Download"));
  }
  if (state?.status === "checking") return resolve(msg("Checking…"));
  if (state?.status === "error" && state.trackMismatch === undefined) {
    return resolve(msg("Try again"));
  }
  // Off its track, "up to date" only means no switch is pending; Review moves it.
  if (state?.status === "up-to-date" && !appOffTrack) return resolve(msg("Up to Date"));
  return resolve(msg("Check for Updates"));
}

export function getDesktopUpdateIdleTooltip(
  state: DesktopUpdateState | null,
  managedDenial?: string,
  resolve: MessageResolver = mSource,
) {
  const disabledReason = getDesktopUpdateDisabledReason(state, managedDenial, resolve);
  if (disabledReason) {
    return { title: resolve(msg("Updates unavailable")), detail: disabledReason };
  }
  return {
    title: resolve(msg("Check for updates")),
    // A failed check leaves no offer to show, so the idle button says why.
    detail: state?.status === "error" ? getDesktopUpdateButtonTooltip(state, resolve) : null,
  };
}
