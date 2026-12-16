import type { ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import type * as SqlClient from "effect/sql/SqlClient";

/**
 * Pages a user saved from the Library. They are not turn items, so they live in a fork-only table:
 * a numbered migration would collide with upstream's next migration id. Column names match the turn
 * item projection so the Library can filter and page both the same way.
 */
export const createHtmlLibraryUserVersionsTable = Effect.fn("htmlLibraryUserVersions.createTable")(
  function* (sql: SqlClient.SqlClient) {
    yield* sql`
    CREATE TABLE IF NOT EXISTS html_library_user_versions (
      turn_item_id TEXT PRIMARY KEY,
      thread_id TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      payload_json TEXT NOT NULL
    )
  `;
    yield* sql`
    CREATE INDEX IF NOT EXISTS html_library_user_versions_order_idx
    ON html_library_user_versions(updated_at DESC, turn_item_id DESC)
  `;
  },
);

/** The files a thread's user versions own, so deleting the thread frees them too. */
export const htmlLibraryUserVersionAttachmentIds = Effect.fn(
  "htmlLibraryUserVersions.attachmentIds",
)(function* (sql: SqlClient.SqlClient, threadId: ThreadId) {
  // The table only exists once the Library service has started on this database.
  const table = yield* sql`
    SELECT 1 FROM sqlite_master
    WHERE type = 'table' AND name = 'html_library_user_versions'
  `;
  if (table.length === 0) return [];
  const rows = yield* sql<{ id: string }>`
    SELECT json_extract(payload_json, '$.output.htmlRender.attachmentId') AS id
    FROM html_library_user_versions
    WHERE thread_id = ${threadId}
  `;
  return rows.map((row) => row.id);
});
