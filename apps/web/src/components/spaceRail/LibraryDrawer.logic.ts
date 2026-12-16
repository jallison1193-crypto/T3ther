import {
  libraryDirectOpenKey,
  libraryEntryKey,
  libraryUrlWithOpen,
  type HtmlLibraryEntry,
} from "../htmlLibrary/htmlLibraryPages";
import { libraryModeFromSearch } from "../htmlLibrary/libraryFiles.logic";

const MAX_LIBRARY_DRAWER_RECENT = 10;

export function isLibraryRoute(pathname: string): boolean {
  return (
    pathname === "/library" ||
    pathname.startsWith("/library/") ||
    /^\/projects\/[^/]+\/library(?:\/|$)/.test(pathname)
  );
}

export function libraryDrawerSections(input: {
  readonly pinnedEntries: readonly HtmlLibraryEntry[];
  readonly pageEntries: readonly HtmlLibraryEntry[];
  readonly maxRecent?: number;
}): {
  readonly pinned: readonly HtmlLibraryEntry[];
  readonly recent: readonly HtmlLibraryEntry[];
} {
  const pinnedKeys = new Set(input.pinnedEntries.map(libraryEntryKey));
  const maxRecent = Math.max(0, input.maxRecent ?? MAX_LIBRARY_DRAWER_RECENT);
  const recent = input.pageEntries
    .filter((entry) => !entry.pinned && !pinnedKeys.has(libraryEntryKey(entry)))
    .slice(0, maxRecent);
  return { pinned: input.pinnedEntries, recent };
}

export function libraryDrawerRowSubtitle(
  entry: Pick<HtmlLibraryEntry, "projectTitle" | "threadTitle">,
): string {
  return [entry.projectTitle, entry.threadTitle].filter(Boolean).join(" · ");
}

export function libraryDrawerEntryHref(
  location: { readonly pathname: string; readonly searchStr: string },
  entry: Pick<HtmlLibraryEntry, "environmentId" | "attachmentId" | "threadId" | "itemId">,
): string {
  const params = new URLSearchParams(location.pathname === "/library" ? location.searchStr : "");
  if (location.pathname === "/library") {
    if (params.get("view") === "files") {
      params.delete("view");
    }
  } else {
    const mode = libraryModeFromSearch(location.searchStr);
    if (mode !== "all") {
      params.set("mode", mode);
    }
  }
  const query = params.toString();
  return libraryUrlWithOpen(
    "/library",
    query.length > 0 ? `?${query}` : "",
    "",
    libraryDirectOpenKey(entry),
  );
}
