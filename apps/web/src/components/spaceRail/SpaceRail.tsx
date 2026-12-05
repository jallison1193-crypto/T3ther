import { useLocation, useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import { BotIcon, BriefcaseBusinessIcon, CodeXmlIcon, InboxIcon, LibraryIcon } from "lucide-react";
import { useState } from "react";

import { useAnyBotsEnabled } from "~/bots/useBots";
import { dispatchCommandPalette } from "~/commandPaletteStore";
import { persistClientSettingsPatch } from "~/hooks/useSettings";
import { useStableCallback } from "~/hooks/useStableCallback";
import { cn } from "~/lib/utils";
import { registerCommands } from "~/shortcuts/dispatcher";
import { SidebarUtilityMenu } from "../sidebar/SidebarChrome";
import { useNavigateToMainApp } from "../sidebar/mainAppLocation";
import { useSidebarModeTabs } from "../sidebar/useSidebarModeTabs";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem, useSidebar } from "../ui/sidebar";
import { registerSpaceNavigation, type Space } from "./spaceNavigation";
import { inboxBadgeLabel } from "./InboxDrawer.logic";
import { useSidebarModeStore } from "./sidebarModeStore";
import { useInboxThreads } from "./useInboxThreads";

export const SPACE_RAIL_WIDTH = 52;
// oxlint-disable-next-line shadcn/no-raw-colors -- Inbox uses the existing project board waiting status amber.
const WAITING_BADGE_CLASS = "bg-amber-500 dark:bg-amber-300/90";

export function SpaceRail({ placement }: { readonly placement: "desktop" | "sheet" }) {
  const { isMobile } = useSidebar();
  if (isMobile !== (placement === "sheet")) return null;
  return <SpaceRailContent />;
}

function SpaceRailContent() {
  const gt = useGT();
  const botsEnabled = useAnyBotsEnabled();
  const inboxSelected = useSidebarModeStore((state) => state.inboxSelected);
  const selectInbox = useSidebarModeStore((state) => state.selectInbox);
  const inboxCount = useInboxThreads().length;
  const badge = inboxBadgeLabel(inboxCount);
  const { effectiveModeFilter, selectMode } = useSidebarModeTabs();
  const navigate = useNavigate();
  const navigateToMainApp = useNavigateToMainApp();
  const onLibraryRoute = useLocation({
    select: (location) =>
      location.pathname === "/library" ||
      location.pathname.startsWith("/library/") ||
      /^\/projects\/[^/]+\/library(?:\/|$)/.test(location.pathname),
  });
  const { isMobile, open, openMobile, setOpen, setOpenMobile } = useSidebar();
  const drawerOpen = isMobile ? openMobile : open;
  const setDrawerOpen = isMobile ? setOpenMobile : setOpen;
  const activeSpace = inboxSelected ? "inbox" : onLibraryRoute ? "library" : effectiveModeFilter;
  const selectSidebarMode = useStableCallback(selectMode);

  const goToSpace = useStableCallback(async (space: Space, toggle = false) => {
    if (space === "bots" && !botsEnabled) return;
    if (toggle && space === activeSpace) {
      setDrawerOpen(!drawerOpen);
      return;
    }
    setDrawerOpen(true);
    selectInbox(space === "inbox");
    if (space === "inbox") return;
    if (space === "library") {
      await navigate({ to: "/library" });
      return;
    }
    selectSidebarMode(space);
    void persistClientSettingsPatch({ sidebarModeFilter: space });
    if (onLibraryRoute) {
      await navigateToMainApp();
      selectSidebarMode(space);
    }
  });
  const handleShortcut = useStableCallback((space: Space, event: KeyboardEvent) => {
    if (space === "bots" && !botsEnabled) return false;
    event.preventDefault();
    event.stopPropagation();
    if (!event.repeat) {
      dispatchCommandPalette({ _tag: "SetOpen", open: false });
      void goToSpace(space);
    }
  });
  const [registerNavigation] = useState(() => (node: HTMLElement | null) => {
    if (node === null) return;
    const disposeNavigation = registerSpaceNavigation((space) => void goToSpace(space));
    const command = (space: Space) => (event: KeyboardEvent) => handleShortcut(space, event);
    const disposeCommands = registerCommands(
      {
        "space.inbox": command("inbox"),
        "space.code": command("code"),
        "space.work": command("work"),
        "space.bots": command("bots"),
        "space.library": command("library"),
      },
      { when: (event) => !event.isComposing, capture: true },
    );
    return () => {
      disposeNavigation();
      disposeCommands();
    };
  });
  const spaces = [
    { space: "inbox", label: gt`Inbox`, icon: InboxIcon },
    { space: "code", label: gt`Code`, icon: CodeXmlIcon },
    { space: "work", label: gt`Work`, icon: BriefcaseBusinessIcon },
    ...(botsEnabled ? ([{ space: "bots", label: gt`Bots`, icon: BotIcon }] as const) : []),
    { space: "library", label: gt`Library`, icon: LibraryIcon },
  ] as const;

  return (
    <nav
      ref={registerNavigation}
      aria-label={gt`Spaces`}
      data-space-rail=""
      className={cn(
        "relative z-20 flex h-full w-[52px] shrink-0 flex-col border-r border-sidebar-border bg-sidebar surface-grain text-sidebar-foreground [-webkit-app-region:no-drag]",
        !isMobile && "pt-(--workspace-topbar-height)",
      )}
    >
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto px-2.25 py-2">
        <SidebarMenu>
          {spaces.map(({ space, label, icon: Icon }) => {
            const active = activeSpace === space;
            const tooltip = active
              ? drawerOpen
                ? gt`Hide ${{ space: label }} sidebar`
                : gt`Show ${{ space: label }} sidebar`
              : gt`Go to ${{ space: label }}`;
            return (
              <SidebarMenuItem key={space}>
                <SharedTooltipTrigger
                  render={
                    <SidebarMenuButton
                      size="icon"
                      isActive={active}
                      aria-label={space === "inbox" ? gt`Inbox (${{ count: inboxCount }})` : label}
                      aria-pressed={active}
                      aria-expanded={active && drawerOpen}
                      onClick={() => void goToSpace(space, true)}
                    >
                      <Icon />
                    </SidebarMenuButton>
                  }
                  label={tooltip}
                  side="right"
                />
                {space === "inbox" && badge !== null ? (
                  <span
                    aria-hidden="true"
                    className={cn(
                      "pointer-events-none absolute -right-1 -top-1 flex h-4 min-w-4 items-center justify-center rounded-full px-0.5 text-3xs font-medium tabular-nums text-foreground dark:text-background",
                      WAITING_BADGE_CLASS,
                    )}
                  >
                    {badge}
                  </span>
                ) : null}
              </SidebarMenuItem>
            );
          })}
        </SidebarMenu>
        <div className="mt-auto pt-4">
          <SidebarUtilityMenu />
        </div>
      </div>
    </nav>
  );
}
