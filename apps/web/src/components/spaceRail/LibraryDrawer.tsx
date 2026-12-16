import type { EnvironmentId, OrchestrationV2ListHtmlLibraryInput } from "@t3tools/contracts";
import { Link, useLocation, useNavigate } from "@tanstack/react-router";
import { T, useGT } from "gt-react";
import { FileTextIcon, LibraryIcon, PinIcon } from "lucide-react";
import { useEffect, useId, useRef, useState } from "react";

import { isElectron } from "~/env";
import { useStableCallback } from "~/hooks/useStableCallback";
import { useConnectedEnvironmentIds, useEnvironments } from "~/state/environments";
import { useAtomQueryRunner } from "~/state/use-atom-query-runner";
import { listHtmlLibrary } from "../htmlLibrary/HtmlLibraryPage";
import {
  globalLibrarySources,
  libraryDirectOpenKey,
  libraryEntriesSignature,
  libraryEntryKey,
  libraryOpenKeyFromSearch,
  libraryPageView,
  loadLibraryPages,
  loadPinnedLibraryEntries,
  startLibrary,
  type HtmlLibraryEntry,
} from "../htmlLibrary/htmlLibraryPages";
import { libraryModeFromSearch, type LibraryMode } from "../htmlLibrary/libraryFiles.logic";
import { SidebarChromeFooter, SidebarChromeHeader } from "../sidebar/SidebarChrome";
import { Button } from "../ui/button";
import { Empty, EmptyDescription, EmptyHeader, EmptyMedia } from "../ui/empty";
import {
  SidebarContent,
  SidebarGroup,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  useSidebar,
} from "../ui/sidebar";
import {
  libraryDrawerEntryHref,
  libraryDrawerRowSubtitle,
  libraryDrawerSections,
} from "./LibraryDrawer.logic";

function LibraryDrawerRow({
  entry,
  pinned,
  isActive,
  onSelect,
}: {
  readonly entry: HtmlLibraryEntry;
  readonly pinned: boolean;
  readonly isActive: boolean;
  readonly onSelect: (entry: HtmlLibraryEntry) => void;
}) {
  const gt = useGT();
  const subtitle = libraryDrawerRowSubtitle(
    entry.editedByUser ? { ...entry, threadTitle: gt`Edited by you` } : entry,
  );
  return (
    <SidebarMenuItem>
      <SidebarMenuButton
        size={subtitle ? "lg" : "default"}
        isActive={isActive}
        onClick={() => onSelect(entry)}
      >
        {pinned ? <PinIcon /> : <FileTextIcon />}
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-sm leading-tight font-medium text-sidebar-foreground">
            {entry.title}
          </span>
          {subtitle ? (
            <span className="truncate text-2xs leading-3.5 font-normal text-sidebar-muted-foreground">
              {subtitle}
            </span>
          ) : null}
        </span>
      </SidebarMenuButton>
    </SidebarMenuItem>
  );
}

function LibraryDrawerList({
  sources,
  mode,
  environments,
  drawerOpen,
  openKey,
  onSelectEntry,
}: {
  readonly sources: Parameters<typeof startLibrary>[0];
  readonly mode: LibraryMode;
  readonly environments: ReturnType<typeof useEnvironments>["environments"];
  readonly drawerOpen: boolean;
  readonly openKey: string | null;
  readonly onSelectEntry: (entry: HtmlLibraryEntry) => void;
}) {
  const pinnedHeadingId = useId();
  const recentHeadingId = useId();
  const connected = useConnectedEnvironmentIds();
  const read = useAtomQueryRunner(listHtmlLibrary, { reportFailure: false, reportDefect: false });
  const [initialPages] = useState(() => startLibrary(sources));
  const [pages, setPages] = useState(initialPages);
  const [pinnedEntries, setPinnedEntries] = useState<readonly HtmlLibraryEntry[]>([]);
  const [pending, setPending] = useState(drawerOpen);
  const [hasLoaded, setHasLoaded] = useState(false);
  const activeRequest = useRef<AbortController | null>(null);
  const loadedSignature = useRef<string | null>(null);

  const connectedSources = sources.filter((source) => connected.includes(source.environmentId));
  const entriesSignature = libraryEntriesSignature(connectedSources, environments);

  const startRequest = () => {
    activeRequest.current?.abort();
    const controller = new AbortController();
    activeRequest.current = controller;
    return controller.signal;
  };

  const readSource = useStableCallback(
    async (
      environmentId: EnvironmentId,
      input: OrchestrationV2ListHtmlLibraryInput,
      signal: AbortSignal,
    ) => {
      if (!connected.includes(environmentId)) throw new Error("Environment offline");
      const result = await read(
        { environmentId, input },
        { signal: AbortSignal.any([signal, AbortSignal.timeout(10_000)]) },
      );
      if (result._tag === "Failure") throw result.cause;
      return result.value;
    },
  );

  const refresh = useStableCallback(async () => {
    const signal = startRequest();
    setPending(true);
    const [loadedPages, loadedPinned] = await Promise.all([
      loadLibraryPages(initialPages, mode, (environmentId, input) =>
        readSource(environmentId, input, signal),
      ),
      loadPinnedLibraryEntries(connectedSources, mode, (environmentId, input) =>
        readSource(environmentId, input, signal),
      ),
    ]);
    if (signal.aborted) return;
    setPages(loadedPages);
    setPinnedEntries(loadedPinned);
    setHasLoaded(true);
    setPending(false);
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- opening the drawer or receiving updated library settings starts an RPC round, cancelled on close or unmount
  useEffect(() => {
    if (!drawerOpen) {
      loadedSignature.current = null;
      activeRequest.current?.abort();
      return;
    }
    if (loadedSignature.current === entriesSignature) return;
    loadedSignature.current = entriesSignature;
    void refresh();
    return () => {
      loadedSignature.current = null;
      activeRequest.current?.abort();
    };
  }, [drawerOpen, entriesSignature, refresh]);

  const view = libraryPageView(pages);
  const { pinned, recent } = libraryDrawerSections({
    pinnedEntries,
    pageEntries: view.entries,
  });
  const empty = pinned.length === 0 && recent.length === 0;

  if (empty && (pending || !hasLoaded)) {
    return (
      <SidebarGroup>
        <p
          role="status"
          className="px-(--sidebar-row-content-inset) py-2 text-xs text-sidebar-muted-foreground"
        >
          <T>Loading pages…</T>
        </p>
      </SidebarGroup>
    );
  }

  if (empty) {
    return (
      <Empty size="compact">
        <EmptyHeader>
          <EmptyMedia variant="icon">
            <LibraryIcon />
          </EmptyMedia>
          <EmptyDescription>
            {mode !== "all" ? (
              <T>Nothing matches this filter</T>
            ) : view.unavailable.length > 0 ? (
              <T>No pages in available environments</T>
            ) : (
              <T>Nothing in the Library yet.</T>
            )}
          </EmptyDescription>
        </EmptyHeader>
      </Empty>
    );
  }

  return (
    <>
      {pinned.length > 0 ? (
        <SidebarGroup>
          <section aria-labelledby={pinnedHeadingId}>
            <h3
              id={pinnedHeadingId}
              className="px-(--sidebar-row-content-inset) pb-1 text-xs font-medium text-sidebar-muted-foreground"
            >
              <T>Pinned</T>
            </h3>
            <SidebarMenu>
              {pinned.map((entry) => {
                const key = libraryEntryKey(entry);
                return (
                  <LibraryDrawerRow
                    key={key}
                    entry={entry}
                    pinned
                    isActive={openKey === key || openKey === libraryDirectOpenKey(entry)}
                    onSelect={onSelectEntry}
                  />
                );
              })}
            </SidebarMenu>
          </section>
        </SidebarGroup>
      ) : null}
      {recent.length > 0 ? (
        <SidebarGroup>
          <section aria-labelledby={recentHeadingId}>
            <h3
              id={recentHeadingId}
              className="px-(--sidebar-row-content-inset) pb-1 text-xs font-medium text-sidebar-muted-foreground"
            >
              <T>Recent</T>
            </h3>
            <SidebarMenu>
              {recent.map((entry) => {
                const key = libraryEntryKey(entry);
                return (
                  <LibraryDrawerRow
                    key={key}
                    entry={entry}
                    pinned={false}
                    isActive={openKey === key || openKey === libraryDirectOpenKey(entry)}
                    onSelect={onSelectEntry}
                  />
                );
              })}
            </SidebarMenu>
          </section>
        </SidebarGroup>
      ) : null}
    </>
  );
}

export function LibraryDrawer() {
  const location = useLocation();
  const navigate = useNavigate();
  const { isMobile, open, openMobile, setOpenMobile } = useSidebar();
  const { environments, isReady } = useEnvironments();
  const connected = useConnectedEnvironmentIds();
  const drawerOpen = isMobile ? openMobile : open;
  const mode = libraryModeFromSearch(location.searchStr);
  const openKey = libraryOpenKeyFromSearch(location.searchStr);
  const sources = globalLibrarySources(environments);
  const resultsKey = JSON.stringify([
    mode,
    sources,
    sources.map((source) => connected.includes(source.environmentId)),
  ]);

  const handleSelectEntry = (entry: HtmlLibraryEntry) => {
    if (isMobile) setOpenMobile(false);
    void navigate({
      href: libraryDrawerEntryHref(location, entry),
    });
  };

  return (
    <>
      <SidebarChromeHeader isElectron={isElectron} />
      <SidebarGroup>
        <div className="flex items-center justify-between gap-2 px-(--sidebar-row-content-inset)">
          <h2 className="text-sm font-medium">
            <T>Library</T>
          </h2>
          <Button
            variant="ghost-muted"
            size="micro"
            render={
              <Link
                to="/library"
                onClick={() => {
                  if (isMobile) setOpenMobile(false);
                }}
              />
            }
          >
            <T>Open Library</T>
          </Button>
        </div>
      </SidebarGroup>
      <SidebarContent>
        {isReady ? (
          <LibraryDrawerList
            key={resultsKey}
            sources={sources}
            mode={mode}
            environments={environments}
            drawerOpen={drawerOpen}
            openKey={openKey}
            onSelectEntry={handleSelectEntry}
          />
        ) : (
          <SidebarGroup>
            <p
              role="status"
              className="px-(--sidebar-row-content-inset) py-2 text-xs text-sidebar-muted-foreground"
            >
              <T>Loading pages…</T>
            </p>
          </SidebarGroup>
        )}
      </SidebarContent>
      <SidebarChromeFooter />
    </>
  );
}
