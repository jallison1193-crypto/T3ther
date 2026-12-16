import { EnvironmentId, ProjectId, ThreadId, TurnItemId } from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";

import {
  askForChangesPrompt,
  globalLibrarySources,
  htmlLibraryEntryOverrideChange,
  libraryArtifactKey,
  libraryArtifactKeyFromSearch,
  libraryDirectOpenKey,
  libraryEntriesSignature,
  libraryEntryKey,
  libraryEntryLink,
  libraryOpenKeyFromSearch,
  libraryPageView,
  librarySources,
  libraryUrlWithArtifact,
  libraryUrlWithOpen,
  loadDirectLibraryEntry,
  loadLatestLibraryEntry,
  loadLibraryPages,
  loadPinnedLibraryEntries,
  parseLibraryArtifactKey,
  parseLibraryOpenKey,
  startLibrary,
} from "./htmlLibraryPages";

const first = EnvironmentId.make("first");
const second = EnvironmentId.make("second");
const offline = EnvironmentId.make("offline");
const projectId = ProjectId.make("project");
const threadId = ThreadId.make("thread");

function candidate(day: number, id: string) {
  return {
    updatedAt: `2026-11-${String(day).padStart(2, "0")}T00:00:00.000Z`,
    itemId: TurnItemId.make(id),
  };
}

function entry(
  day: number,
  id: string,
  attachmentId = id,
  overrides: { pinned?: boolean; pinnedAt?: string } = {},
) {
  return {
    ...candidate(day, id),
    attachmentId,
    title: id,
    height: 500,
    projectId,
    projectTitle: "Project",
    threadId,
    threadTitle: "Thread",
    mode: "work" as const,
    pinned: overrides.pinned ?? false,
    ...(overrides.pinnedAt === undefined ? {} : { pinnedAt: overrides.pinnedAt }),
  };
}

it("keeps a stable merged prefix across empty pages, overlapping attachments and failed hosts", async () => {
  const read = vi.fn<Parameters<typeof loadLibraryPages>[2]>();
  read
    .mockResolvedValueOnce({
      entries: [entry(21, "new", "shared"), entry(17, "older")],
      nextCursor: candidate(17, "older"),
    })
    .mockResolvedValueOnce({ entries: [], nextCursor: candidate(19, "candidate") })
    .mockRejectedValueOnce(new Error("Unavailable"))
    .mockResolvedValueOnce({ entries: [entry(16, "duplicate", "shared")], nextCursor: null })
    .mockResolvedValueOnce({
      entries: [entry(18, "remote", "shared")],
      nextCursor: candidate(15, "candidate"),
    })
    .mockResolvedValueOnce({ entries: [], nextCursor: null });

  const initial = startLibrary([
    { environmentId: first },
    { environmentId: second },
    { environmentId: offline },
  ]);
  const page1 = await loadLibraryPages(initial, "work", read);
  expect(libraryPageView(page1)).toMatchObject({
    entries: [{ title: "new", environmentId: first }],
    hasMore: true,
    unavailable: [offline],
  });

  const page2 = await loadLibraryPages(page1, "work", read);
  expect(
    libraryPageView(page2).entries.map(({ title, environmentId }) => [title, environmentId]),
  ).toEqual([
    ["new", first],
    ["remote", second],
    ["older", first],
  ]);
  expect(read.mock.calls.slice(3)).toEqual([
    [first, { mode: "work", cursor: candidate(17, "older") }],
    [second, { mode: "work", cursor: candidate(19, "candidate") }],
  ]);

  const page3 = await loadLibraryPages(page2, "work", read);
  expect(libraryPageView(page3)).toEqual({
    entries: libraryPageView(page2).entries,
    hasMore: false,
    unavailable: [offline],
  });
});

it("sends only the physical project IDs belonging to each environment", async () => {
  const secondProject = ProjectId.make("other");
  const sources = librarySources([
    { environmentId: first, id: projectId },
    { environmentId: second, id: projectId },
    { environmentId: second, id: projectId },
    { environmentId: second, id: secondProject },
  ]);
  const read = vi.fn().mockResolvedValue({ entries: [], nextCursor: null });
  await loadLibraryPages(startLibrary(sources), "code", read);
  expect(read.mock.calls).toEqual([
    [first, { mode: "code", projectIds: [projectId] }],
    [second, { mode: "code", projectIds: [secondProject, projectId] }],
  ]);
});

it("merges pinned entries newest pin first, ignores older servers' unpinned results, and builds override patches", async () => {
  const read = vi.fn<Parameters<typeof loadPinnedLibraryEntries>[2]>();
  read
    .mockResolvedValueOnce({
      entries: [
        entry(20, "older-pin", "a1", { pinned: true, pinnedAt: "2026-11-22T01:00:00.000Z" }),
        entry(21, "from-old-server", "a2", { pinned: false }),
      ],
      nextCursor: null,
    })
    .mockResolvedValueOnce({
      entries: [
        entry(19, "newer-pin", "b1", { pinned: true, pinnedAt: "2026-11-22T02:00:00.000Z" }),
      ],
      nextCursor: null,
    });

  const pinned = await loadPinnedLibraryEntries(
    [{ environmentId: first }, { environmentId: second }],
    "all",
    read,
  );
  expect(pinned.map((item) => [item.environmentId, item.title])).toEqual([
    [second, "newer-pin"],
    [first, "older-pin"],
  ]);
  expect(read.mock.calls).toEqual([
    [first, { mode: "all", pinned: true }],
    [second, { mode: "all", pinned: true }],
  ]);

  const target = { threadId, itemId: TurnItemId.make("item-1") };
  const pinnedRecord = htmlLibraryEntryOverrideChange(target, undefined, {
    kind: "pin",
    pinnedAt: "2026-11-22T03:00:00.000Z",
  });
  expect(pinnedRecord).toEqual({
    threadId,
    itemId: TurnItemId.make("item-1"),
    pinnedAt: "2026-11-22T03:00:00.000Z",
  });
  expect(
    htmlLibraryEntryOverrideChange(target, pinnedRecord ?? undefined, { kind: "unpin" }),
  ).toBeNull();
  const renamed = htmlLibraryEntryOverrideChange(target, pinnedRecord ?? undefined, {
    kind: "rename",
    title: "  Custom  ",
  });
  expect(renamed).toEqual({
    threadId,
    itemId: TurnItemId.make("item-1"),
    title: "Custom",
    pinnedAt: "2026-11-22T03:00:00.000Z",
  });
  expect(htmlLibraryEntryOverrideChange(target, renamed ?? undefined, { kind: "unpin" })).toEqual({
    threadId,
    itemId: TurnItemId.make("item-1"),
    title: "Custom",
  });
  expect(
    htmlLibraryEntryOverrideChange(
      target,
      { threadId, itemId: TurnItemId.make("item-1"), title: "Custom" },
      { kind: "rename", title: null },
    ),
  ).toBeNull();

  expect(askForChangesPrompt("", "Quarterly chart")).toBe('Change the page "Quarterly chart": ');
  expect(askForChangesPrompt("Existing draft", "Quarterly chart")).toBe(
    'Existing draft\nChange the page "Quarterly chart": ',
  );
  expect(askForChangesPrompt("Existing draft\n", "Quarterly chart")).toBe(
    'Existing draft\nChange the page "Quarterly chart": ',
  );
});

it("reads and updates the open search param without losing view, mode, or hash, and builds global sources and signatures", () => {
  const key = libraryEntryKey({ environmentId: first, attachmentId: "att:1" });
  expect(libraryOpenKeyFromSearch("")).toBeNull();
  expect(libraryOpenKeyFromSearch("?open=")).toBeNull();
  const withOpen = libraryUrlWithOpen("/library", "?view=pages&mode=work", "#top", key);
  const queryStart = withOpen.indexOf("?");
  const hashStart = withOpen.indexOf("#");
  const search = withOpen.slice(queryStart, hashStart);
  expect(libraryOpenKeyFromSearch(search)).toBe(key);
  expect(new URLSearchParams(search).get("view")).toBe("pages");
  expect(new URLSearchParams(search).get("mode")).toBe("work");
  expect(withOpen.endsWith("#top")).toBe(true);
  expect(libraryUrlWithOpen("/library", search, "#top", null)).toBe(
    "/library?view=pages&mode=work#top",
  );

  const sources = globalLibrarySources([{ environmentId: second }, { environmentId: first }]);
  expect(sources).toEqual([{ environmentId: first }, { environmentId: second }]);
  const before = libraryEntriesSignature(sources, [
    { environmentId: first, serverConfig: { settings: { htmlLibraryEntries: {} } } },
    { environmentId: second, serverConfig: null },
  ]);
  const after = libraryEntriesSignature(sources, [
    {
      environmentId: first,
      serverConfig: {
        settings: {
          htmlLibraryEntries: {
            a1: { threadId, itemId: TurnItemId.make("item-1"), pinnedAt: "2026-12-05T00:00:00Z" },
          },
        },
      },
    },
    { environmentId: second, serverConfig: null },
  ]);
  expect(after).not.toBe(before);
});

const linkEntry = {
  environmentId: first,
  attachmentId: "att:1",
  threadId,
  itemId: TurnItemId.make("item-1"),
};

it("builds a four-part open key, keeps the two-part one for deduplication, and reads both", () => {
  const key = libraryDirectOpenKey(linkEntry);
  expect(key).toBe(JSON.stringify([first, "att:1", threadId, "item-1"]));
  expect(libraryEntryKey(linkEntry)).toBe(JSON.stringify([first, "att:1"]));
  expect(parseLibraryOpenKey(key)).toEqual({ kind: "direct", target: linkEntry });
  expect(parseLibraryOpenKey(libraryEntryKey(linkEntry))).toEqual({ kind: "legacy" });
  for (const bad of [
    "",
    "not json",
    "{}",
    JSON.stringify([first]),
    JSON.stringify([first, "att", threadId]),
    JSON.stringify([first, "", threadId, "item-1"]),
    JSON.stringify([first, "att", threadId, 7]),
    JSON.stringify([first, "att", threadId, "item-1", "extra"]),
  ]) {
    expect(parseLibraryOpenKey(bad)).toEqual({ kind: "invalid" });
  }
});

it("links to the current library path with only the open key, over http only on the web", () => {
  const key = libraryDirectOpenKey(linkEntry);
  const entry = { ...linkEntry, title: "Plan" };
  const local = new URL(
    libraryEntryLink({
      pathname: "/library",
      entry,
      currentOrigin: "https://app.example",
      desktop: false,
    })!,
  );
  expect(local.origin + local.pathname).toBe("https://app.example/library");
  expect([...local.searchParams]).toEqual([["open", key]]);
  expect(local.hash).toBe("");
  expect(
    libraryEntryLink({
      pathname: "/library",
      entry,
      currentOrigin: "t3code://app",
      desktop: false,
    }),
  ).toBeNull();
});

it("copies a safe app-relative Markdown link on desktop, never the hosted app", () => {
  const entry = { ...linkEntry, attachmentId: "a(b)c", title: "Q3 [plan](https://evil.test) *x*" };
  for (const currentOrigin of ["t3code://app", "http://localhost:5733"]) {
    const link = libraryEntryLink({
      pathname: "/projects/my%20app/library",
      entry,
      currentOrigin,
      desktop: true,
    })!;
    expect(link).not.toContain("app.t3.codes");
    const match = /^\[((?:\\.|[^\]\\])*)\]\(([^()\s]+)\)$/.exec(link);
    expect(match).not.toBeNull();
    expect(match![2]!.startsWith("/projects/my%20app/library?open=")).toBe(true);
    const url = new URL(match![2]!, "http://x");
    expect([...url.searchParams.keys()]).toEqual(["open"]);
    expect(parseLibraryOpenKey(url.searchParams.get("open")!)).toEqual({
      kind: "direct",
      target: { ...entry, title: undefined },
    });
    expect(match![1]).toContain("\\[plan\\]\\(https://evil");
  }
});

it("copies links for project keys that contain slashes, as the router encodes them", () => {
  const entry = { ...linkEntry, title: "Plan" };
  for (const pathname of [
    "/projects/github.com%2Facme%2Fapp/library",
    "/projects/github.com/acme/app/library",
  ]) {
    const link = libraryEntryLink({
      pathname,
      entry,
      currentOrigin: "t3code://app",
      desktop: true,
    });
    expect(link).toMatch(/^\[Plan\]\(\/projects\/github\.com%2Facme%2Fapp\/library\?open=/);
    const web = libraryEntryLink({
      pathname,
      entry,
      currentOrigin: "https://app.example",
      desktop: false,
    });
    expect(web).toMatch(
      /^https:\/\/app\.example\/projects\/github\.com%2Facme%2Fapp\/library\?open=/,
    );
  }
});

it("refuses to build a link for a route that is not a Library page", () => {
  const entry = { ...linkEntry, title: "Plan" };
  for (const pathname of [
    "/settings",
    "/library/../settings",
    "/projects/../library",
    "/projects/%2e%2e/library",
    "//evil.test/library",
    "/library?x=1",
  ]) {
    expect(
      libraryEntryLink({ pathname, entry, currentOrigin: "https://app.example", desktop: false }),
    ).toBeNull();
    expect(
      libraryEntryLink({ pathname, entry, currentOrigin: "t3code://app", desktop: true }),
    ).toBeNull();
  }
});

it("looks a linked page up exactly, with the source's project IDs, and trusts only a full match", async () => {
  const target = {
    environmentId: second,
    attachmentId: "old",
    threadId,
    itemId: TurnItemId.make("old-item"),
  };
  const exact = { threadId, itemId: target.itemId, attachmentId: "old" };
  const sources = librarySources([
    { environmentId: first, id: projectId },
    { environmentId: second, id: projectId },
  ]);
  const read = vi.fn<Parameters<typeof loadDirectLibraryEntry>[2]>();

  // An unpinned page far past the first page is found in one request, and nothing else is read.
  read.mockResolvedValueOnce({
    entries: [entry(1, "old-item", "old")],
    nextCursor: candidate(1, "x"),
  });
  const found = await loadDirectLibraryEntry(sources, target, read);
  expect(found).toMatchObject({
    status: "found",
    entry: { environmentId: second, attachmentId: "old", pinned: false },
  });
  expect(read.mock.calls).toEqual([[second, { mode: "all", projectIds: [projectId], exact }]]);

  // An older server ignores `exact`: a row that differs in any part is not the page.
  for (const other of [
    entry(1, "old-item", "different"),
    entry(1, "different", "old"),
    { ...entry(1, "old-item", "old"), threadId: ThreadId.make("other-thread") },
    { ...entry(1, "old-item", "old"), projectId: ProjectId.make("other-project") },
  ]) {
    read.mockResolvedValueOnce({ entries: [other], nextCursor: null });
    expect(await loadDirectLibraryEntry(sources, target, read)).toEqual({ status: "missing" });
  }

  // A page whose environment has no source, such as one from another account, is never requested.
  read.mockClear();
  expect(
    await loadDirectLibraryEntry(sources, { ...target, environmentId: offline }, read),
  ).toEqual({ status: "missing" });
  expect(read).not.toHaveBeenCalled();

  // An unreachable environment is unavailable, not missing, and a global source sends no project IDs.
  read.mockRejectedValueOnce(new Error("Environment offline"));
  expect(await loadDirectLibraryEntry([{ environmentId: second }], target, read)).toEqual({
    status: "unavailable",
  });
  expect(read).toHaveBeenLastCalledWith(second, { mode: "all", exact });
});

it("parses a two-part artifact key and builds artifact links apart from version links", () => {
  const key = libraryArtifactKey({ environmentId: first, attachmentId: "att-1" });
  expect(key).toBe(JSON.stringify([first, "att-1"]));
  // A page with an artifactId groups by it; one without is its own artifact.
  expect(
    libraryArtifactKey({ environmentId: first, attachmentId: "att-2", artifactId: "att-1" }),
  ).toBe(key);
  expect(parseLibraryArtifactKey(key)).toEqual({ environmentId: first, artifactId: "att-1" });
  for (const bad of [
    "not-json",
    "[]",
    JSON.stringify([first]),
    JSON.stringify([first, ""]),
    JSON.stringify([first, "a".repeat(257)]),
    JSON.stringify([first, "att-1", "thread", "item"]),
  ]) {
    expect(parseLibraryArtifactKey(bad), bad).toBeNull();
  }
  expect(parseLibraryOpenKey(key).kind).toBe("legacy");

  const url = libraryUrlWithArtifact("/library", "?view=pages&open=x", "#top", key);
  const search = url.slice(url.indexOf("?"), url.indexOf("#"));
  expect(libraryArtifactKeyFromSearch(search)).toBe(key);
  expect(libraryOpenKeyFromSearch(search)).toBeNull();
  expect(libraryArtifactKeyFromSearch("?artifact=")).toBeNull();
  expect(libraryUrlWithArtifact("/library", search, "#top", null)).toBe("/library?view=pages#top");
  // Opening a version drops an artifact parameter the same way.
  const reopened = libraryUrlWithOpen("/library", search, "", libraryDirectOpenKey(entryRef()));
  expect(libraryArtifactKeyFromSearch(reopened.slice(reopened.indexOf("?")))).toBeNull();

  const link = (kind: "version" | "latest" | undefined) =>
    libraryEntryLink({
      pathname: "/library",
      entry: { ...entryRef(), title: "Chart" },
      currentOrigin: "http://localhost:3773",
      desktop: false,
      ...(kind === undefined ? {} : { kind }),
    });
  expect(new URL(link("latest")!).searchParams.get("artifact")).toBe(
    JSON.stringify([first, "att-1"]),
  );
  expect(new URL(link("latest")!).searchParams.has("open")).toBe(false);
  expect(new URL(link("version")!).searchParams.has("artifact")).toBe(false);
  expect(link(undefined)).toBe(link("version"));

  function entryRef() {
    return {
      environmentId: first,
      attachmentId: "att-1",
      threadId,
      itemId: TurnItemId.make("item-1"),
    };
  }
});

it("looks a page's latest version up, and reports a mismatch from an older server as missing", async () => {
  const target = { environmentId: second, artifactId: "page" };
  const sources = librarySources([
    { environmentId: first, id: projectId },
    { environmentId: second, id: projectId },
  ]);
  const read = vi.fn<Parameters<typeof loadLatestLibraryEntry>[2]>();

  read.mockResolvedValueOnce({
    entries: [{ ...entry(2, "v2", "att-2"), artifactId: "page" }],
    nextCursor: null,
  });
  expect(await loadLatestLibraryEntry(sources, target, read)).toMatchObject({
    status: "found",
    entry: { environmentId: second, itemId: "v2" },
  });
  expect(read.mock.calls).toEqual([
    [second, { mode: "all", projectIds: [projectId], latest: { artifactId: "page" } }],
  ]);

  // An old page that never had the field is its own artifact.
  read.mockResolvedValueOnce({ entries: [entry(1, "only", "page")], nextCursor: null });
  expect(await loadLatestLibraryEntry(sources, target, read)).toMatchObject({
    status: "found",
    entry: { itemId: "only" },
  });

  // An older server ignores `latest` and answers with its first page: only this artifact counts.
  read.mockResolvedValueOnce({
    entries: [entry(3, "unrelated", "att-9"), { ...entry(2, "other", "att-8"), artifactId: "x" }],
    nextCursor: null,
  });
  expect(await loadLatestLibraryEntry(sources, target, read)).toEqual({ status: "missing" });

  // Another project's row is not this source's page, and an unreachable environment is not missing.
  read.mockResolvedValueOnce({
    entries: [
      { ...entry(2, "v2", "att-2"), artifactId: "page", projectId: ProjectId.make("other") },
    ],
    nextCursor: null,
  });
  expect(await loadLatestLibraryEntry(sources, target, read)).toEqual({ status: "missing" });
  read.mockRejectedValueOnce(new Error("Environment offline"));
  expect(await loadLatestLibraryEntry([{ environmentId: second }], target, read)).toEqual({
    status: "unavailable",
  });
  expect(read).toHaveBeenLastCalledWith(second, { mode: "all", latest: { artifactId: "page" } });

  read.mockClear();
  expect(
    await loadLatestLibraryEntry(sources, { ...target, environmentId: offline }, read),
  ).toEqual({ status: "missing" });
  expect(read).not.toHaveBeenCalled();
});

it("follows an older server's pages to find a linked page, within a bound", async () => {
  const target = { environmentId: second, artifactId: "page" };
  const source = [{ environmentId: second }];
  const read = vi.fn<Parameters<typeof loadLatestLibraryEntry>[2]>();
  const cursor = candidate(2, "m");

  // The older server ignores `latest` and lists newest first, so the page is on a later batch.
  read
    .mockResolvedValueOnce({ entries: [entry(3, "unrelated", "att-9")], nextCursor: cursor })
    .mockResolvedValueOnce({
      entries: [entry(1, "linked", "page")],
      nextCursor: candidate(1, "a"),
    });
  expect(await loadLatestLibraryEntry(source, target, read)).toMatchObject({
    status: "found",
    entry: { itemId: "linked" },
  });
  expect(read.mock.calls).toEqual([
    [second, { mode: "all", latest: { artifactId: "page" } }],
    [second, { mode: "all", latest: { artifactId: "page" }, cursor }],
  ]);

  // A newer match from another project loses to the project of the page's first version.
  read.mockReset();
  read
    .mockResolvedValueOnce({
      entries: [
        { ...entry(3, "foreign", "att-3"), artifactId: "page", projectId: ProjectId.make("b") },
      ],
      nextCursor: cursor,
    })
    .mockResolvedValueOnce({
      entries: [{ ...entry(2, "own", "att-2"), artifactId: "page" }, entry(1, "first", "page")],
      nextCursor: null,
    });
  expect(await loadLatestLibraryEntry(source, target, read)).toMatchObject({
    status: "found",
    entry: { itemId: "own" },
  });

  read.mockReset();
  read.mockResolvedValue({ entries: [], nextCursor: cursor });
  expect(await loadLatestLibraryEntry(source, target, read)).toEqual({ status: "missing" });
  expect(read).toHaveBeenCalledTimes(10);
});
