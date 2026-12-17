import { T } from "gt-react";
import { ArrowLeftIcon } from "lucide-react";
import { createContext, useState, type ReactNode } from "react";

import { Button } from "./ui/button";
import { Sheet, SheetHeader, SheetPopup, SheetTitle } from "./ui/sheet";

/** The phone sheet's Back bar, where a pane puts the header action the sheet hides. */
export const RightPanelSheetBarContext = createContext<HTMLElement | null>(null);

export function RightPanelSheet(props: {
  animationDurationMs: number;
  children: ReactNode;
  open: boolean;
  onClose: () => void;
}) {
  const [barActions, setBarActions] = useState<HTMLDivElement | null>(null);
  return (
    <Sheet
      open={props.open}
      onOpenChange={(open, eventDetails) => {
        if (open) return;
        // Base UI's dismiss handler fires on held Esc repeats after a nested popup closes.
        if (eventDetails.reason === "escape-key" && eventDetails.event.repeat) {
          return eventDetails.cancel();
        }
        props.onClose();
      }}
    >
      <SheetPopup
        transitionDurationMs={props.animationDurationMs}
        side="right"
        showCloseButton={false}
        keepMounted
        className="w-[min(42vw,28rem)] min-w-80 max-w-[28rem] max-[760px]:w-[min(88vw,24rem)] max-[760px]:min-w-0 max-sm:w-full max-sm:max-w-none max-sm:min-w-0 wco:mt-(--workspace-topbar-height) wco:h-[calc(100%-var(--workspace-topbar-height))] wco:max-h-[calc(100%-var(--workspace-topbar-height))]"
      >
        <SheetHeader className="sr-only">
          <SheetTitle>
            <T>Workspace panel</T>
          </SheetTitle>
        </SheetHeader>
        <div
          data-right-panel-sheet=""
          className="flex h-full min-h-0 min-w-0 flex-1 flex-col bg-background pt-safe pb-safe pr-safe max-sm:pl-safe [--app-safe-bottom:0px]"
        >
          <div className="flex shrink-0 items-center border-b border-border/60 px-2 py-0.5 sm:hidden">
            <Button variant="ghost" size="sm-touch" onClick={props.onClose}>
              <ArrowLeftIcon />
              <T>Back</T>
            </Button>
            <div ref={setBarActions} className="ml-auto flex" />
          </div>
          <RightPanelSheetBarContext value={barActions}>
            <div className="flex min-h-0 min-w-0 flex-1 flex-col">{props.children}</div>
          </RightPanelSheetBarContext>
        </div>
      </SheetPopup>
    </Sheet>
  );
}
