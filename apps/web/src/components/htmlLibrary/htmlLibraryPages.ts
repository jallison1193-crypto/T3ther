import {
  EnvironmentId,
  ThreadId,
  TurnItemId,
  type HtmlLibraryEntryOverride,
  type OrchestrationV2ListHtmlLibraryInput,
  type OrchestrationV2ListHtmlLibraryResult,
  type ProjectId,
  type ServerSettings,
  type SidebarModeFilter,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
export {
  htmlLibraryEntryOverrideChange,
  isValidLibraryEntryTitle,
} from "@t3tools/shared/serverSettings";

type Cursor = NonNullable<OrchestrationV2ListHtmlLibraryInput["cursor"]>;

const MAX_LATEST_BATCHES = 10;

export type HtmlLibraryEntry = OrchestrationV2ListHtmlLibraryResult["entries"][number] & {
  readonly environmentId: EnvironmentId;
};

export interface Source {
  readonly environmentId: EnvironmentId;
  readonly projectIds?: readonly ProjectId[];
}

interface Stream extends Source {
  readonly cursor: Cursor | null | undefined;
  readonly unavailable: boolean;
}

interface LibraryPages {
  readonly streams: readonly Stream[];
  readonly entries: readonly HtmlLibraryEntry[];
}

export function librarySources(
  members: readonly { readonly environmentId: EnvironmentId; readonly id: ProjectId }[],
): Source[] {
  const byEnvironment = new Map<EnvironmentId, Set<ProjectId>>();
  for (const member of members) {
    const ids = byEnvironment.get(member.environmentId) ?? new Set<ProjectId>();
    ids.add(member.id);
    byEnvironment.set(member.environmentId, ids);
  }
  const sources: Source[] = [];
  for (const [environmentId, ids] of [...byEnvironment].sort(([a], [b]) => compare(a, b))) {
    const projectIds = [...ids].sort();
    for (let start = 0; start < projectIds.length; start += 100) {
      sources.push({ environmentId, projectIds: projectIds.slice(start, start + 100) });
    }
  }
  return sources;
}

export function globalLibrarySources(
  environments: readonly { readonly environmentId: EnvironmentId }[],
): Source[] {
  return environments
    .map(({ environmentId }) => ({ environmentId }))
    .sort((a, b) => compare(a.environmentId, b.environmentId));
}

export function libraryEntriesSignature(
  sources: readonly Source[],
  environments: readonly {
    readonly environmentId: EnvironmentId;
    readonly serverConfig?: {
      readonly settings: Pick<ServerSettings, "htmlLibraryEntries">;
    } | null;
  }[],
): string {
  const environmentsById = new Map(environments.map((env) => [env.environmentId, env]));
  return JSON.stringify(
    sources.map(
      (source) =>
        environmentsById.get(source.environmentId)?.serverConfig?.settings.htmlLibraryEntries ??
        null,
    ),
  );
}

export function startLibrary(sources: readonly Source[]): LibraryPages {
  return {
    streams: sources.map((source) => ({ ...source, cursor: undefined, unavailable: false })),
    entries: [],
  };
}

function compare(a: string, b: string) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function comparePosition(a: Cursor, b: Cursor) {
  return compare(b.updatedAt, a.updatedAt) || compare(b.itemId, a.itemId);
}

export function libraryEntryKey(entry: Pick<HtmlLibraryEntry, "environmentId" | "attachmentId">) {
  return JSON.stringify([entry.environmentId, entry.attachmentId]);
}

/** The four-part key a link carries: it names the page exactly, so no list has to contain it. */
export function libraryDirectOpenKey(
  entry: Pick<HtmlLibraryEntry, "environmentId" | "attachmentId" | "threadId" | "itemId">,
) {
  return JSON.stringify([entry.environmentId, entry.attachmentId, entry.threadId, entry.itemId]);
}

export interface LibraryDirectTarget {
  readonly environmentId: EnvironmentId;
  readonly attachmentId: string;
  readonly threadId: ThreadId;
  readonly itemId: TurnItemId;
}

export type LibraryOpenTarget =
  | { readonly kind: "legacy" }
  | { readonly kind: "direct"; readonly target: LibraryDirectTarget }
  | { readonly kind: "invalid" };

const decodeOpenKey = Schema.decodeUnknownOption(
  Schema.Union([
    Schema.Tuple([EnvironmentId, Schema.NonEmptyString]),
    Schema.Tuple([EnvironmentId, Schema.NonEmptyString, ThreadId, TurnItemId]),
  ]),
);

/** Two parts are the older link, matched against loaded rows; four are looked up directly. */
export function parseLibraryOpenKey(key: string): LibraryOpenTarget {
  let parsed: unknown;
  try {
    parsed = JSON.parse(key);
  } catch {
    return { kind: "invalid" };
  }
  const decoded = Option.getOrNull(decodeOpenKey(parsed));
  if (decoded === null) return { kind: "invalid" };
  if (decoded.length === 2) return { kind: "legacy" };
  const [environmentId, attachmentId, threadId, itemId] = decoded;
  return { kind: "direct", target: { environmentId, attachmentId, threadId, itemId } };
}

export interface LibraryArtifactTarget {
  readonly environmentId: EnvironmentId;
  readonly artifactId: string;
}

const decodeArtifactKey = Schema.decodeUnknownOption(
  Schema.Tuple([EnvironmentId, Schema.NonEmptyString.check(Schema.isMaxLength(256))]),
);

/** The two-part key of an artifact link, which opens a page's newest version. */
export function parseLibraryArtifactKey(key: string): LibraryArtifactTarget | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(key);
  } catch {
    return null;
  }
  const decoded = Option.getOrNull(decodeArtifactKey(parsed));
  return decoded === null ? null : { environmentId: decoded[0], artifactId: decoded[1] };
}

/** Pages published before versions existed have no artifactId: each is its own artifact. */
function libraryEntryArtifactId(entry: Pick<HtmlLibraryEntry, "artifactId" | "attachmentId">) {
  return entry.artifactId ?? entry.attachmentId;
}

export function libraryArtifactKey(
  entry: Pick<HtmlLibraryEntry, "environmentId" | "artifactId" | "attachmentId">,
) {
  return JSON.stringify([entry.environmentId, libraryEntryArtifactId(entry)]);
}

/**
 * The newest already-loaded version after `current`, in the same project. Finding none does not
 * mean there is none: the lists may be filtered, partial or stale, so the server has to be asked.
 */
export function newerLoadedVersion(
  entries: readonly HtmlLibraryEntry[],
  current: HtmlLibraryEntry,
): HtmlLibraryEntry | null {
  const newer = entries.filter(
    (entry) =>
      libraryArtifactKey(entry) === libraryArtifactKey(current) &&
      entry.projectId === current.projectId &&
      isNewerVersion(entry, current),
  );
  return newer.sort(comparePosition)[0] ?? null;
}

export function isNewerVersion(entry: HtmlLibraryEntry, current: HtmlLibraryEntry) {
  return entry.attachmentId !== current.attachmentId && comparePosition(entry, current) < 0;
}

export function libraryEntryMatchesTarget(entry: HtmlLibraryEntry, target: LibraryDirectTarget) {
  return (
    entry.environmentId === target.environmentId &&
    entry.attachmentId === target.attachmentId &&
    entry.threadId === target.threadId &&
    entry.itemId === target.itemId
  );
}

const PROJECT_LIBRARY_PATH = /^\/projects\/([^/?#\\]+)\/library\/?$/;
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/;

/**
 * The Library page a path names, rebuilt so only its project key varies. Project keys are
 * usually repository or folder paths, so the router encodes their slashes as %2F; that is
 * allowed inside the one segment, while dot segments and control characters are not.
 */
export function canonicalLibraryPath(pathname: string): string | null {
  if (pathname === "/library" || pathname === "/library/") return "/library";
  const match = PROJECT_LIBRARY_PATH.exec(pathname);
  if (match === null) return null;
  let key: string;
  try {
    key = decodeURIComponent(match[1]!);
  } catch {
    return null;
  }
  if (key === "." || key === ".." || CONTROL_CHARS.test(key)) return null;
  return `/projects/${encodeURIComponent(key)}/library`;
}

function escapeMarkdownLabel(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  return flat.replace(/[\\`*_{}[\]()<>#+\-.!|~&]/g, (char) => `\\${char}`);
}

/**
 * A private link into this app, never the hosted app: the recipient's own connections still
 * decide whether the page opens, and no asset URL or credential is in it. Filters are left out so
 * none hides the page. Desktop gets an app-relative Markdown link the chat opens in place; the web
 * gets an absolute link only when served over http(s). Null when the route is not a Library page.
 */
export function libraryEntryLink(input: {
  readonly pathname: string;
  readonly entry: Parameters<typeof libraryDirectOpenKey>[0] & { readonly title: string };
  readonly currentOrigin: string;
  readonly desktop: boolean;
  /** `latest` links the page itself, so it opens whichever version is newest. */
  readonly kind?: "version" | "latest";
}): string | null {
  // The router may hand back the project key decoded, slashes included.
  const routed = /^\/projects\/(.+)\/library\/?$/.exec(input.pathname);
  const pathname = canonicalLibraryPath(
    routed && routed[1]!.includes("/")
      ? `/projects/${encodeURIComponent(routed[1]!)}/library`
      : input.pathname,
  );
  if (pathname === null) return null;
  const relative = (
    input.kind === "latest"
      ? libraryUrlWithArtifact(pathname, "", "", libraryArtifactKey(input.entry))
      : libraryUrlWithOpen(pathname, "", "", libraryDirectOpenKey(input.entry))
  )
    .replace(/\(/g, "%28")
    .replace(/\)/g, "%29");
  if (input.desktop) {
    const label = escapeMarkdownLabel(input.entry.title);
    return `[${label.length > 0 ? label : "Open artifact"}](${relative})`;
  }
  if (!/^https?:\/\//.test(input.currentOrigin)) return null;
  return new URL(relative, input.currentOrigin).toString();
}

export function libraryOpenKeyFromSearch(search: string): string | null {
  const value = new URLSearchParams(search).get("open");
  return value !== null && value.length > 0 ? value : null;
}

export function libraryArtifactKeyFromSearch(search: string): string | null {
  const value = new URLSearchParams(search).get("artifact");
  return value !== null && value.length > 0 ? value : null;
}

function libraryUrl(pathname: string, params: URLSearchParams, hash: string) {
  const query = params.toString();
  return `${pathname}${query.length > 0 ? `?${query}` : ""}${hash}`;
}

/** A link names one page by version or by artifact, never both; setting one clears the other. */
export function libraryUrlWithOpen(
  pathname: string,
  searchStr: string,
  hash: string,
  openKey: string | null,
): string {
  const params = new URLSearchParams(searchStr);
  params.delete("artifact");
  if (openKey === null) {
    params.delete("open");
  } else {
    params.set("open", openKey);
  }
  return libraryUrl(pathname, params, hash);
}

export function libraryUrlWithArtifact(
  pathname: string,
  searchStr: string,
  hash: string,
  artifactKey: string | null,
): string {
  const params = new URLSearchParams(searchStr);
  params.delete("open");
  if (artifactKey === null) {
    params.delete("artifact");
  } else {
    params.set("artifact", artifactKey);
  }
  return libraryUrl(pathname, params, hash);
}

export function askForChangesPrompt(existingPrompt: string, title: string): string {
  const line = `Change the page "${title}": `;
  if (existingPrompt.trim().length === 0) return line;
  return existingPrompt.endsWith("\n") ? `${existingPrompt}${line}` : `${existingPrompt}\n${line}`;
}

export function htmlLibraryPatchApplied(
  settings: Pick<ServerSettings, "htmlLibraryEntries">,
  attachmentId: string,
  expected: HtmlLibraryEntryOverride | null,
): boolean {
  const saved = Object.hasOwn(settings.htmlLibraryEntries, attachmentId)
    ? settings.htmlLibraryEntries[attachmentId]
    : undefined;
  if (expected === null) return saved === undefined;
  return (
    saved !== undefined &&
    saved.threadId === expected.threadId &&
    saved.itemId === expected.itemId &&
    saved.title === expected.title &&
    saved.pinnedAt === expected.pinnedAt
  );
}

export function libraryPageView(pages: LibraryPages) {
  const active = pages.streams.filter(({ cursor }) => cursor !== null);
  // A sparse page still advances past its cursor. Beyond the newest cursor, an
  // unseen result could sort before a loaded row, so keep that row buffered.
  const frontier = active.flatMap(({ cursor }) => cursor ?? []).sort(comparePosition)[0];
  return {
    entries:
      frontier === undefined
        ? pages.entries
        : pages.entries.filter((entry) => comparePosition(entry, frontier) <= 0),
    hasMore: active.length > 0,
    unavailable: [
      ...new Set(pages.streams.filter((s) => s.unavailable).map((s) => s.environmentId)),
    ],
  };
}

export async function loadPinnedLibraryEntries(
  sources: readonly Source[],
  mode: SidebarModeFilter,
  readPage: (
    environmentId: EnvironmentId,
    input: OrchestrationV2ListHtmlLibraryInput,
  ) => Promise<OrchestrationV2ListHtmlLibraryResult>,
): Promise<HtmlLibraryEntry[]> {
  const results = await Promise.all(
    sources.map(async (source) => {
      try {
        const page = await readPage(source.environmentId, {
          mode,
          pinned: true,
          ...(source.projectIds === undefined ? {} : { projectIds: source.projectIds }),
        });
        return page.entries
          .filter((entry) => entry.pinned)
          .map((entry) => ({ ...entry, environmentId: source.environmentId }));
      } catch {
        return [];
      }
    }),
  );
  const sorted = results
    .flat()
    .sort(
      (a, b) =>
        compare(b.pinnedAt ?? "", a.pinnedAt ?? "") ||
        comparePosition(a, b) ||
        compare(a.environmentId, b.environmentId),
    );
  const seen = new Set<string>();
  return sorted.filter((entry) => {
    const key = libraryEntryKey(entry);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

export async function loadLibraryPages(
  pages: LibraryPages,
  mode: SidebarModeFilter,
  readPage: (
    environmentId: EnvironmentId,
    input: OrchestrationV2ListHtmlLibraryInput,
  ) => Promise<OrchestrationV2ListHtmlLibraryResult>,
): Promise<LibraryPages> {
  const results = await Promise.all(
    pages.streams.map(async (stream) => {
      if (stream.cursor === null) return { stream, entries: [] };
      try {
        const page = await readPage(stream.environmentId, {
          mode,
          ...(stream.projectIds === undefined ? {} : { projectIds: stream.projectIds }),
          ...(stream.cursor === undefined ? {} : { cursor: stream.cursor }),
        });
        return {
          stream: { ...stream, cursor: page.nextCursor },
          entries: page.entries.map((entry) => ({ ...entry, environmentId: stream.environmentId })),
        };
      } catch {
        return { stream: { ...stream, cursor: null, unavailable: true }, entries: [] };
      }
    }),
  );
  const entries = [...pages.entries, ...results.flatMap((result) => result.entries)].sort(
    (a, b) => comparePosition(a, b) || compare(a.environmentId, b.environmentId),
  );
  const seen = new Set<string>();
  return {
    streams: results.map((result) => result.stream),
    entries: entries.filter((entry) => {
      const key = libraryEntryKey(entry);
      if (seen.has(key)) return false;
      seen.add(key);
      return true;
    }),
  };
}

export type LibraryDirectResult =
  | { readonly status: "found"; readonly entry: HtmlLibraryEntry }
  | { readonly status: "missing" }
  | { readonly status: "unavailable" };

/**
 * One request per source that holds the page's environment, never a scan: an older server ignores
 * `exact` and answers with its first page, so only a row matching all four parts counts.
 */
export async function loadDirectLibraryEntry(
  sources: readonly Source[],
  target: LibraryDirectTarget,
  readPage: (
    environmentId: EnvironmentId,
    input: OrchestrationV2ListHtmlLibraryInput,
  ) => Promise<OrchestrationV2ListHtmlLibraryResult>,
): Promise<LibraryDirectResult> {
  const matching = sources.filter((source) => source.environmentId === target.environmentId);
  const results = await Promise.all(
    matching.map(async (source) => {
      try {
        const page = await readPage(source.environmentId, {
          mode: "all",
          ...(source.projectIds === undefined ? {} : { projectIds: source.projectIds }),
          exact: {
            threadId: target.threadId,
            itemId: target.itemId,
            attachmentId: target.attachmentId,
          },
        });
        const found = page.entries
          .map((entry) => ({ ...entry, environmentId: source.environmentId }))
          .find(
            (entry) =>
              libraryEntryMatchesTarget(entry, target) &&
              (source.projectIds === undefined || source.projectIds.includes(entry.projectId)),
          );
        return found ?? ("missing" as const);
      } catch {
        return "unavailable" as const;
      }
    }),
  );
  for (const result of results) {
    if (typeof result === "object") return { status: "found", entry: result };
  }
  return { status: results.includes("unavailable") ? "unavailable" : "missing" };
}

/**
 * Like `loadDirectLibraryEntry`, for a page's newest version. An older server ignores `latest` and
 * lists every page newest first, so a row counts only when it belongs to the artifact asked for,
 * and its cursor is followed until the page's first version settles which project it belongs to.
 */
export async function loadLatestLibraryEntry(
  sources: readonly Source[],
  target: LibraryArtifactTarget,
  readPage: (
    environmentId: EnvironmentId,
    input: OrchestrationV2ListHtmlLibraryInput,
  ) => Promise<OrchestrationV2ListHtmlLibraryResult>,
): Promise<LibraryDirectResult> {
  const matching = sources.filter((source) => source.environmentId === target.environmentId);
  const results = await Promise.all(
    matching.map(async (source) => {
      try {
        const versions: HtmlLibraryEntry[] = [];
        let cursor: Cursor | null = null;
        for (let batch = 0; batch < MAX_LATEST_BATCHES; batch++) {
          const page: OrchestrationV2ListHtmlLibraryResult = await readPage(source.environmentId, {
            mode: "all",
            ...(source.projectIds === undefined ? {} : { projectIds: source.projectIds }),
            latest: { artifactId: target.artifactId },
            ...(cursor === null ? {} : { cursor }),
          });
          versions.push(
            ...page.entries
              .map((entry) => ({ ...entry, environmentId: source.environmentId }))
              .filter(
                (entry) =>
                  libraryEntryArtifactId(entry) === target.artifactId &&
                  (source.projectIds === undefined || source.projectIds.includes(entry.projectId)),
              ),
          );
          cursor = page.nextCursor;
          if (cursor === null) break;
          if (versions.some((entry) => entry.attachmentId === target.artifactId)) break;
        }
        const origin = versions.at(-1)?.projectId;
        return versions.find((entry) => entry.projectId === origin) ?? ("missing" as const);
      } catch {
        return "unavailable" as const;
      }
    }),
  );
  const found = results
    .filter((result): result is HtmlLibraryEntry => typeof result === "object")
    .sort((a, b) => comparePosition(a, b));
  if (found[0] !== undefined) return { status: "found", entry: found[0] };
  return { status: results.includes("unavailable") ? "unavailable" : "missing" };
}
