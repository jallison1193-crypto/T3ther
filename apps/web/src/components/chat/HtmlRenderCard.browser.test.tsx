import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { HTML_RENDER_ESCAPE_SCRIPT, injectHtmlRenderBootstrap } from "@t3tools/shared/htmlRender";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { useRightPanelStore } from "~/rightPanelStore";
import { render } from "../../../test/render";

vi.mock(import("~/assets/longLivedAssetUrls"), () => ({
  useLongLivedAssetUrl: () => ({
    _tag: "Success",
    url: previewUrl,
    expiresAt: Date.now() + 60 * 60_000,
  }),
}));
vi.mock(import("~/assets/assetUrls"), async (importOriginal) => ({
  ...(await importOriginal()),
  useAssetUrlRefresh: () => async () => previewUrl,
}));

import { HtmlRenderCard, htmlRenderAttachment } from "./HtmlRenderCard";

const environmentId = EnvironmentId.make("environment");
const threadRef = scopeThreadRef(environmentId, ThreadId.make("thread"));
const htmlRender = { attachmentId: "report-page", title: "Quarterly report", height: 300 };
const previewDocument =
  injectHtmlRenderBootstrap(
    '<!doctype html><html><body><script>parent.postMessage("Preview loaded", "*");</script></body></html>',
  ) + HTML_RENDER_ESCAPE_SCRIPT;
const previewUrl = "data:text/html;charset=utf-8," + encodeURIComponent(previewDocument);

const panelSurface = (surfaceId: string) => ({
  [Symbol.dispose]: () => useRightPanelStore.getState().closeSurface(threadRef, surfaceId),
});

describe("HtmlRenderCard", () => {
  it("opens the page beside the chat and shows that it is open", async () => {
    using _surface = panelSurface("attachment:report-page");
    const openAttachment = (attachment: ReturnType<typeof htmlRenderAttachment>) =>
      useRightPanelStore.getState().openAttachment(threadRef, attachment);
    const onOpen = vi.fn(openAttachment);
    await using screen = await render(
      <HtmlRenderCard
        environmentId={environmentId}
        htmlRender={htmlRender}
        threadRef={threadRef}
        onOpen={onOpen}
      />,
    );

    const open = screen.getByRole("button", { name: "Open Quarterly report beside the chat" });
    await expect.element(screen.getByText("Interactive page")).toBeVisible();
    // The page itself loads only in the panel until the inline preview is asked for.
    expect(screen.container.querySelector("iframe")).toBeNull();

    open.element().focus();
    await userEvent.keyboard("{Enter}");
    expect(onOpen).toHaveBeenCalledWith({
      type: "file",
      id: "report-page",
      name: "Quarterly report.html",
      mimeType: "text/html",
      sizeBytes: 0,
      htmlRender: true,
    });
    await expect.element(screen.getByText("Open beside the chat")).toBeVisible();
    await expect.element(open).toHaveAttribute("aria-current", "true");

    useRightPanelStore.getState().close(threadRef);
    await expect.element(screen.getByText("Interactive page")).toBeVisible();
  });

  it("keeps the inline preview and its full screen view a toggle away", async () => {
    const loadedFrames = new Set<MessageEventSource | null>();
    const listener = new AbortController();
    using _listener = { [Symbol.dispose]: () => listener.abort() };
    window.addEventListener(
      "message",
      (event) => {
        if (event.data === "Preview loaded") loadedFrames.add(event.source);
      },
      { signal: listener.signal },
    );
    await using screen = await render(
      <HtmlRenderCard
        environmentId={environmentId}
        htmlRender={{ ...htmlRender, attachmentId: "inline-page" }}
        threadRef={threadRef}
        onOpen={() => {}}
      />,
    );

    const toggle = screen.getByRole("button", { name: "Show inline preview" });
    await expect.element(toggle).toHaveAttribute("aria-expanded", "false");
    await userEvent.click(toggle);
    await expect.element(screen.getByTitle("Quarterly report")).toBeInTheDocument();
    await expect
      .element(screen.getByRole("button", { name: "Hide inline preview" }))
      .toHaveAttribute("aria-expanded", "true");

    await userEvent.click(screen.getByRole("button", { name: "Open full screen" }));
    await expect.element(screen.getByRole("dialog")).toBeVisible();
    const frame = screen.getByRole("dialog").getByTitle("Quarterly report");
    await vi.waitFor(() => {
      const element = frame.element();
      expect(element instanceof HTMLIFrameElement && loadedFrames.has(element.contentWindow)).toBe(
        true,
      );
    });
    await expect.element(frame).toHaveFocus();
    await userEvent.keyboard("{Escape}");
    await expect.element(screen.getByRole("dialog")).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Hide inline preview" }));
    expect(screen.container.querySelector("iframe")).toBeNull();
  });

  it("fits a long title into a narrow chat lane and keeps both controls clickable", async () => {
    const title = "Quarterly revenue and operating expenses by business unit and region";
    const container = document.createElement("div");
    container.style.width = "280px";
    using _surface = panelSurface("attachment:narrow-page");
    await using screen = await render(
      <HtmlRenderCard
        environmentId={environmentId}
        htmlRender={{ ...htmlRender, attachmentId: "narrow-page", title }}
        threadRef={threadRef}
        onOpen={(attachment) => useRightPanelStore.getState().openAttachment(threadRef, attachment)}
      />,
      { container },
    );

    const titleElement = screen.getByText(title).element();
    const open = screen.getByRole("button", { name: `Open ${title} beside the chat` });
    const toggle = screen.getByRole("button", { name: "Show inline preview" });
    const laneBounds = container.getBoundingClientRect();
    const openBounds = open.element().getBoundingClientRect();
    const toggleBounds = toggle.element().getBoundingClientRect();
    expect(container.scrollWidth).toBe(container.clientWidth);
    expect(titleElement.clientWidth).toBeGreaterThan(0);
    expect(titleElement.scrollWidth).toBeGreaterThan(titleElement.clientWidth);
    expect(getComputedStyle(titleElement).textOverflow).toBe("ellipsis");
    expect(openBounds.left).toBeGreaterThanOrEqual(laneBounds.left);
    expect(toggleBounds.left).toBeGreaterThanOrEqual(openBounds.right);
    expect(toggleBounds.right).toBeLessThanOrEqual(laneBounds.right);

    await userEvent.click(open);
    await expect.element(open).toHaveAttribute("aria-current", "true");
    await userEvent.click(toggle);
    await expect.element(screen.getByTitle(title)).toBeVisible();
    expect(container.scrollWidth).toBe(container.clientWidth);
    await userEvent.click(screen.getByRole("button", { name: "Hide inline preview" }));
    await expect.element(screen.getByTitle(title)).not.toBeInTheDocument();
  });
});
