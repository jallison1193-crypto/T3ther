import { EnvironmentId, ProjectId, ThreadId, TurnItemId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  libraryEntryKey,
  libraryOpenKeyFromSearch,
  type HtmlLibraryEntry,
} from "../htmlLibrary/htmlLibraryPages";
import {
  isLibraryRoute,
  libraryDrawerEntryHref,
  libraryDrawerRowSubtitle,
  libraryDrawerSections,
} from "./LibraryDrawer.logic";

const envA = EnvironmentId.make("env-a");
const envB = EnvironmentId.make("env-b");

function makeEntry(index: number, overrides: Partial<HtmlLibraryEntry> = {}): HtmlLibraryEntry {
  return {
    environmentId: envA,
    attachmentId: `att-${index}`,
    title: `Page ${index}`,
    height: 300,
    updatedAt: `2026-12-${String(Math.max(1, 25 - index)).padStart(2, "0")}T00:00:00.000Z`,
    itemId: TurnItemId.make(`item-${index}`),
    threadId: ThreadId.make(`thread-${index}`),
    threadTitle: `Thread ${index}`,
    projectId: ProjectId.make(`project-${index}`),
    projectTitle: `Project ${index}`,
    mode: "code",
    pinned: false,
    ...overrides,
  };
}

describe("isLibraryRoute", () => {
  it.each([
    ["/library", true],
    ["/library/", true],
    ["/library/sub", true],
    ["/projects/demo/library", true],
    ["/projects/demo/library/", true],
    ["/", false],
    ["/library-other", false],
    ["/projects/demo/threads", false],
    ["/projects/demo/library2", false],
  ] as const)("matches %s -> %s", (pathname, expected) => {
    expect(isLibraryRoute(pathname)).toBe(expected);
  });
});

describe("libraryDrawerSections", () => {
  it("keeps all pinned entries and caps non-pinned recent entries to 10 without duplicates", () => {
    const pinnedEntries = [
      makeEntry(1, { pinned: true, pinnedAt: "2026-12-05T02:00:00.000Z" }),
      makeEntry(2, { environmentId: envB, pinned: true, pinnedAt: "2026-12-05T01:00:00.000Z" }),
    ];
    const pageEntries = [
      makeEntry(1, { pinned: false }),
      makeEntry(2, { environmentId: envB, pinned: true }),
      ...Array.from({ length: 14 }, (_, index) => makeEntry(index + 3)),
    ];
    const { pinned, recent } = libraryDrawerSections({ pinnedEntries, pageEntries });
    expect(pinned.map((entry) => entry.attachmentId)).toEqual(["att-1", "att-2"]);
    expect(recent).toHaveLength(10);
    expect(recent.map((entry) => entry.attachmentId)).toEqual([
      "att-3",
      "att-4",
      "att-5",
      "att-6",
      "att-7",
      "att-8",
      "att-9",
      "att-10",
      "att-11",
      "att-12",
    ]);
  });

  it("handles empty lists", () => {
    expect(libraryDrawerSections({ pinnedEntries: [], pageEntries: [] })).toEqual({
      pinned: [],
      recent: [],
    });
  });
});

describe("libraryDrawerRowSubtitle", () => {
  it("formats available project and thread titles", () => {
    expect(libraryDrawerRowSubtitle({ projectTitle: "Reports", threadTitle: "Q4" })).toBe(
      "Reports · Q4",
    );
    expect(libraryDrawerRowSubtitle({ projectTitle: "Reports", threadTitle: "" })).toBe("Reports");
    expect(libraryDrawerRowSubtitle({ projectTitle: "", threadTitle: "Q4" })).toBe("Q4");
    expect(libraryDrawerRowSubtitle({ projectTitle: "", threadTitle: "" })).toBe("");
  });
});

describe("libraryDrawerEntryHref", () => {
  it("builds a /library ?open= href preserving mode and clearing view=files", () => {
    const target = { environmentId: envA, attachmentId: "att-1" };
    const key = libraryEntryKey(target);

    const basic = libraryDrawerEntryHref({ pathname: "/library", searchStr: "" }, target);
    expect(basic.startsWith("/library?")).toBe(true);
    expect(libraryOpenKeyFromSearch(basic.slice("/library".length))).toBe(key);

    const withMode = libraryDrawerEntryHref(
      { pathname: "/library", searchStr: "?mode=work" },
      target,
    );
    const withModeParams = new URLSearchParams(withMode.slice("/library".length));
    expect(withModeParams.get("mode")).toBe("work");
    expect(withModeParams.get("open")).toBe(key);

    const fromFiles = libraryDrawerEntryHref(
      { pathname: "/library", searchStr: "?view=files&mode=work" },
      target,
    );
    const fromFilesParams = new URLSearchParams(fromFiles.slice("/library".length));
    expect(fromFilesParams.get("view")).toBeNull();
    expect(fromFilesParams.get("mode")).toBe("work");
    expect(fromFilesParams.get("open")).toBe(key);

    const fromPages = libraryDrawerEntryHref(
      { pathname: "/library", searchStr: "?view=pages&mode=code" },
      target,
    );
    const fromPagesParams = new URLSearchParams(fromPages.slice("/library".length));
    expect(fromPagesParams.get("view")).toBe("pages");
    expect(fromPagesParams.get("mode")).toBe("code");
    expect(fromPagesParams.get("open")).toBe(key);

    const fromProjectLibrary = libraryDrawerEntryHref(
      { pathname: "/projects/demo/library", searchStr: "?mode=work&extra=1" },
      target,
    );
    const fromProjectParams = new URLSearchParams(fromProjectLibrary.slice("/library".length));
    expect(fromProjectLibrary.startsWith("/library?")).toBe(true);
    expect(fromProjectParams.get("mode")).toBe("work");
    expect(fromProjectParams.get("extra")).toBeNull();
    expect(fromProjectParams.get("open")).toBe(key);
  });
});
