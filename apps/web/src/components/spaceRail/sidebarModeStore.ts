import { create } from "zustand";

import type { SidebarTabOverride } from "../sidebar/sidebarMode.logic";

interface SidebarModeState {
  readonly tabOverride: SidebarTabOverride | null;
  readonly selectMode: (override: SidebarTabOverride) => void;
}

export const useSidebarModeStore = create<SidebarModeState>((set) => ({
  tabOverride: null,
  selectMode: (tabOverride) => set({ tabOverride }),
}));
