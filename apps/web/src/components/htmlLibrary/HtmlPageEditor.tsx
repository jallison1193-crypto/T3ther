import { squashAtomCommandFailure } from "@t3tools/client-runtime/state/runtime";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { injectHtmlRenderBootstrap } from "@t3tools/shared/htmlRender";
import { T, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { useDebouncedValue } from "~/state/queries";
import { saveHtmlLibraryVersion } from "~/state/orchestration";
import { useAtomCommand } from "~/state/use-atom-command";
import { HtmlRenderDocument } from "../files/BrowserDocumentFrame";
import {
  AlertDialog,
  AlertDialogClose,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogPopup,
  AlertDialogTitle,
} from "../ui/alert-dialog";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import type { HtmlLibraryEntry } from "./htmlLibraryPages";

const PREVIEW_DELAY_MS = 300;

// An unsaved page has no URL of its own, so without this its `#anchor` links point at the app.
const previewMarkup = (html: string) =>
  injectHtmlRenderBootstrap(html).replace(
    '<style id="t3-theme">',
    '<base href="about:srcdoc"><style id="t3-theme">',
  );

export function HtmlPageEditor({
  entry,
  source,
  onCancel,
  onSaved,
}: {
  readonly entry: HtmlLibraryEntry;
  readonly source: string;
  readonly onCancel: () => void;
  readonly onSaved: (entry: HtmlLibraryEntry) => void;
}) {
  const gt = useGT();
  const m = useMessages();
  const save = useAtomCommand(saveHtmlLibraryVersion, { reportFailure: false });
  const [html, setHtml] = useState(source);
  const preview = useDebouncedValue(html, PREVIEW_DELAY_MS);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmingDiscard, setConfirmingDiscard] = useState(false);
  const dirty = html !== source;

  const cancel = () => {
    if (saving) return;
    if (dirty) setConfirmingDiscard(true);
    else onCancel();
  };

  const submit = async () => {
    setSaving(true);
    setError(null);
    const result = await save({
      environmentId: entry.environmentId,
      input: { threadId: entry.threadId, itemId: entry.itemId, html },
    });
    setSaving(false);
    if (result._tag === "Failure") {
      setError(
        thrownErrorMessage(squashAtomCommandFailure(result), m) ??
          gt`The new version could not be saved.`,
      );
      return;
    }
    onSaved({ ...result.value.entry, environmentId: entry.environmentId });
  };

  const title = entry.title;
  return (
    <Dialog open onOpenChange={(open) => !open && cancel()}>
      <DialogPopup className="max-w-7xl" showCloseButton={false}>
        <DialogHeader>
          <DialogTitle>{gt`Edit ${{ title }}`}</DialogTitle>
        </DialogHeader>
        <DialogPanel>
          <div className="grid h-[60dvh] grid-rows-2 gap-3 md:grid-cols-2 md:grid-rows-1">
            <textarea
              aria-label={gt`Page HTML`}
              className="size-full min-h-0 resize-none rounded-md border bg-background p-3 font-mono text-base text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset md:text-xs"
              value={html}
              readOnly={saving}
              spellCheck={false}
              autoCapitalize="off"
              autoCorrect="off"
              onChange={(event) => setHtml(event.target.value)}
            />
            <div className="min-h-0 overflow-hidden rounded-md border bg-background">
              <HtmlRenderDocument
                srcDoc={previewMarkup(preview)}
                title={gt`Preview of ${{ title }}`}
                threadRef={scopeThreadRef(entry.environmentId, entry.threadId)}
                className="block size-full"
              />
            </div>
          </div>
          {error ? (
            <p role="alert" className="mt-2 text-sm text-destructive-foreground">
              {error}
            </p>
          ) : null}
        </DialogPanel>
        <DialogFooter>
          <Button variant="outline" disabled={saving} onClick={cancel}>
            <T>Cancel</T>
          </Button>
          <Button disabled={saving || !dirty || html === ""} onClick={() => void submit()}>
            {saving ? <T>Saving…</T> : <T>Save as new version</T>}
          </Button>
        </DialogFooter>
        <AlertDialog open={confirmingDiscard} onOpenChange={setConfirmingDiscard}>
          <AlertDialogPopup>
            <AlertDialogHeader>
              <AlertDialogTitle>
                <T>Discard your edits?</T>
              </AlertDialogTitle>
              <AlertDialogDescription>
                <T>Your changes have not been saved.</T>
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogClose render={<Button variant="outline" />}>
                <T>Keep editing</T>
              </AlertDialogClose>
              <Button variant="destructive" onClick={onCancel}>
                <T>Discard</T>
              </Button>
            </AlertDialogFooter>
          </AlertDialogPopup>
        </AlertDialog>
      </DialogPopup>
    </Dialog>
  );
}
