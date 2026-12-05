import { expect, it } from "vite-plus/test";

import { resolveSidebarEffectiveMode } from "../sidebar/sidebarMode.logic";
import { useSidebarModeStore } from "./sidebarModeStore";

it("shares a space selection between subscribers and scopes its override to the current route", () => {
  useSidebarModeStore.setState(useSidebarModeStore.getInitialState(), true);
  using cleanup = new DisposableStack();
  cleanup.defer(() => useSidebarModeStore.setState(useSidebarModeStore.getInitialState(), true));
  const observed: Array<string | undefined> = [];
  cleanup.defer(useSidebarModeStore.subscribe((state) => observed.push(state.tabOverride?.mode)));

  useSidebarModeStore.getState().selectMode({ routeKey: "bot:1", mode: "work" });
  expect(observed).toEqual(["work"]);
  const state = useSidebarModeStore.getState();
  const input = {
    savedMode: "code",
    botsEnabled: true,
    isBotRoute: true,
    tabOverride: state.tabOverride,
  } as const;
  expect(resolveSidebarEffectiveMode({ ...input, routeKey: "bot:1" })).toBe("work");
  expect(resolveSidebarEffectiveMode({ ...input, routeKey: "bot:2" })).toBe("bots");
});
