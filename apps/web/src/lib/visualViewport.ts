const KEYBOARD_THRESHOLD = 150;

const VIEWPORT_PROPERTIES = [
  "--visual-viewport-height",
  "--visual-viewport-top",
  "--visual-viewport-page-top",
] as const;

// Only iOS WebKit knows this property, and only its keyboard overlays the page.
// Other engines honor `interactive-widget=resizes-content`.
function isIosWebKit() {
  return typeof CSS !== "undefined" && CSS.supports("-webkit-touch-callout", "none");
}

/**
 * Publishes the area left above the iOS keyboard on the root element, where
 * index.css fits the shell to it. Returns the cleanup.
 */
export function trackVisualViewport(win: Window = window, isIos = isIosWebKit()): () => void {
  const viewport = win.visualViewport;
  if (!isIos || !viewport) return () => {};
  const root = win.document.documentElement;
  let open = false;

  const clear = () => {
    open = false;
    root.removeAttribute("data-keyboard-viewport");
    for (const property of VIEWPORT_PROPERTIES) root.style.removeProperty(property);
  };

  const sync = () => {
    // A pinch zoom shrinks the visual viewport too.
    const keyboardUp =
      win.matchMedia("(pointer: coarse)").matches &&
      Math.abs(viewport.scale - 1) < 0.01 &&
      root.clientHeight - viewport.height > KEYBOARD_THRESHOLD;
    if (keyboardUp) {
      open = true;
      const [height, top, pageTop] = VIEWPORT_PROPERTIES;
      root.style.setProperty(height, `${viewport.height}px`);
      root.style.setProperty(top, `${viewport.offsetTop}px`);
      root.style.setProperty(pageTop, `${viewport.pageTop}px`);
      root.setAttribute("data-keyboard-viewport", "");
    } else if (open) {
      clear();
      // Safari can leave the page scrolled after the keyboard closes.
      win.scrollTo(0, 0);
    }
  };

  viewport.addEventListener("resize", sync);
  viewport.addEventListener("scroll", sync);
  sync();

  return () => {
    viewport.removeEventListener("resize", sync);
    viewport.removeEventListener("scroll", sync);
    clear();
  };
}
