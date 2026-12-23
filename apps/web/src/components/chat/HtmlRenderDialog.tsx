import type { ScopedThreadRef } from "@t3tools/contracts";
import {
  HTML_RENDER_COLUMN_WIDTH,
  htmlRenderFileName,
  htmlRenderFitHeight,
  type HtmlRenderReference,
} from "@t3tools/shared/htmlRender";
import { T, useGT } from "gt-react";
import { DownloadIcon, MinusIcon, PencilIcon, PlusIcon, XIcon } from "lucide-react";
import { useRef, useState, type ReactNode } from "react";

import { observeResize } from "~/lib/observeResize";
import { textDirection } from "~/textDirection";
import { cn } from "~/lib/utils";

import { HtmlRenderDocument } from "../files/BrowserDocumentFrame";
import { downloadHtmlPage } from "../media/mediaContent";
import { Button } from "../ui/button";
import { Dialog, DialogPopup, DialogTitle } from "../ui/dialog";
import { toastManager } from "../ui/toast";

export function HtmlRenderDialog(props: {
  readonly src?: string | undefined;
  readonly htmlRender: HtmlRenderReference;
  readonly threadRef?: ScopedThreadRef | undefined;
  readonly onComplete?: () => void;
  readonly onClose: () => void;
  readonly onAskForChanges?: (() => void) | undefined;
  readonly onEdit?: (() => void) | undefined;
  readonly notice?: ReactNode;
  readonly toolbarAction?: ReactNode;
  readonly panel?: ReactNode;
  readonly placeholder?: ReactNode;
  readonly previewDetached?: boolean;
}) {
  const gt = useGT();
  const { title } = props.htmlRender;
  const { src } = props;
  const [zoom, setZoom] = useState(1);
  const previewRef = useRef<HTMLIFrameElement>(null);
  const [width, setWidth] = useState(HTML_RENDER_COLUMN_WIDTH);
  // A callback ref, since the popup can mount after this component's first commit.
  const measureBox = (box: HTMLDivElement) => {
    setWidth(box.clientWidth);
    return observeResize(box, ([entry]) => {
      // Rounded like clientWidth, so the two writes agree at fractional widths.
      if (entry) setWidth(Math.round(entry.contentRect.width));
    });
  };
  const [contentHeight, setContentHeight] = useState<number>();
  // Zoom divides the page's layout width, so the page reflows to fill the card
  // at every level, and the frame is as tall as the page so only the card scrolls.
  const height = htmlRenderFitHeight(props.htmlRender, width / zoom, contentHeight);
  const download = () => {
    if (!src) return;
    void downloadHtmlPage(src, htmlRenderFileName(title)).catch((cause: unknown) => {
      console.error(cause);
      toastManager.add({ type: "error", title: gt`Could not download the page.` });
    });
  };
  return (
    <Dialog open onOpenChange={(open) => !open && props.onClose()}>
      <DialogPopup
        variant="media"
        showCloseButton={false}
        bottomStickOnMobile={false}
        fullscreenOnMobile
        className="row-start-1"
        initialFocus={previewRef}
      >
        <DialogTitle className="sr-only">{gt`Expanded ${{ title }} preview`}</DialogTitle>
        {/* 1144px is the widest the server measures a page; pages are written for the reply column and stretch badly beyond it. */}
        <div className="relative w-[min(92vw,1176px)] sidebar-mobile:flex sidebar-mobile:w-full sidebar-mobile:min-h-0 sidebar-mobile:flex-1 sidebar-mobile:flex-col sidebar-mobile:bg-background">
          <div className="absolute -top-10 right-0 z-20 sidebar-mobile:static sidebar-mobile:flex sidebar-mobile:shrink-0 sidebar-mobile:items-center sidebar-mobile:gap-2 sidebar-mobile:border-b sidebar-mobile:pt-safe sidebar-mobile:pr-safe sidebar-mobile:pl-safe">
            <h2
              dir={textDirection(title)}
              className="hidden text-sm font-semibold text-foreground sidebar-mobile:ms-3 sidebar-mobile:line-clamp-2 sidebar-mobile:min-w-0 sidebar-mobile:flex-1 sidebar-mobile:wrap-anywhere"
            >
              {title}
            </h2>
            <Button
              aria-label={gt`Close`}
              size="icon-xs"
              variant="media-close"
              className="sidebar-mobile:me-3 sidebar-mobile:min-h-11 sidebar-mobile:min-w-11"
              onClick={props.onClose}
            >
              <XIcon />
            </Button>
          </div>
          <div
            className={cn(
              "max-h-[min(86vh,calc(100dvh-160px))] overflow-hidden rounded-lg bg-background shadow-2xl ring-1 ring-border/70",
              "sidebar-mobile:h-auto sidebar-mobile:max-h-none sidebar-mobile:min-h-0 sidebar-mobile:flex-1 sidebar-mobile:rounded-none sidebar-mobile:pl-safe sidebar-mobile:pr-safe sidebar-mobile:shadow-none sidebar-mobile:ring-0",
              props.panel &&
                "grid h-[min(86vh,calc(100dvh-160px))] grid-rows-[minmax(0,2fr)_minmax(0,3fr)] lg:grid-cols-[minmax(0,1fr)_21rem] lg:grid-rows-1",
            )}
          >
            {/* Keep the measured width fixed when a page reflows just enough to toggle the scrollbar. */}
            <div className="max-h-[min(86vh,calc(100dvh-160px))] min-w-0 scrollbar-gutter-stable overflow-y-auto overscroll-contain p-4 sidebar-mobile:h-full sidebar-mobile:max-h-none sidebar-mobile:p-0">
              <div ref={measureBox}>
                {src && !props.previewDetached ? (
                  <div style={{ zoom, height }}>
                    <HtmlRenderDocument
                      key={src}
                      frameRef={previewRef}
                      src={src}
                      title={title}
                      threadRef={props.threadRef}
                      className="block size-full outline-none"
                      onContentHeight={setContentHeight}
                      {...(props.onComplete ? { onComplete: props.onComplete } : {})}
                      onUnhandledEscape={props.onClose}
                    />
                  </div>
                ) : (
                  props.placeholder
                )}
              </div>
            </div>
            {props.panel ? (
              <div className="min-w-0 overflow-y-auto overscroll-contain border-t lg:border-s lg:border-t-0">
                {props.panel}
              </div>
            ) : null}
          </div>
          <div className="sidebar-mobile:shrink-0 sidebar-mobile:bg-black/85 sidebar-mobile:pr-safe sidebar-mobile:pb-(--app-safe-bottom) sidebar-mobile:pl-safe">
            {props.notice ? (
              <div
                role="status"
                className="mt-2 flex min-w-0 items-center justify-center gap-2 text-xs text-white/80 sidebar-mobile:flex-wrap sidebar-mobile:px-2"
              >
                {props.notice}
              </div>
            ) : null}
            <div className="mt-2 flex min-w-0 flex-wrap items-center justify-center gap-x-3 gap-y-1 text-xs text-white/80 sidebar-mobile:px-2 sidebar-mobile:pb-2">
              <span className="min-w-0 truncate sidebar-mobile:hidden" dir={textDirection(title)}>
                {title}
              </span>
              <div className="flex flex-wrap items-center justify-center gap-1">
                <div className="contents sidebar-mobile:flex sidebar-mobile:gap-1">
                  <Button
                    aria-label={gt`Zoom out`}
                    size="icon-sm"
                    variant="overlay"
                    disabled={!src || props.previewDetached || zoom === 0.5}
                    onClick={() => setZoom((value) => value - 0.25)}
                  >
                    <MinusIcon />
                  </Button>
                  <Button
                    aria-label={gt`Reset zoom`}
                    size="sm"
                    variant="overlay"
                    disabled={!src || props.previewDetached}
                    onClick={() => setZoom(1)}
                  >
                    {Math.round(zoom * 100)}%
                  </Button>
                  <Button
                    aria-label={gt`Zoom in`}
                    size="icon-sm"
                    variant="overlay"
                    disabled={!src || props.previewDetached || zoom === 2}
                    onClick={() => setZoom((value) => value + 0.25)}
                  >
                    <PlusIcon />
                  </Button>
                </div>
                <Button size="sm" variant="overlay" disabled={!src} onClick={download}>
                  <DownloadIcon />
                  <span className="sidebar-mobile:sr-only">
                    <T>Download HTML</T>
                  </span>
                </Button>
                {props.onEdit ? (
                  <Button size="sm" variant="overlay" onClick={props.onEdit}>
                    <PencilIcon />
                    <span className="sidebar-mobile:sr-only">
                      <T>Edit</T>
                    </span>
                  </Button>
                ) : null}
                {props.onAskForChanges ? (
                  <Button size="sm" variant="overlay" onClick={props.onAskForChanges}>
                    <T>Ask for changes</T>
                  </Button>
                ) : null}
                {props.toolbarAction}
              </div>
            </div>
          </div>
        </div>
      </DialogPopup>
    </Dialog>
  );
}
