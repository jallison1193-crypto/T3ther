import type {
  DesktopCompanionComputerUse,
  DesktopComputerUseNoticeText,
  ScopedThreadRef,
} from "@t3tools/contracts";
import type { Rectangle } from "electron";

const NOTICE_WIDTH = 560;
const NOTICE_HEIGHT = 52;
const NOTICE_TOP_MARGIN = 12;

/** The page links here from its button; the window intercepts the navigation. */
export const TAKE_BACK_URL = "t3-notice:take-back";

export interface NoticeModel {
  readonly use: DesktopCompanionComputerUse | null;
  /** The thread the user already took back, so one press cannot fire twice. */
  readonly takenBack: string | null;
}

export const EMPTY_NOTICE_MODEL: NoticeModel = { use: null, takenBack: null };

const threadKey = (thread: ScopedThreadRef) => `${thread.environmentId}:${thread.threadId}`;

/** What the app reports about computer use. A report that ends it also clears the taken-back mark. */
export function reportComputerUse(
  model: NoticeModel,
  use: DesktopCompanionComputerUse | null,
): NoticeModel {
  const takenBack =
    use !== null && model.takenBack === threadKey(use.thread) ? model.takenBack : null;
  return { use, takenBack };
}

/** The text to show, or null when the notice is hidden. */
export function visibleNotice(model: NoticeModel): {
  readonly thread: ScopedThreadRef;
  readonly text: DesktopComputerUseNoticeText;
} | null {
  const { use } = model;
  if (use === null || use.waitingOnUser || use.notice === undefined) return null;
  if (model.takenBack === threadKey(use.thread)) return null;
  return { thread: use.thread, text: use.notice };
}

/** One press of the button or Escape. The thread to interrupt is null when nothing is showing. */
export function pressTakeBack(model: NoticeModel): {
  readonly model: NoticeModel;
  readonly thread: ScopedThreadRef | null;
} {
  const visible = visibleNotice(model);
  if (visible === null) return { model, thread: null };
  return {
    model: { ...model, takenBack: threadKey(visible.thread) },
    thread: visible.thread,
  };
}

/** Whether the window was sent to the take-back link. */
export const isTakeBackNavigation = (url: string) => url === TAKE_BACK_URL;

/** Top center of the work area. */
export function noticeBounds(workArea: Rectangle): Rectangle {
  const width = Math.min(NOTICE_WIDTH, workArea.width);
  return {
    x: workArea.x + Math.round((workArea.width - width) / 2),
    y: workArea.y + NOTICE_TOP_MARGIN,
    width,
    height: NOTICE_HEIGHT,
  };
}

const HTML_ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

export function escapeHtml(text: string): string {
  return text.replace(/[&<>"']/g, (character) => HTML_ESCAPES[character] ?? character);
}

/** A whole page, with no script: the button is a link the window intercepts. */
export function noticeHtml(text: DesktopComputerUseNoticeText, dark: boolean): string {
  const colors = dark
    ? { background: "#202020", border: "#3d3d3d", text: "#f5f5f5", muted: "#a8a8a8" }
    : { background: "#ffffff", border: "#d0d0d0", text: "#1a1a1a", muted: "#5c5c5c" };
  const button = dark
    ? { background: "#f5f5f5", text: "#111111" }
    : { background: "#1a1a1a", text: "#ffffff" };
  return `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<title>${escapeHtml(text.title)}</title>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<style>
html, body { margin: 0; height: 100%; overflow: hidden; }
body { box-sizing: border-box; display: flex; align-items: center; gap: 12px; padding: 0 14px; border: 1px solid ${colors.border}; background: ${colors.background}; color: ${colors.text}; font: 13px "Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif; cursor: default; user-select: none; }
.dot { flex: none; width: 8px; height: 8px; border-radius: 50%; background: #f59e0b; }
.title { flex: 1 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 600; }
.action { flex: none; padding: 6px 12px; border-radius: 6px; background: ${button.background}; color: ${button.text}; font-weight: 600; text-decoration: none; white-space: nowrap; cursor: pointer; }
.hint { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: ${colors.muted}; }
</style>
</head>
<body>
<span class="dot"></span>
<span class="title">${escapeHtml(text.title)}</span>
<a class="action" href="${TAKE_BACK_URL}">${escapeHtml(text.action)}</a>
<span class="hint">${escapeHtml(text.hint)}</span>
</body>
</html>`;
}

export const noticeUrl = (html: string) =>
  `data:text/html;charset=utf-8,${encodeURIComponent(html)}`;
