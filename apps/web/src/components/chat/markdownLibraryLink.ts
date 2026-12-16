import {
  canonicalLibraryPath,
  parseLibraryArtifactKey,
  parseLibraryOpenKey,
} from "../htmlLibrary/htmlLibraryPages";

const ABSOLUTE_HTTP = /^https?:\/\/[^/?#\\]*([^?#]*)(\?[^#]*)?/i;
const CONTROL_OR_BACKSLASH = /\\|[\u0000-\u001f\u007f]/;

export interface MarkdownLibraryLinkTrust {
  readonly currentOrigin: string;
}

function libraryHrefFromRoute(path: string, query: string): string | null {
  if (CONTROL_OR_BACKSLASH.test(path)) return null;
  const prefix = canonicalLibraryPath(path);
  if (prefix === null) return null;
  const params = new URLSearchParams(query);
  const opens = params.getAll("open");
  const artifacts = params.getAll("artifact");
  // A link names a version or a page's latest, never both.
  if (opens.length + artifacts.length !== 1) return null;
  if (opens.length === 1) {
    if (parseLibraryOpenKey(opens[0]!).kind === "invalid") return null;
    return `${prefix}?${new URLSearchParams({ open: opens[0]! }).toString()}`;
  }
  if (parseLibraryArtifactKey(artifacts[0]!) === null) return null;
  return `${prefix}?${new URLSearchParams({ artifact: artifacts[0]! }).toString()}`;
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
 * The router href a private Library link points at, rebuilt from the page path and the `open` or
 * `artifact` key alone, so no other parameter or route rides along. Only app-relative paths and this app's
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
