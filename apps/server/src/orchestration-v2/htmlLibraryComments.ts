import {
  HtmlLibraryCommentAuthor,
  HtmlLibraryReviewError,
  type HtmlLibraryCommentThread,
  type HtmlLibraryReviewUpdate,
  type HtmlLibraryVersionRef,
} from "@t3tools/contracts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type * as SqlClient from "effect/sql/SqlClient";

const AuthorJson = Schema.fromJsonString(HtmlLibraryCommentAuthor);
const encodeAuthor = Schema.encodeSync(AuthorJson);
const decodeAuthor = Schema.decodeUnknownEffect(AuthorJson);

export const createHtmlLibraryCommentsTable = Effect.fn("htmlLibraryComments.createTable")(
  function* (sql: SqlClient.SqlClient) {
    yield* sql`
      CREATE TABLE IF NOT EXISTS html_library_comments (
        id TEXT PRIMARY KEY,
        thread_id TEXT NOT NULL,
        item_id TEXT NOT NULL,
        parent_id TEXT,
        author_json TEXT NOT NULL,
        body TEXT NOT NULL,
        created_at TEXT NOT NULL,
        resolved_at TEXT
      )
    `;
    yield* sql`
      CREATE INDEX IF NOT EXISTS html_library_comments_version_idx
      ON html_library_comments(thread_id, item_id)
    `;
  },
);

export const listHtmlLibraryComments = Effect.fn("htmlLibraryComments.list")(function* (
  sql: SqlClient.SqlClient,
  version: HtmlLibraryVersionRef,
) {
  const rows = yield* sql<{
    id: string;
    parentId: string | null;
    author: string;
    body: string;
    createdAt: string;
    resolvedAt: string | null;
  }>`
    SELECT id, parent_id AS parentId, author_json AS author, body,
      created_at AS createdAt, resolved_at AS resolvedAt
    FROM html_library_comments
    WHERE thread_id = ${version.threadId} AND item_id = ${version.itemId}
    ORDER BY rowid
  `;
  const threads: HtmlLibraryCommentThread[] = [];
  const repliesByThread = new Map<string, Array<HtmlLibraryCommentThread["replies"][number]>>();
  for (const { parentId, author, resolvedAt, ...fields } of rows) {
    const comment = { ...fields, author: yield* decodeAuthor(author) };
    if (parentId === null) {
      const replies: Array<typeof comment> = [];
      repliesByThread.set(comment.id, replies);
      threads.push({ ...comment, resolvedAt, replies });
    } else {
      repliesByThread.get(parentId)?.push(comment);
    }
  }
  return threads;
});

export const writeHtmlLibraryComment = Effect.fn("htmlLibraryComments.write")(function* (
  sql: SqlClient.SqlClient,
  { version: { threadId, itemId }, change }: HtmlLibraryReviewUpdate,
  author: HtmlLibraryCommentAuthor,
) {
  const now = DateTime.formatIso(yield* DateTime.now);
  if (change.action !== "addComment") {
    const roots = yield* sql`
      SELECT 1 FROM html_library_comments
      WHERE id = ${change.commentId} AND thread_id = ${threadId} AND item_id = ${itemId}
        AND parent_id IS NULL
    `;
    if (roots.length === 0) {
      return yield* new HtmlLibraryReviewError({ reason: "comment-not-found" });
    }
  }
  if (change.action === "addComment" || change.action === "reply") {
    const random = yield* SecureRandom.SecureRandom;
    const id = yield* random.uuidV4();
    const parentId = change.action === "reply" ? change.commentId : null;
    yield* sql`
      INSERT INTO html_library_comments
        (id, thread_id, item_id, parent_id, author_json, body, created_at)
      VALUES
        (${id}, ${threadId}, ${itemId}, ${parentId}, ${encodeAuthor(author)}, ${change.body}, ${now})
    `;
  } else {
    yield* sql`
      UPDATE html_library_comments
      SET resolved_at = ${change.action === "resolve" ? now : null}
      WHERE id = ${change.commentId}
    `;
  }
});
