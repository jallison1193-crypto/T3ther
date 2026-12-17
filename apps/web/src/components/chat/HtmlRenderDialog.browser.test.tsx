import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { Button } from "~/components/ui/button";
import { act, render } from "../../../test/render";

import { HtmlRenderDialog } from "./HtmlRenderDialog";

function frameAndCard() {
  const frame = document.querySelector<HTMLIFrameElement>('[role="dialog"] iframe')!;
  let card = frame.parentElement!;
  while (getComputedStyle(card).overflowY !== "auto") card = card.parentElement!;
  return { frame, card };
}

async function reportHeight(frame: HTMLIFrameElement, height: number) {
  await act(() => {
    window.dispatchEvent(
      new MessageEvent("message", {
        source: frame.contentWindow,
        data: { jsonrpc: "2.0", method: "ui/notifications/size-changed", params: { height } },
      }),
    );
  });
}

it.each([
  [375, 667],
  [393, 852],
  [667, 375],
])(
  "keeps the preview and its controls within the %i × %i phone viewport",
  async (width, height) => {
    await page.viewport(width, height);
    const title = "Mobile Readiness Scorecard (v1 Draft)";
    const onClose = vi.fn();
    const onOpenLatest = vi.fn();
    await using _screen = await render(
      <HtmlRenderDialog
        src="https://environment.test/page.html"
        htmlRender={{ attachmentId: "html", title, height: 1000 }}
        onClose={onClose}
        onEdit={() => {}}
        onAskForChanges={() => {}}
        toolbarAction={
          <Button variant="overlay" size="sm">
            Review
          </Button>
        }
        notice={
          <>
            <span>A newer version exists.</span>
            <Button variant="overlay" size="sm" onClick={onOpenLatest}>
              Open latest
            </Button>
          </>
        }
      />,
    );

    const popup = page.getByRole("dialog").element();
    await vi.waitFor(() => {
      expect(popup.getBoundingClientRect()).toMatchObject({ x: 0, y: 0, width, height });
    });

    const { card, frame } = frameAndCard();
    await reportHeight(frame, 1000);
    expect(card.scrollHeight).toBeGreaterThan(card.clientHeight);

    const visibleTitle = page.getByRole("heading", { name: title, exact: true });
    expect(visibleTitle.element().getBoundingClientRect().bottom).toBeLessThanOrEqual(
      card.getBoundingClientRect().top,
    );
    const close = page.getByRole("button", { name: "Close", exact: true });
    const closeBounds = close.element().getBoundingClientRect();
    expect(closeBounds.width).toBeGreaterThanOrEqual(44);
    expect(closeBounds.height).toBeGreaterThanOrEqual(44);
    expect(closeBounds.bottom).toBeLessThanOrEqual(card.getBoundingClientRect().top);

    await expect.element(page.getByText("A newer version exists.")).toBeInViewport();
    for (const name of [
      "Zoom out",
      "Reset zoom",
      "Zoom in",
      "Download HTML",
      "Edit",
      "Ask for changes",
      "Review",
      "Open latest",
    ]) {
      await expect.element(page.getByRole("button", { name, exact: true })).toBeInViewport();
    }
    await page.getByRole("button", { name: "Open latest" }).click();
    expect(onOpenLatest).toHaveBeenCalledOnce();
    await close.click();
    expect(onClose).toHaveBeenCalledOnce();
  },
);
