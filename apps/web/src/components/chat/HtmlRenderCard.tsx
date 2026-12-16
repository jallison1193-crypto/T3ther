import type { EnvironmentId, ScopedThreadRef } from "@t3tools/contracts";
import { htmlRenderFileName, type HtmlRenderReference } from "@t3tools/shared/htmlRender";
import { T, useGT } from "gt-react";
import { AppWindowIcon, ChevronDownIcon } from "lucide-react";
import { useId, useState } from "react";

import { cn } from "~/lib/utils";
import {
  rightPanelHostRef,
  selectActiveRightPanelSurface,
  useRightPanelStore,
} from "~/rightPanelStore";
import type { ChatFileAttachment } from "~/types";

import { Button } from "../ui/button";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { HtmlRenderFrame } from "./HtmlRenderFrame";

/** The right panel's file surface draws an attachment flagged htmlRender as the sandboxed page. */
export function htmlRenderAttachment(htmlRender: HtmlRenderReference): ChatFileAttachment {
  return {
    type: "file",
    id: htmlRender.attachmentId,
    name: htmlRenderFileName(htmlRender.title),
    mimeType: "text/html",
    // Unknown here; the preview then reads the source as a stream and shows no size.
    sizeBytes: 0,
    htmlRender: true,
  };
}

// Rows remount as the timeline virtualizes, so an inline preview stays open across scrolling.
const expandedInline = new Set<string>();

export function HtmlRenderCard(props: {
  readonly environmentId: EnvironmentId;
  readonly htmlRender: HtmlRenderReference;
  readonly threadRef: ScopedThreadRef;
  readonly onOpen: (attachment: ChatFileAttachment) => void;
  readonly onFullscreenChange?: (fullscreen: boolean) => void;
}) {
  const gt = useGT();
  const { attachmentId, title } = props.htmlRender;
  const expandKey = `${props.environmentId}:${attachmentId}`;
  const [expanded, setExpanded] = useState(() => expandedInline.has(expandKey));
  const inlineId = useId();
  const panelRef = rightPanelHostRef(props.threadRef);
  const openInPanel = useRightPanelStore(
    (state) =>
      selectActiveRightPanelSurface(state.byThreadKey, panelRef)?.id ===
      `attachment:${attachmentId}`,
  );
  const toggleInline = () => {
    if (expanded) expandedInline.delete(expandKey);
    else expandedInline.add(expandKey);
    setExpanded(!expanded);
  };
  const inlineLabel = expanded ? gt`Hide inline preview` : gt`Show inline preview`;

  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div
        data-html-render-card
        data-open={openInPanel || undefined}
        className={cn(
          "mx-1 flex w-80 max-w-[calc(100%-0.5rem)] items-center gap-1 rounded-2xl border bg-card py-2 ps-2 pe-1 text-card-foreground",
          openInPanel ? "border-ring/60" : "border-border",
        )}
      >
        <button
          type="button"
          aria-label={gt`Open ${{ title }} beside the chat`}
          aria-current={openInPanel || undefined}
          onClick={() => props.onOpen(htmlRenderAttachment(props.htmlRender))}
          className="group/html-card flex min-w-0 flex-1 cursor-pointer items-center gap-3 rounded-xl text-start focus-visible:ring-2 focus-visible:ring-ring/70 focus-visible:ring-inset focus-visible:outline-none"
        >
          <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground">
            <AppWindowIcon className="size-4" />
          </span>
          <span className="min-w-0 flex-1">
            <span className="block truncate text-sm font-medium group-hover/html-card:underline">
              {title}
            </span>
            <span className="block truncate text-xs text-muted-foreground">
              {openInPanel ? <T>Open beside the chat</T> : <T>Interactive page</T>}
            </span>
          </span>
        </button>
        <SharedTooltipTrigger
          render={
            <Button
              size="icon-xs"
              variant="ghost-muted"
              aria-label={inlineLabel}
              aria-expanded={expanded}
              aria-controls={expanded ? inlineId : undefined}
              onClick={toggleInline}
            />
          }
          label={inlineLabel}
        >
          <ChevronDownIcon
            className={cn("transition-transform duration-150", expanded && "rotate-180")}
          />
        </SharedTooltipTrigger>
      </div>
      {expanded ? (
        <div id={inlineId} className="html-preview-lane min-w-0 px-1">
          <HtmlRenderFrame
            key={attachmentId}
            environmentId={props.environmentId}
            htmlRender={props.htmlRender}
            threadRef={props.threadRef}
            {...(props.onFullscreenChange ? { onFullscreenChange: props.onFullscreenChange } : {})}
          />
        </div>
      ) : null}
    </div>
  );
}
