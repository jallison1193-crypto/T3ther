import { parseLibraryOpenKey } from "../htmlLibrary/htmlLibraryPages";

const PROJECT_LIBRARY = /^\/projects\/([^/]+)\/library\/?$/;
const ABSOLUTE_HTTP = /^https?:\/\/[^/?#\\]*([^?#]*)(\?[^#]*)?/i;
const AMBIGUOUS_PATH = /%2f|%5c|%2e|\\|[\u0000-\u001f\u007f]|(^|\/)\.{1,2}(\/|$)/i;

export interface MarkdownLibraryLinkTrust {
  readonly currentOrigin: string;
}

function libraryHrefFromRoute(path: string, query: string): string | null {
  if (AMBIGUOUS_PATH.test(path)) return null;
  const params = new URLSearchParams(query);
  const opens = params.getAll("open");
  if (opens.length !== 1 || parseLibraryOpenKey(opens[0]!).kind === "invalid") return null;
  const project = PROJECT_LIBRARY.exec(path);
  let prefix: string;
  if (path === "/library" || path === "/library/") {
    prefix = "/library";
  } else if (project) {
    let key: string;
    try {
      key = decodeURIComponent(project[1]!);
    } catch {
      return null;
    }
    prefix = `/projects/${encodeURIComponent(key)}/library`;
  } else {
    return null;
  }
  return `${prefix}?${new URLSearchParams({ open: opens[0]! }).toString()}`;
}

function originOf(url: string): string | null {
  try {
    const { origin } = new URL(url);
    return origin === "null" ? null : origin;
  } catch {
    return null;
  }
}

/**
 * The router href a private Library link points at, rebuilt from the page path and the `open`
 * key alone, so no other parameter or route rides along. Only app-relative paths and this app's
 * own http(s) origin qualify; null for anything else.
 */
export function resolveMarkdownLibraryLink(
  href: string | undefined,
  trust: MarkdownLibraryLinkTrust,
): string | null {
  if (href === undefined || href.length === 0) return null;
  if (href.startsWith("/")) {
    if (href.startsWith("//") || href.startsWith("/\\")) return null;
    const hashAt = href.indexOf("#");
    const route = hashAt < 0 ? href : href.slice(0, hashAt);
    const queryAt = route.indexOf("?");
    if (queryAt < 0) return null;
    return libraryHrefFromRoute(route.slice(0, queryAt), route.slice(queryAt + 1));
  }
  const raw = ABSOLUTE_HTTP.exec(href);
  if (raw === null) return null;
  let url: URL;
  try {
    url = new URL(href);
  } catch {
    return null;
  }
  if (url.username !== "" || url.password !== "") return null;
  if (url.origin !== originOf(trust.currentOrigin)) return null;
  return libraryHrefFromRoute(raw[1] ?? "", (raw[2] ?? "").slice(1));
}
