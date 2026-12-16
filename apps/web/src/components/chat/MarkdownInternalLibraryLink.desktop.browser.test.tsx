import {
  createHashHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { userEvent } from "vite-plus/test/browser";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { MarkdownInternalLibraryLink } from "./MarkdownInternalLibraryLink";

vi.mock(import("../../env"), async (importOriginal) => ({
  ...(await importOriginal()),
  isElectron: true,
}));

const ROUTE = `/library?open=${encodeURIComponent('["e","a","t","i"]')}`;

it("uses the hash href and keeps modified clicks inside the desktop app", async () => {
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <MarkdownInternalLibraryLink routeHref={ROUTE} href="https://evil.test/library">
          Open page
        </MarkdownInternalLibraryLink>
      ),
    }),
    history: createHashHistory(),
    disableGlobalCatchBoundary: true,
  });
  await using screen = await render(<RouterProvider router={router} />, { router: false });
  const anchor = screen.container.querySelector("a")!;
  await vi.waitFor(() => expect(anchor.getAttribute("href")?.endsWith(`#${ROUTE}`)).toBe(true));
  await userEvent.keyboard("{Control>}");
  await userEvent.click(anchor);
  await userEvent.keyboard("{/Control}");
  await vi.waitFor(() => expect(router.state.location.pathname).toBe("/library"));
  expect(window.location.hash).toBe(`#${ROUTE}`);
  const aux = new MouseEvent("auxclick", { button: 1, bubbles: true, cancelable: true });
  anchor.dispatchEvent(aux);
  expect(aux.defaultPrevented).toBe(true);
  window.location.hash = "";
});
