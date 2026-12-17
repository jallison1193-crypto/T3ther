import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { stripHtmlRenderBootstrap } from "@t3tools/shared/htmlRender";
import { diffLines } from "diff";
import { T, useGT } from "gt-react";
import { useEffect, useState } from "react";

import { useLongLivedAssetUrl } from "~/assets/longLivedAssetUrls";
import { cn } from "~/lib/utils";
import { useConnectedEnvironmentIds } from "~/state/environments";
import { HtmlRenderDocument } from "../files/BrowserDocumentFrame";
import { readHtmlPage } from "../media/mediaContent";
import { Button } from "../ui/button";
import { Dialog, DialogHeader, DialogPanel, DialogPopup, DialogTitle } from "../ui/dialog";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { libraryEntryKey, libraryPageResource, type HtmlLibraryEntry } from "./htmlLibraryPages";

function useVersionAsset(entry: HtmlLibraryEntry) {
  const connected = useConnectedEnvironmentIds().includes(entry.environmentId);
  const asset = useLongLivedAssetUrl(
    connected ? entry.environmentId : null,
    libraryPageResource(entry),
  );
  return connected ? asset : { _tag: "Failure" as const };
}

function VersionPicker({
  label,
  versions,
  value,
  other,
  onChange,
}: {
  readonly label: string;
  readonly versions: readonly HtmlLibraryEntry[];
  readonly value: HtmlLibraryEntry;
  readonly other: HtmlLibraryEntry;
  readonly onChange: (entry: HtmlLibraryEntry) => void;
}) {
  const gt = useGT();
  const items = versions.map((entry, index) => ({
    value: libraryEntryKey(entry),
    label: gt`Version ${{ number: versions.length - index }}`,
    entry,
  }));
  return (
    <div className="min-w-0">
      <Select
        items={items}
        value={libraryEntryKey(value)}
        onValueChange={(key) => {
          const item = items.find((candidate) => candidate.value === key);
          if (item) onChange(item.entry);
        }}
      >
        <SelectTrigger aria-label={label}>
          <SelectValue />
        </SelectTrigger>
        <SelectPopup>
          {items.map((item) => (
            <SelectItem
              key={item.value}
              value={item.value}
              disabled={item.value === libraryEntryKey(other)}
            >
              {item.label}
            </SelectItem>
          ))}
        </SelectPopup>
      </Select>
    </div>
  );
}

function VersionPreview({
  entry,
  asset,
  title,
}: {
  readonly entry: HtmlLibraryEntry;
  readonly asset: ReturnType<typeof useVersionAsset>;
  readonly title: string;
}) {
  return (
    <div className="h-[45dvh] min-w-0 overflow-hidden rounded-md border bg-background md:h-[60dvh]">
      {asset._tag === "Success" ? (
        <HtmlRenderDocument
          key={asset.url}
          src={asset.url}
          title={title}
          threadRef={scopeThreadRef(entry.environmentId, entry.threadId)}
          className="block size-full"
        />
      ) : (
        <p role="status" className="p-3 text-sm text-muted-foreground">
          {asset._tag === "Failure" ? <T>Page unavailable</T> : <T>Loading preview…</T>}
        </p>
      )}
    </div>
  );
}

function compareSource(before: string, after: string) {
  const changes = diffLines(stripHtmlRenderBootstrap(before), stripHtmlRenderBootstrap(after), {
    timeout: 100,
    maxEditLength: 4000,
  });
  let endLine = 0;
  return changes?.map((change) => {
    endLine += change.count;
    return { ...change, endLine };
  });
}

function SourceDiff({ before, after }: { readonly before: string; readonly after: string }) {
  const [result, setResult] = useState<
    { readonly changes: ReturnType<typeof compareSource> } | { readonly error: true } | null
  >(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- loads both signed sources only while the source view is open
  useEffect(() => {
    let active = true;
    void Promise.all([readHtmlPage(before), readHtmlPage(after)]).then(
      ([previous, current]) => {
        if (!active) return;
        setResult({ changes: compareSource(previous, current) });
      },
      () => {
        if (active) setResult({ error: true });
      },
    );
    return () => {
      active = false;
    };
  }, [before, after]);
  if (result === null || "error" in result || result.changes === undefined) {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        {result === null ? (
          <T>Loading source…</T>
        ) : "error" in result ? (
          <T>Source unavailable.</T>
        ) : (
          <T>These versions have too many differences to show.</T>
        )}
      </p>
    );
  }
  if (result.changes.every((change) => !change.added && !change.removed)) {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        <T>No source changes.</T>
      </p>
    );
  }
  return (
    <pre className="max-h-[60dvh] overflow-auto rounded-md border bg-background text-xs leading-5">
      {result.changes.map((change) => {
        const prefix = change.added ? "+ " : change.removed ? "− " : "  ";
        return (
          <code
            key={change.endLine}
            className={cn(
              "block min-w-max",
              change.added && "bg-diff-addition/15",
              change.removed && "bg-diff-deletion/15",
            )}
          >
            {change.value.replace(/\n$/, "").replace(/^/gm, prefix)}
          </code>
        );
      })}
    </pre>
  );
}

export function HtmlPageCompare({
  versions,
  initialBefore,
  initialAfter,
  onClose,
}: {
  readonly versions: readonly HtmlLibraryEntry[];
  readonly initialBefore: HtmlLibraryEntry;
  readonly initialAfter: HtmlLibraryEntry;
  readonly onClose: () => void;
}) {
  const gt = useGT();
  const [before, setBefore] = useState(initialBefore);
  const [after, setAfter] = useState(initialAfter);
  const [source, setSource] = useState(false);
  const beforeAsset = useVersionAsset(before);
  const afterAsset = useVersionAsset(after);
  const beforeLabel = gt`Before version`;
  const afterLabel = gt`After version`;
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogPopup aboveMedia className="max-w-7xl">
        <DialogHeader>
          <DialogTitle>
            <T>Compare versions</T>
          </DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <div className="mb-3 grid gap-2 sm:grid-cols-2">
            <VersionPicker
              label={beforeLabel}
              versions={versions}
              value={before}
              other={after}
              onChange={setBefore}
            />
            <VersionPicker
              label={afterLabel}
              versions={versions}
              value={after}
              other={before}
              onChange={setAfter}
            />
          </div>
          <div className="mb-3 flex gap-2">
            <Button
              size="sm"
              variant={source ? "ghost" : "secondary"}
              aria-pressed={!source}
              onClick={() => setSource(false)}
            >
              <T>Previews</T>
            </Button>
            <Button
              size="sm"
              variant={source ? "secondary" : "ghost"}
              aria-pressed={source}
              onClick={() => setSource(true)}
            >
              <T>Source changes</T>
            </Button>
          </div>
          {source ? (
            beforeAsset._tag === "Success" && afterAsset._tag === "Success" ? (
              <SourceDiff
                key={`${beforeAsset.url}\n${afterAsset.url}`}
                before={beforeAsset.url}
                after={afterAsset.url}
              />
            ) : (
              <p role="status" className="text-sm text-muted-foreground">
                {beforeAsset._tag === "Failure" || afterAsset._tag === "Failure" ? (
                  <T>Source unavailable.</T>
                ) : (
                  <T>Loading source…</T>
                )}
              </p>
            )
          ) : (
            <div className="grid gap-3 md:grid-cols-2">
              <VersionPreview entry={before} asset={beforeAsset} title={beforeLabel} />
              <VersionPreview entry={after} asset={afterAsset} title={afterLabel} />
            </div>
          )}
        </DialogPanel>
      </DialogPopup>
    </Dialog>
  );
}
