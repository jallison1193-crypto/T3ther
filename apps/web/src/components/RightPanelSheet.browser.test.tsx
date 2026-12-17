import { expect, it, vi } from "vite-plus/test";
import { cdp, page, userEvent } from "vite-plus/test/browser";

import "~/index.css";

import { render } from "../../test/render";
import { RightPanelSheet } from "./RightPanelSheet";

it("uses full width with safe-area padding and a back button on phones, and stays compact on desktop", async () => {
  const onClose = vi.fn();
  await page.viewport(393, 852);
  await using _screen = await render(
    <RightPanelSheet open animationDurationMs={0} onClose={onClose}>
      <div>Panel content</div>
    </RightPanelSheet>,
  );

  const dialog = page.getByRole("dialog");
  await expect.element(dialog).toBeVisible();
  expect(dialog.element().getBoundingClientRect().width).toBeGreaterThanOrEqual(392);

  const safeContainer = dialog.element().querySelector("[data-right-panel-sheet]");
  expect(safeContainer?.className).toContain("pt-safe");
  expect(safeContainer?.className).toContain("pb-safe");
  expect(safeContainer?.className).toContain("pr-safe");

  const backButton = page.getByRole("button", { name: "Back" });
  await expect.element(backButton).toBeVisible();
  expect(backButton.element().getBoundingClientRect().height).toBeGreaterThanOrEqual(44);

  await userEvent.click(backButton);
  expect(onClose).toHaveBeenCalledTimes(1);

  await page.viewport(375, 667);
  await vi.waitFor(() => {
    expect(dialog.element().getBoundingClientRect().width).toBeGreaterThanOrEqual(374);
  });

  // Between phone and desktop the sheet keeps its narrow-window width.
  await page.viewport(700, 800);
  await vi.waitFor(() => {
    expect(dialog.element().getBoundingClientRect().width).toBe(384);
  });

  await page.viewport(1280, 800);
  await vi.waitFor(() => {
    expect(dialog.element().getBoundingClientRect().width).toBeLessThanOrEqual(450);
  });
  await expect.element(backButton).not.toBeInTheDocument();
});

it("focuses the sheet, not its first field, on touch so the keyboard stays down", async () => {
  const session = cdp() as unknown as { send: (method: string, params: object) => Promise<void> };
  await session.send("Emulation.setTouchEmulationEnabled", { enabled: true, maxTouchPoints: 5 });
  await using _touch = {
    [Symbol.asyncDispose]: () =>
      session.send("Emulation.setTouchEmulationEnabled", { enabled: false }),
  };
  await using _screen = await render(
    <RightPanelSheet open animationDurationMs={0} onClose={() => {}}>
      <input aria-label="Search panel" />
    </RightPanelSheet>,
  );
  await expect.element(page.getByRole("dialog")).toHaveFocus();
});
