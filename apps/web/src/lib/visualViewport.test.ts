import { describe, expect, it, vi } from "vite-plus/test";

import { trackVisualViewport } from "./visualViewport";

function fixture(options: { coarse?: boolean; ios?: boolean } = {}) {
  const viewport = Object.assign(new EventTarget(), {
    height: 844,
    offsetTop: 0,
    pageTop: 0,
    scale: 1,
  });
  const attributes = new Set<string>();
  const properties = new Map<string, string>();
  const root = {
    clientHeight: 844,
    setAttribute: (name: string) => attributes.add(name),
    removeAttribute: (name: string) => attributes.delete(name),
    style: {
      setProperty: (name: string, value: string) => properties.set(name, value),
      removeProperty: (name: string) => properties.delete(name),
    },
  };
  const scrollTo = vi.fn();
  const win = {
    visualViewport: viewport,
    document: { documentElement: root },
    matchMedia: () => ({ matches: options.coarse ?? true }),
    scrollTo,
  };
  const stop = trackVisualViewport(win as unknown as Window, options.ios ?? true);
  const move = (next: Partial<typeof viewport>, type: "resize" | "scroll" = "resize") => {
    Object.assign(viewport, next);
    viewport.dispatchEvent(new Event(type));
  };
  return { attributes, properties, scrollTo, move, stop };
}

describe("iOS keyboard viewport", () => {
  it("publishes the area above the keyboard and clears it when the keyboard closes", () => {
    const { attributes, properties, scrollTo, move } = fixture();
    expect(attributes.size).toBe(0);

    move({ height: 508 });
    expect([...attributes]).toEqual(["data-keyboard-viewport"]);
    expect(Object.fromEntries(properties)).toEqual({
      "--visual-viewport-height": "508px",
      "--visual-viewport-top": "0px",
      "--visual-viewport-page-top": "0px",
    });
    expect(scrollTo).not.toHaveBeenCalled();

    move({ offsetTop: 120, pageTop: 180 }, "scroll");
    expect(properties.get("--visual-viewport-top")).toBe("120px");
    expect(properties.get("--visual-viewport-page-top")).toBe("180px");

    move({ height: 844, offsetTop: 0, pageTop: 0 });
    expect(attributes.size).toBe(0);
    expect(properties.size).toBe(0);
    expect(scrollTo).toHaveBeenCalledExactlyOnceWith(0, 0);
  });

  it.each([
    ["a toolbar collapsing", {}, { height: 760 }],
    ["a pinch zoom", {}, { height: 422, scale: 2 }],
    ["a mouse-driven window", { coarse: false }, { height: 508 }],
    ["a browser that resizes the page itself", { ios: false }, { height: 508 }],
  ])("leaves the layout alone for %s", (_name, options, next) => {
    const { attributes, properties, scrollTo, move } = fixture(options);
    move(next);
    move(next, "scroll");
    expect(attributes.size).toBe(0);
    expect(properties.size).toBe(0);
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it("removes what it published when stopped", () => {
    const { attributes, properties, move, stop } = fixture();
    move({ height: 508 });
    stop();
    expect(attributes.size).toBe(0);
    expect(properties.size).toBe(0);
    move({ height: 500 });
    expect(attributes.size).toBe(0);
  });
});
