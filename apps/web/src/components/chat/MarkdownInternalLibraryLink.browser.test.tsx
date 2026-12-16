import { userEvent } from "vite-plus/test/browser";
import { describe, expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { MarkdownInternalLibraryLink } from "./MarkdownInternalLibraryLink";

const ROUTE = `/library?open=${encodeURIComponent('["e","a","t","i"]')}`;

function link() {
  return (
    <MarkdownInternalLibraryLink
      routeHref={ROUTE}
      href="https://evil.test/library"
      target="_blank"
      rel="opener"
    >
      Open page
    </MarkdownInternalLibraryLink>
  );
}

describe("MarkdownInternalLibraryLink", () => {
  it("rebuilds the native href and navigates in the app on a plain click", async () => {
    await using screen = await render(link());
    const anchor = screen.container.querySelector("a")!;
    await vi.waitFor(() => expect(anchor.getAttribute("href")).toBe(ROUTE));
    expect(anchor.hasAttribute("target")).toBe(false);
    await userEvent.click(anchor);
    await vi.waitFor(() => {
      expect(screen.router!.state.location.pathname).toBe("/library");
      expect(screen.router!.state.location.search).toEqual({ open: ["e", "a", "t", "i"] });
    });
  });

  it("leaves a Ctrl click to the browser on the web, with the safe href", async () => {
    await using screen = await render(link());
    const anchor = screen.container.querySelector("a")!;
    let prevented: boolean | null = null;
    anchor.addEventListener("click", (event) => {
      prevented = event.defaultPrevented;
      event.preventDefault();
    });
    await userEvent.keyboard("{Control>}");
    await userEvent.click(anchor);
    await userEvent.keyboard("{/Control}");
    expect(prevented).toBe(false);
    expect(screen.router!.state.location.pathname).toBe("/");
    expect(anchor.getAttribute("href")).toBe(ROUTE);
  });
});
