import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import type {
  DesktopBridge,
  DesktopUpdateCheckResult,
  DesktopUpdateState,
} from "@t3tools/contracts";
import { desktopUpdateChannelOf } from "@t3tools/shared/cliRelease";
import { type M, getMessages, mSource, msg, T } from "gt-react";
import { ArrowRightIcon } from "lucide-react";

import {
  getDesktopUpdateButtonTooltip,
  getDesktopUpdateDownloadedVersion,
  getDesktopUpdateReleaseUrl,
} from "./desktopUpdate.logic";
import { stackedThreadToast, toastManager } from "./ui/toast";

type DesktopUpdateShell = Pick<DesktopBridge, "openExternal">;

export async function openDesktopUpdateReleaseNotes(
  shell: DesktopUpdateShell | undefined,
  releaseUrl: string,
): Promise<void> {
  try {
    if (shell && (await shell.openExternal(releaseUrl))) return;
  } catch {}
  toastManager.add({
    type: "error",
    title: (await getMessages())(msg("Unable to open release notes")),
  });
}

function ReleaseNotesLink({
  shell,
  releaseUrl,
}: {
  shell: DesktopUpdateShell;
  releaseUrl: string;
}) {
  return (
    <button
      className="ml-2 inline cursor-pointer text-muted-foreground underline decoration-dotted underline-offset-4 transition-colors hover:text-foreground"
      onClick={() => {
        void openDesktopUpdateReleaseNotes(shell, releaseUrl);
      }}
      type="button"
    >
      <T>Read more</T>
      <ArrowRightIcon
        aria-hidden
        className="ml-1 inline size-3 -rotate-45 align-[-0.125em]"
        strokeWidth={2.25}
      />
    </button>
  );
}

export function showDesktopUpdateDownloadedToast(
  shell: DesktopUpdateShell,
  state: DesktopUpdateState,
  m: M,
): void {
  const releaseUrl = getDesktopUpdateReleaseUrl(getDesktopUpdateDownloadedVersion(state));
  toastManager.add({
    type: "success",
    title: m(msg("Update downloaded")),
    description: (
      <>
        <T>Restart the app from the update button to install it.</T>
        {releaseUrl ? <ReleaseNotesLink releaseUrl={releaseUrl} shell={shell} /> : null}
      </>
    ),
  });
}

type DesktopUpdateChecker = Pick<DesktopBridge, "checkForUpdate">;

// A new check replaces the previous result instead of stacking under it.
let checkToastId: ReturnType<typeof toastManager.add> | null = null;

function closeCheckToast() {
  if (checkToastId !== null) toastManager.close(checkToastId);
  checkToastId = null;
}

function showCheckToast(toast: Parameters<typeof toastManager.add>[0]) {
  closeCheckToast();
  checkToastId = toastManager.add(toast);
}

function showCheckFailure(m: M, description: string, retry: (() => void) | null) {
  showCheckToast(
    stackedThreadToast({
      type: "error",
      title: m(msg("Could not check for updates")),
      description,
      ...(retry ? { actionProps: { children: m(msg("Try again")), onClick: retry } } : {}),
    }),
  );
}

/** A found update changes the button itself; every other outcome needs saying. */
function showCheckResult(
  { checked, state }: DesktopUpdateCheckResult,
  updatesDenial: string | undefined,
  retry: () => void,
  m: M,
) {
  if (!checked) {
    if (updatesDenial === undefined && state.enabled && state.status !== "disabled") {
      showCheckToast({
        type: "info",
        title:
          state.status === "checking"
            ? m(msg("Already checking for updates"))
            : m(msg("Another update task is running. Try again in a moment.")),
      });
      return;
    }
    showCheckFailure(
      m,
      updatesDenial ??
        state.message ??
        m(msg("Automatic updates are not available in this build.")),
      null,
    );
    return;
  }
  if (state.status === "error") {
    // Retrying cannot fix a build that is on the wrong release track.
    showCheckFailure(
      m,
      getDesktopUpdateButtonTooltip(state, m),
      state.trackMismatch === undefined ? retry : null,
    );
    return;
  }
  if (state.status !== "up-to-date") return;
  if (desktopUpdateChannelOf(state.currentVersion) !== state.channel) {
    showCheckToast({ type: "info", title: getDesktopUpdateButtonTooltip(state, m) });
    return;
  }
  showCheckToast({
    type: "success",
    title: m(msg("You're up to date.")),
    description: m(msg`T3ther ${{ version: state.currentVersion }} is the newest version.`),
  });
}

/** Every Check for Updates button goes through this, so no click ends without a visible result. */
export function checkForDesktopUpdate(
  bridge: DesktopUpdateChecker,
  m: M = mSource,
  { updatesDenial }: { readonly updatesDenial?: string | undefined } = {},
): Promise<void> {
  closeCheckToast();
  const retry = () => {
    void checkForDesktopUpdate(bridge, m, { updatesDenial });
  };
  return bridge.checkForUpdate().then(
    (result) => showCheckResult(result, updatesDenial, retry, m),
    (error: unknown) => {
      showCheckFailure(m, thrownErrorMessage(error, m) ?? m(msg("Update check failed.")), retry);
    },
  );
}
