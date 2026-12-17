import { BriefcaseBusinessIcon, CodeXmlIcon } from "lucide-react";
import { useGT } from "gt-react";

import { useClientSettings } from "~/hooks/useSettings";
import { cn } from "~/lib/utils";
import { useQuietThreadShells, useServerConfigs } from "~/state/entities";
import { waitingSpacesForNeedsYou } from "../spaceRail/needsYou.logic";
import { navigateToSpace } from "../spaceRail/spaceNavigation";
import { useSidebarModeTabs } from "./useSidebarModeTabs";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";

export function SidebarModeToggle() {
  const gt = useGT();
  const { effectiveModeFilter } = useSidebarModeTabs();
  const waitingDotsEnabled = useClientSettings((settings) => settings.sidebarNeedsYouEnabled);
  const threads = useQuietThreadShells();
  const configs = useServerConfigs();
  const waiting = waitingDotsEnabled
    ? waitingSpacesForNeedsYou(threads, (id) => configs.get(id)?.settings)
    : null;
  const modes = [
    { mode: "code", label: gt`Code`, Icon: CodeXmlIcon },
    { mode: "work", label: gt`Work`, Icon: BriefcaseBusinessIcon },
  ] as const;

  return (
    <div
      role="group"
      aria-label={gt`Thread mode`}
      className="relative z-10 flex shrink-0 items-center gap-px rounded-(--control-radius) border border-sidebar-border bg-sidebar-control-surface p-0.5 [-webkit-app-region:no-drag]"
    >
      {modes.map(({ mode, label, Icon }) => (
        <SharedTooltipTrigger
          key={mode}
          label={label}
          render={
            <button
              type="button"
              aria-label={waiting?.has(mode) ? gt`${{ space: label }} (waiting on you)` : label}
              aria-pressed={effectiveModeFilter === mode}
              onClick={() => navigateToSpace(mode)}
              className={cn(
                "relative grid h-6 w-7 cursor-pointer place-items-center rounded-sm pointer-coarse:h-11 pointer-coarse:min-w-11 sidebar-mobile:flex sidebar-mobile:w-auto sidebar-mobile:items-center sidebar-mobile:justify-center sidebar-mobile:gap-1 sidebar-mobile:px-2 text-sidebar-muted-foreground outline-none hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring",
                effectiveModeFilter === mode && "bg-sidebar-row-selected text-sidebar-foreground",
              )}
            >
              <Icon aria-hidden className="size-3.5" />
              <span aria-hidden className="hidden text-xs font-medium sidebar-mobile:inline">
                {label}
              </span>
              {waiting?.has(mode) ? (
                <span
                  aria-hidden
                  data-waiting-dot=""
                  className="absolute right-0.5 top-0.5 size-1.5 rounded-full bg-warning"
                />
              ) : null}
            </button>
          }
        />
      ))}
    </div>
  );
}
