import { EnvironmentId, ThreadId, type DesktopCompanionComputerUse } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  EMPTY_NOTICE_MODEL,
  escapeHtml,
  isTakeBackNavigation,
  noticeBounds,
  noticeHtml,
  pressTakeBack,
  reportComputerUse,
  TAKE_BACK_URL,
  visibleNotice,
} from "./DesktopComputerUseNotice.logic.ts";

const text = {
  title: "Computer use in progress",
  action: "Take back control",
  hint: "or press Esc",
};

const use = (
  threadId: string,
  overrides: Partial<DesktopCompanionComputerUse> = {},
): DesktopCompanionComputerUse => ({
  thread: { environmentId: EnvironmentId.make("local"), threadId: ThreadId.make(threadId) },
  waitingOnUser: false,
  notice: text,
  ...overrides,
});

describe("visibleNotice", () => {
  it("shows while the agent uses the computer and does not wait on the user", () => {
    const model = reportComputerUse(EMPTY_NOTICE_MODEL, use("a"));
    expect(visibleNotice(model)).toEqual({ thread: use("a").thread, text });
  });

  it.each([
    ["nothing is reported", null],
    ["the thread waits on the user", use("a", { waitingOnUser: true })],
    ["the app sent no text", { thread: use("a").thread, waitingOnUser: false }],
  ])("hides when %s", (_name, report) => {
    expect(visibleNotice(reportComputerUse(EMPTY_NOTICE_MODEL, report))).toBeNull();
  });

  it("comes back once the thread stops waiting", () => {
    const waiting = reportComputerUse(EMPTY_NOTICE_MODEL, use("a", { waitingOnUser: true }));
    expect(visibleNotice(reportComputerUse(waiting, use("a")))).not.toBeNull();
  });

  it("follows the thread that uses the computer", () => {
    const model = reportComputerUse(reportComputerUse(EMPTY_NOTICE_MODEL, use("a")), use("b"));
    expect(visibleNotice(model)?.thread.threadId).toBe("b");
  });
});

describe("pressTakeBack", () => {
  it("names the thread once and hides the notice for that thread", () => {
    const model = reportComputerUse(EMPTY_NOTICE_MODEL, use("a"));
    const first = pressTakeBack(model);
    expect(first.thread).toEqual(use("a").thread);
    expect(visibleNotice(first.model)).toBeNull();

    const second = pressTakeBack(first.model);
    expect(second.thread).toBeNull();
    expect(second.model).toBe(first.model);
  });

  it("does nothing with no notice showing", () => {
    expect(pressTakeBack(EMPTY_NOTICE_MODEL).thread).toBeNull();
    const waiting = reportComputerUse(EMPTY_NOTICE_MODEL, use("a", { waitingOnUser: true }));
    expect(pressTakeBack(waiting).thread).toBeNull();
  });

  it("stays hidden for the same thread until computer use ends", () => {
    const pressed = pressTakeBack(reportComputerUse(EMPTY_NOTICE_MODEL, use("a"))).model;
    expect(visibleNotice(reportComputerUse(pressed, use("a", { waitingOnUser: true })))).toBeNull();
    expect(visibleNotice(reportComputerUse(pressed, use("a")))).toBeNull();

    const ended = reportComputerUse(pressed, null);
    expect(visibleNotice(reportComputerUse(ended, use("a")))).not.toBeNull();
  });

  it("shows again for a different thread", () => {
    const pressed = pressTakeBack(reportComputerUse(EMPTY_NOTICE_MODEL, use("a"))).model;
    const other = reportComputerUse(pressed, use("b"));
    expect(visibleNotice(other)?.thread.threadId).toBe("b");
    expect(pressTakeBack(other).thread?.threadId).toBe("b");
  });
});

describe("noticeBounds", () => {
  it("sits at the top center of the work area", () => {
    expect(noticeBounds({ x: 0, y: 0, width: 1920, height: 1040 })).toEqual({
      x: 680,
      y: 12,
      width: 560,
      height: 52,
    });
    expect(noticeBounds({ x: 100, y: 40, width: 1001, height: 700 })).toMatchObject({
      x: 321,
      y: 52,
    });
  });

  it("shrinks to a narrow work area", () => {
    expect(noticeBounds({ x: 10, y: 0, width: 400, height: 600 })).toMatchObject({
      x: 10,
      width: 400,
    });
  });
});

describe("noticeHtml", () => {
  it("escapes the text it is given", () => {
    const html = noticeHtml(
      { title: `<b>"A" & 'B'`, action: "<script>x</script>", hint: "</span>" },
      false,
    );
    expect(html).not.toContain("<b>");
    expect(html).not.toContain("<script>");
    expect(html).toContain("&lt;b&gt;&quot;A&quot; &amp; &#39;B&#39;");
    expect(html).toContain("&lt;script&gt;x&lt;/script&gt;");
  });

  it("links the button to the take-back address and carries no script", () => {
    const html = noticeHtml(text, true);
    expect(html).toContain(`href="${TAKE_BACK_URL}">Take back control</a>`);
    expect(html).not.toMatch(/<script/i);
    expect(html).toContain("default-src 'none'");
  });

  it("follows the theme", () => {
    expect(noticeHtml(text, true)).toContain("#202020");
    expect(noticeHtml(text, false)).toContain("#ffffff");
  });
});

describe("take-back navigation", () => {
  it("recognizes only its own address", () => {
    expect(isTakeBackNavigation(TAKE_BACK_URL)).toBe(true);
    expect(isTakeBackNavigation("https://example.com")).toBe(false);
    expect(isTakeBackNavigation("t3-notice:other")).toBe(false);
  });

  it("escapes every special character", () => {
    expect(escapeHtml(`&<>"'`)).toBe("&amp;&lt;&gt;&quot;&#39;");
  });
});
