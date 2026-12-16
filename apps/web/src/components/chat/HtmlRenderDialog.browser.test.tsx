import { HTML_RENDER_DEFAULT_FONTS, htmlRenderTheme } from "@t3tools/shared/htmlRender";
import { T3_CODE_DARK_THEME_COLORS } from "@t3tools/shared/themePalettes";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { Button } from "~/components/ui/button";
import { act, render } from "../../../test/render";

vi.mock(import("~/hooks/useHtmlRenderTheme"), async (original) => ({
  ...(await original()),
  useHtmlRenderTheme: () =>
    htmlRenderTheme(T3_CODE_DARK_THEME_COLORS, "dark", HTML_RENDER_DEFAULT_FONTS),
}));

import { HtmlRenderDialog } from "./HtmlRenderDialog";

const dialog = (
  <HtmlRenderDialog
    src="https://environment.test/page.html"
    htmlRender={{ attachmentId: "html", title: "Diagram", height: 400 }}
    onClose={() => {}}
  />
);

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

it("fits the frame to the page's height and scrolls only the card", async () => {
  await page.viewport(1280, 800);
  await using _screen = await render(dialog);
  const { frame, card } = frameAndCard();
  await reportHeight(frame, 300);
  expect(frame.getBoundingClientRect().height).toBe(300);
  expect(card.scrollHeight).toBe(card.clientHeight);
  await reportHeight(frame, 5000);
  expect(frame.getBoundingClientRect().height).toBe(5000);
  expect(card.clientHeight).toBeLessThan(800);
  expect(card.scrollHeight).toBeGreaterThan(card.clientHeight);
});

it("zooms by reflowing the page to the card's width instead of overflowing it", async () => {
  await page.viewport(1280, 800);
  await using _screen = await render(dialog);
  const { frame, card } = frameAndCard();
  await reportHeight(frame, 300);
  const contentWidth = frame.getBoundingClientRect().width;
  for (let step = 0; step < 4; step += 1) {
    await userEvent.click(page.getByRole("button", { name: "Zoom in" }));
  }
  expect(frame.getBoundingClientRect().width).toBeCloseTo(contentWidth, 0);
  expect(frame.getBoundingClientRect().height).toBe(600);
  expect(card.scrollWidth).toBe(card.clientWidth);
  await userEvent.click(page.getByRole("button", { name: "Reset zoom" }));
  for (let step = 0; step < 2; step += 1) {
    await userEvent.click(page.getByRole("button", { name: "Zoom out" }));
  }
  expect(frame.getBoundingClientRect().width).toBeCloseTo(contentWidth, 0);
  expect(frame.getBoundingClientRect().height).toBe(150);
});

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
