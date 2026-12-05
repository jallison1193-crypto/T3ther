import { create } from "zustand";

import type { SidebarTabOverride } from "../sidebar/sidebarMode.logic";

interface SidebarModeState {
  readonly tabOverride: SidebarTabOverride | null;
  readonly inboxSelected: boolean;
  readonly selectInbox: (selected: boolean) => void;
  readonly selectMode: (override: SidebarTabOverride) => void;
}

export const useSidebarModeStore = create<SidebarModeState>((set) => ({
  tabOverride: null,
  inboxSelected: false,
  selectInbox: (inboxSelected) => set({ inboxSelected }),
  selectMode: (tabOverride) => set({ tabOverride, inboxSelected: false }),
}));
