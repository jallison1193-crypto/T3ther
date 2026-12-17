import { useAtomValue } from "@effect/atom-react";
import { Link } from "@tanstack/react-router";
import {
  HTML_LIBRARY_COMMENT_MAX_LENGTH,
  type HtmlLibraryCommentThread,
  type HtmlLibraryReviewChange,
} from "@t3tools/contracts";
import { T, useGT } from "gt-react";
import { useState } from "react";

import { useClientSettings } from "~/hooks/useSettings";
import {
  htmlLibraryReview,
  saveHtmlLibraryVersion,
  updateHtmlLibraryReview,
} from "~/state/orchestration";
import { useAtomCommand } from "~/state/use-atom-command";
import { formatDateTimeTimestamp } from "~/timestampFormat";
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
import { Textarea } from "../ui/textarea";
import { toastManager } from "../ui/toast";
import { HtmlPageCompare } from "./HtmlPageCompare";
import { libraryEntryKey, type HtmlLibraryEntry } from "./htmlLibraryPages";

type SubmitReview = (change: HtmlLibraryReviewChange) => Promise<boolean>;

function ReviewTime({ value }: { readonly value: string }) {
  const format = useClientSettings((settings) => settings.timestampFormat);
  return <time dateTime={value}>{formatDateTimeTimestamp(value, format)}</time>;
}

function CommentForm({
  reply,
  onSubmit,
  onCancel,
}: {
  readonly reply?: boolean;
  readonly onSubmit: (body: string) => Promise<boolean>;
  readonly onCancel?: () => void;
}) {
  const gt = useGT();
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const body = draft.trim();
  return (
    <form
      className="flex flex-col items-start gap-2"
      onSubmit={async (event) => {
        event.preventDefault();
        if (!body || busy) return;
        setBusy(true);
        const posted = await onSubmit(body);
        setBusy(false);
        if (posted) setDraft("");
      }}
    >
      <Textarea
        aria-label={reply ? gt`Reply text` : gt`Review comment`}
        placeholder={reply ? gt`Write a reply…` : gt`Leave a comment on this version…`}
        rows={2}
        size="sm"
        value={draft}
        maxLength={HTML_LIBRARY_COMMENT_MAX_LENGTH}
        readOnly={busy}
        autoFocus={reply}
        onChange={(event) => setDraft(event.target.value)}
      />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" disabled={!body || busy}>
          {reply ? <T>Post reply</T> : <T>Post comment</T>}
        </Button>
        {onCancel ? (
          <Button size="sm" variant="ghost" disabled={busy} onClick={onCancel}>
            <T>Cancel</T>
          </Button>
        ) : null}
      </div>
    </form>
  );
}

function CommentMessage({
  comment,
}: {
  readonly comment: HtmlLibraryCommentThread["replies"][number];
}) {
  const { author } = comment;
  return (
    <div className="min-w-0 space-y-1">
      <div className="flex flex-wrap items-baseline gap-x-2 text-xs text-muted-foreground">
        <span className="font-medium break-words text-foreground">
          {author.kind === "user" ? (
            <T>User</T>
          ) : author.kind === "agent" ? (
            author.threadTitle
          ) : (
            author.label
          )}
        </span>
        {author.kind === "agent" ? <span>{author.providerInstanceId}</span> : null}
        <ReviewTime value={comment.createdAt} />
      </div>
      <p className="text-sm wrap-anywhere whitespace-pre-wrap">{comment.body}</p>
    </div>
  );
}

function CommentThread({
  comment,
  mayComment,
  submit,
}: {
  readonly comment: HtmlLibraryCommentThread;
  readonly mayComment: boolean;
  readonly submit: SubmitReview;
}) {
  const [replying, setReplying] = useState(false);
  const [changingStatus, setChangingStatus] = useState(false);
  const resolved = comment.resolvedAt !== null;
  return (
    <li className="space-y-3 rounded-lg border p-3">
      {resolved ? (
        <p className="text-xs text-muted-foreground">
          <T>Resolved</T>
        </p>
      ) : null}
      <CommentMessage comment={comment} />
      {comment.replies.length > 0 ? (
        <ol className="space-y-3 border-s pl-3">
          {comment.replies.map((reply) => (
            <li key={reply.id}>
              <CommentMessage comment={reply} />
            </li>
          ))}
        </ol>
      ) : null}
      {mayComment ? (
        <div className="flex flex-wrap gap-1">
          {!replying ? (
            <Button size="sm" variant="ghost" onClick={() => setReplying(true)}>
              <T>Reply</T>
            </Button>
          ) : null}
          <Button
            size="sm"
            variant="ghost"
            disabled={changingStatus}
            onClick={async () => {
              setChangingStatus(true);
              await submit({ action: resolved ? "reopen" : "resolve", commentId: comment.id });
              setChangingStatus(false);
            }}
          >
            {resolved ? <T>Reopen</T> : <T>Resolve</T>}
          </Button>
        </div>
      ) : null}
      {mayComment && replying ? (
        <CommentForm
          reply
          onCancel={() => setReplying(false)}
          onSubmit={async (body) => {
            const posted = await submit({ action: "reply", commentId: comment.id, body });
            if (posted) setReplying(false);
            return posted;
          }}
        />
      ) : null}
    </li>
  );
}

function VersionDiscussion({ entry }: { readonly entry: HtmlLibraryEntry }) {
  const gt = useGT();
  const { environmentId, threadId, itemId } = entry;
  const version = { threadId, itemId };
  const review = useAtomValue(htmlLibraryReview({ environmentId, input: version }));
  const mayComment = useAtomValue(updateHtmlLibraryReview.permissionAtom(environmentId));
  const update = useAtomCommand(updateHtmlLibraryReview, { reportFailure: false });
  async function submit(change: HtmlLibraryReviewChange) {
    const result = await update({ environmentId, input: { version, change } });
    if (result._tag === "Success") return true;
    toastManager.add({ type: "error", title: gt`Could not update the review.` });
    return false;
  }

  const comments = review._tag === "Success" ? review.value.comments : [];
  return (
    <section className="space-y-3">
      <h3 className="text-sm font-semibold">
        <T>Comments on this version</T>
      </h3>
      {review._tag === "Failure" ? (
        <p role="status" className="text-xs text-muted-foreground">
          <T>Comments unavailable.</T>
        </p>
      ) : review._tag !== "Success" ? (
        <p role="status" className="text-xs text-muted-foreground">
          <T>Loading comments…</T>
        </p>
      ) : comments.length === 0 ? (
        <p className="text-xs text-muted-foreground">
          <T>No comments yet.</T>
        </p>
      ) : (
        <ol className="space-y-2">
          {comments.map((comment) => (
            <CommentThread
              key={comment.id}
              comment={comment}
              mayComment={mayComment}
              submit={submit}
            />
          ))}
        </ol>
      )}
      {mayComment && review._tag === "Success" ? (
        <CommentForm onSubmit={(body) => submit({ action: "addComment", body })} />
      ) : null}
    </section>
  );
}

export function HtmlPageReview({
  entry,
  versions,
  historyStatus,
  onOpenVersion,
  onRestored,
}: {
  readonly entry: HtmlLibraryEntry;
  readonly versions: readonly HtmlLibraryEntry[];
  readonly historyStatus: "Initial" | "Success" | "Failure";
  readonly onOpenVersion: (entry: HtmlLibraryEntry) => void;
  readonly onRestored: (entry: HtmlLibraryEntry) => void;
}) {
  const gt = useGT();
  const { environmentId } = entry;
  const mayRestore = useAtomValue(saveHtmlLibraryVersion.permissionAtom(environmentId));
  const save = useAtomCommand(saveHtmlLibraryVersion, { reportFailure: false });
  const [comparing, setComparing] = useState<{
    readonly before: HtmlLibraryEntry;
    readonly after: HtmlLibraryEntry;
  } | null>(null);
  const [restoring, setRestoring] = useState<{
    readonly entry: HtmlLibraryEntry;
    readonly number: number;
  } | null>(null);
  const [saving, setSaving] = useState(false);
  const [latest, previous] = versions;
  const selected = versions.findIndex(
    (version) => libraryEntryKey(version) === libraryEntryKey(entry),
  );

  async function restore() {
    if (restoring === null || saving || !mayRestore) return;
    setSaving(true);
    const { threadId, itemId } = restoring.entry;
    const result = await save({ environmentId, input: { threadId, itemId, restore: true } });
    setSaving(false);
    if (result._tag === "Failure") {
      toastManager.add({ type: "error", title: gt`Could not restore the version.` });
      return;
    }
    setRestoring(null);
    onRestored({ ...result.value.entry, environmentId });
  }

  return (
    <aside aria-label={gt`Page review`} className="space-y-4 p-4">
      <section className="space-y-2 border-b pb-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold">
            <T>Version history</T>
          </h3>
          {latest && previous ? (
            <Button
              size="sm"
              variant="outline"
              onClick={() =>
                setComparing({ before: selected > 0 ? entry : previous, after: latest })
              }
            >
              <T>Compare versions</T>
            </Button>
          ) : null}
        </div>
        {historyStatus === "Failure" ? (
          <p role="status" className="text-xs text-muted-foreground">
            <T>Version history unavailable.</T>
          </p>
        ) : null}
        <ol className="max-h-44 space-y-2 overflow-y-auto">
          {versions.map((version, index) => {
            const current = index === selected;
            const number = versions.length - index;
            return (
              <li key={libraryEntryKey(version)} className="rounded-md border p-2">
                <div className="flex flex-wrap items-center justify-between gap-1">
                  <Button
                    size="sm"
                    variant={current ? "secondary" : "ghost"}
                    aria-current={current ? "true" : undefined}
                    onClick={() => onOpenVersion(version)}
                  >
                    {historyStatus === "Success" ? (
                      gt`Version ${{ number }}`
                    ) : (
                      <T>Current version</T>
                    )}
                  </Button>
                  <span className="text-xs text-muted-foreground">
                    {version.restoredFromVersion !== undefined ? (
                      gt`Restored from version ${{ number: version.restoredFromVersion }}`
                    ) : version.editedByUser ? (
                      <T>User edit</T>
                    ) : (
                      (version.providerInstanceId ?? <T>Agent run</T>)
                    )}
                  </span>
                </div>
                <div className="mt-1 flex flex-wrap items-center gap-x-2 px-1 text-xs text-muted-foreground">
                  <Link
                    to="/$environmentId/$threadId"
                    params={{ environmentId, threadId: version.threadId }}
                    className="wrap-anywhere text-foreground underline-offset-2 hover:underline"
                  >
                    {version.threadTitle}
                  </Link>
                  <ReviewTime value={version.updatedAt} />
                  {mayRestore && index > 0 ? (
                    <Button
                      size="sm"
                      variant="ghost"
                      aria-label={gt`Restore version ${{ number }}`}
                      onClick={() => setRestoring({ entry: version, number })}
                    >
                      <T>Restore</T>
                    </Button>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ol>
      </section>
      <VersionDiscussion key={libraryEntryKey(entry)} entry={entry} />
      {comparing ? (
        <HtmlPageCompare
          versions={versions}
          initialBefore={comparing.before}
          initialAfter={comparing.after}
          onClose={() => setComparing(null)}
        />
      ) : null}
      {restoring && mayRestore ? (
        <AlertDialog open onOpenChange={(open) => !open && !saving && setRestoring(null)}>
          <AlertDialogPopup aboveMedia>
            <AlertDialogHeader>
              <AlertDialogTitle>
                {gt`Restore version ${{ number: restoring.number }}?`}
              </AlertDialogTitle>
              <AlertDialogDescription>
                <T>This makes a copy as the latest version and keeps the full history.</T>
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogClose render={<Button variant="outline" disabled={saving} />}>
                <T>Cancel</T>
              </AlertDialogClose>
              <Button disabled={saving} onClick={() => void restore()}>
                {saving ? <T>Restoring…</T> : <T>Restore</T>}
              </Button>
            </AlertDialogFooter>
          </AlertDialogPopup>
        </AlertDialog>
      ) : null}
    </aside>
  );
}
