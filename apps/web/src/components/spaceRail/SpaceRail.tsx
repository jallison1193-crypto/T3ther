import { useLocation, useNavigate } from "@tanstack/react-router";
import { useGT } from "gt-react";
import {
  BotIcon,
  BriefcaseBusinessIcon,
  CodeXmlIcon,
  FolderKanbanIcon,
  LibraryIcon,
} from "lucide-react";
import { useState } from "react";

import { useAnyBotsEnabled } from "~/bots/useBots";
import { dispatchCommandPalette } from "~/commandPaletteStore";
import { persistClientSettingsPatch, useClientSettings } from "~/hooks/useSettings";
import { useStableCallback } from "~/hooks/useStableCallback";
import { cn } from "~/lib/utils";
import { registerCommands } from "~/shortcuts/dispatcher";
import { useQuietThreadShells, useServerConfigs } from "~/state/entities";
import { isProjectsRoute } from "../projects/projectsPage.logic";
import { SidebarUtilityMenu } from "../sidebar/SidebarChrome";
import { useNavigateToMainApp } from "../sidebar/mainAppLocation";
import { useSidebarModeTabs } from "../sidebar/useSidebarModeTabs";
import { SharedTooltipTrigger } from "../ui/shared-tooltip";
import { SidebarMenu, SidebarMenuButton, SidebarMenuItem, useSidebar } from "../ui/sidebar";
import { isLibraryRoute } from "./LibraryDrawer.logic";
import { waitingSpacesForNeedsYou, type WaitingDotSpace } from "./needsYou.logic";
import { registerSpaceNavigation, type Space } from "./spaceNavigation";

export const SPACE_RAIL_WIDTH = 52;
// oxlint-disable-next-line shadcn/no-raw-colors -- Waiting dots use the existing project board waiting status amber.
const WAITING_BADGE_CLASS = "bg-amber-500 dark:bg-amber-300/90";

export function SpaceRail({ placement }: { readonly placement: "desktop" | "sheet" }) {
  const { isMobile } = useSidebar();
  if (isMobile !== (placement === "sheet")) return null;
  return <SpaceRailContent />;
}

function SpaceRailContent() {
  const gt = useGT();
  const botsEnabled = useAnyBotsEnabled();
  const threads = useQuietThreadShells();
  const serverConfigs = useServerConfigs();
  const waitingDotsEnabled = useClientSettings((settings) => settings.sidebarNeedsYouEnabled);
  const waitingSpaces = waitingDotsEnabled
    ? waitingSpacesForNeedsYou(
        threads,
        (environmentId) => serverConfigs.get(environmentId)?.settings,
      )
    : new Set<WaitingDotSpace>();
  const { effectiveModeFilter, selectMode } = useSidebarModeTabs();
  const navigate = useNavigate();
  const navigateToMainApp = useNavigateToMainApp();
  const onProjectsRoute = useLocation({
    select: (location) => isProjectsRoute(location.pathname),
  });
  const onLibraryRoute = useLocation({
    select: (location) => isLibraryRoute(location.pathname),
  });
  const { isMobile, open, openMobile, setOpen, setOpenMobile } = useSidebar();
  const drawerOpen = isMobile ? openMobile : open;
  const setDrawerOpen = isMobile ? setOpenMobile : setOpen;
  const activeSpace = onProjectsRoute
    ? "projects"
    : onLibraryRoute
      ? "library"
      : effectiveModeFilter;
  const selectSidebarMode = useStableCallback(selectMode);

  const goToSpace = useStableCallback(async (space: Space, toggle = false) => {
    if (space === "bots" && !botsEnabled) return;
    if (toggle && space === activeSpace) {
      setDrawerOpen(!drawerOpen);
      return;
    }
    setDrawerOpen(true);
    if (space === "projects") {
      await navigate({ to: "/projects" });
      return;
    }
    if (space === "library") {
      await navigate({ to: "/library" });
      return;
    }
    selectSidebarMode(space);
    void persistClientSettingsPatch({ sidebarModeFilter: space });
    if (onProjectsRoute || onLibraryRoute) {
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
        "space.projects": command("projects"),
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
    { space: "projects", label: gt`Projects`, icon: FolderKanbanIcon },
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
            const hasWaiting =
              space === "code" || space === "work" || space === "bots"
                ? waitingSpaces.has(space)
                : false;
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
                      aria-label={hasWaiting ? gt`${{ space: label }} (waiting on you)` : label}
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
                {hasWaiting ? (
                  <span
                    aria-hidden="true"
                    data-waiting-dot=""
                    className={cn(
                      "pointer-events-none absolute right-0.5 top-0.5 size-2 rounded-full ring-2 ring-sidebar",
                      WAITING_BADGE_CLASS,
                    )}
                  />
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
