import type { ContextMenuSource } from "@t3tools/contracts";
import { EllipsisIcon } from "lucide-react";
import type { PointerEvent } from "react";

import { contextMenuSourceOf } from "../../contextMenuSource";
import { Button } from "../ui/button";

const stopPointerDown = (event: PointerEvent) => event.stopPropagation();

/**
 * Opens a row's context menu on touch. iOS sends no contextmenu event for a long-press, and a
 * finger has no hover to reveal the row's own controls.
 */
export function SidebarRowMenuButton({
  label,
  size = "icon-micro",
  onOpen,
}: {
  readonly label: string;
  readonly size?: "icon-micro" | "icon-xs";
  readonly onOpen: (position: { x: number; y: number }, source: ContextMenuSource) => void;
}) {
  return (
    <Button
      size={size}
      variant="ghost-muted"
      className="hidden pointer-coarse:inline-flex"
      aria-label={label}
      aria-haspopup="menu"
      // Keeps the press from starting a row drag.
      onPointerDown={stopPointerDown}
      onClick={(event) => {
        event.preventDefault();
        event.stopPropagation();
        const bounds = event.currentTarget.getBoundingClientRect();
        onOpen({ x: bounds.left, y: bounds.bottom }, contextMenuSourceOf(event));
      }}
    >
      <EllipsisIcon aria-hidden />
    </Button>
  );
}
