import { useGT } from "gt-react";

import { useClientSettings } from "~/hooks/useSettings";
import { useSidebarModeTabs } from "../sidebar/useSidebarModeTabs";
import { SidebarGroup } from "../ui/sidebar";
import { navigateToSpace } from "./spaceNavigation";
import { useInboxThreads } from "./useInboxThreads";

export function InboxLink() {
  const gt = useGT();
  const enabled = useClientSettings((settings) => settings.sidebarNeedsYouEnabled);
  const { effectiveModeFilter } = useSidebarModeTabs();
  const count = useInboxThreads().length;
  if (
    !enabled ||
    count === 0 ||
    (effectiveModeFilter !== "code" && effectiveModeFilter !== "work")
  ) {
    return null;
  }
  return (
    <SidebarGroup>
      <button
        type="button"
        className="cursor-pointer rounded-md px-(--sidebar-row-content-inset) py-1 text-left text-xs text-sidebar-muted-foreground outline-none hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
        onClick={() => navigateToSpace("inbox")}
      >
        {gt`${{ count }} waiting on you`}
      </button>
    </SidebarGroup>
  );
}
