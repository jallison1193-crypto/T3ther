import { cdp, page } from "vite-plus/test/browser";
import { describe, expect, it } from "vite-plus/test";

import "~/index.css";

import { render } from "../test/render";
import { Input } from "./components/ui/input";
import { SIDEBAR_MOBILE_QUERY, SidebarProvider, useSidebar } from "./components/ui/sidebar";

interface TouchEmulation {
  send: (
    method: "Emulation.setTouchEmulationEnabled",
    params: { enabled: boolean; maxTouchPoints?: number },
  ) => Promise<void>;
}

const setTouch = (enabled: boolean) =>
  (cdp() as unknown as TouchEmulation).send("Emulation.setTouchEmulationEnabled", {
    enabled,
    ...(enabled ? { maxTouchPoints: 5 } : {}),
  });

async function emulateTouch(enabled: boolean) {
  await setTouch(enabled);
  return {
    [Symbol.asyncDispose]: async () => {
      await setTouch(false);
      await page.viewport(1280, 800);
    },
  };
}

function Probe() {
  const { isMobile } = useSidebar();
  return (
    <>
      <output>{isMobile ? "sheet" : "docked"}</output>
      <span data-testid="mobile-only" className="hidden sidebar-mobile:block">
        mobile
      </span>
      <span data-testid="desktop-only" className="hidden sidebar-desktop:block">
        desktop
      </span>
      <Input aria-label="Search" size="sm" />
      <textarea aria-label="Note" className="text-xs" />
    </>
  );
}

async function layoutAt(width: number, height: number) {
  await page.viewport(width, height);
  const screen = await render(
    <SidebarProvider>
      <Probe />
    </SidebarProvider>,
    { router: false /* no routes involved */ },
  );
  const display = (testId: string) =>
    getComputedStyle(screen.container.querySelector(`[data-testid="${testId}"]`)!).display;
  const fontSize = (selector: string) =>
    Number.parseFloat(getComputedStyle(screen.container.querySelector(selector)!).fontSize);
  return {
    screen,
    layout: screen.container.querySelector("output")!.textContent,
    mobileVariant: display("mobile-only") === "block",
    desktopVariant: display("desktop-only") === "block",
    inputSize: fontSize("input"),
    textareaSize: fontSize("textarea"),
  };
}

describe("touch layout", () => {
  it.each([
    { name: "phone portrait", touch: true, width: 393, height: 852, mobile: true },
    { name: "phone landscape", touch: true, width: 852, height: 393, mobile: true },
    { name: "tablet landscape", touch: true, width: 1180, height: 820, mobile: false },
    { name: "short desktop window", touch: false, width: 1280, height: 420, mobile: false },
    { name: "narrow desktop window", touch: false, width: 700, height: 800, mobile: true },
  ])("lays out a $name", async ({ touch, width, height, mobile }) => {
    await using _touch = await emulateTouch(touch);
    const result = await layoutAt(width, height);
    await using _screen = result.screen;

    expect(window.matchMedia("(pointer: coarse)").matches).toBe(touch);
    expect(window.matchMedia(SIDEBAR_MOBILE_QUERY).matches).toBe(mobile);
    expect(result.layout).toBe(mobile ? "sheet" : "docked");
    expect(result.mobileVariant).toBe(mobile);
    expect(result.desktopVariant).toBe(!mobile);
    // iOS zooms into a focused field under 16px, at any width.
    if (touch) {
      expect(result.inputSize).toBeGreaterThanOrEqual(16);
      expect(result.textareaSize).toBeGreaterThanOrEqual(16);
    } else {
      expect(result.textareaSize).toBeLessThan(16);
    }
  });
});
