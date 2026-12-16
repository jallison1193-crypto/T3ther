import {
  type OrchestrationV2ListHtmlLibraryInput,
  ProjectId,
  RunId,
  ThreadId,
  TurnItemId,
  WORK_MODE_TAG,
} from "@t3tools/contracts";
import { assert, describe, it } from "@effect/vitest";
import type { HtmlRenderReference } from "@t3tools/shared/htmlRender";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";

import { createAttachmentId } from "../attachmentStore.ts";
import * as OrchestrationEventStore from "../persistence/OrchestrationEventStore.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { traceSqlRouting } from "../persistence/testkit/SqliteRouting.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as HtmlLibrary from "./HtmlLibrary.ts";

const layerTest = HtmlLibrary.layer.pipe(
  Layer.provide(OrchestrationEventStore.layer),
  Layer.provideMerge(Layer.merge(SqlitePersistence.layerMemory, ServerSettings.layerTest())),
);
const at = "2026-11-21T13:00:00.000Z";

const addProject = Effect.fn("HtmlLibraryTest.addProject")(function* (
  id: string,
  options: { archived?: boolean; deleted?: boolean } = {},
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO projection_projects
      (project_id, title, workspace_root, scripts_json, created_at, updated_at, archived_at, deleted_at)
    VALUES (${id}, ${id}, ${id}, '[]', ${at}, ${at},
      ${options.archived ? at : null}, ${options.deleted ? at : null})
  `;
});

const addThread = Effect.fn("HtmlLibraryTest.addThread")(function* (
  id: string,
  options: {
    projectId?: string;
    archived?: boolean;
    deleted?: boolean;
    tags?: ReadonlyArray<string>;
    forkedFrom?: string;
  } = {},
) {
  const sql = yield* SqlClient.SqlClient;
  const payload = JSON.stringify({
    tags: options.tags,
    forkedFrom:
      options.forkedFrom === undefined
        ? undefined
        : { type: "run", threadId: options.forkedFrom, runId: "source-run" },
  });
  yield* sql`
    INSERT INTO orchestration_v2_projection_threads
      (thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
        created_at, updated_at, archived_at, deleted_at, payload_json)
    VALUES (${id}, ${options.projectId ?? "project"}, ${id}, 'codex', 'full-access', 'default',
      ${at}, ${at}, ${options.archived ? at : null}, ${options.deleted ? at : null}, ${payload})
  `;
});

const addCandidate = Effect.fn("HtmlLibraryTest.addCandidate")(function* (
  id: string,
  thread: string,
  output: unknown,
  options: { toolName?: string; status?: string; runId?: string; inline?: number } = {},
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO orchestration_v2_projection_turn_items
      (turn_item_id, thread_id, run_id, ordinal, type, status, updated_at, payload_json, inline_work_output)
    VALUES (${id}, ${thread}, ${options.runId ?? null}, 1, 'dynamic_tool', ${options.status ?? "completed"},
      ${at}, ${JSON.stringify({ toolName: options.toolName ?? "html_render", output })},
      ${options.inline ?? 1})
  `;
});

const referenceFor = (thread: string): HtmlRenderReference => ({
  attachmentId: createAttachmentId(thread, "html")!,
  title: "Published page",
  height: 420,
  heights: [[430, 550]],
});

describe("published HTML library", () => {
  it.effect(
    "lists producer-owned HTML from live and archived sources with current physical project and mode filters",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const library = yield* HtmlLibrary.HtmlLibrary;
        const source = referenceFor("Thread:Source");
        const local = referenceFor("fork");
        const rolledBack = referenceFor("Thread:Source");
        const deleted = referenceFor("deleted");
        const removedProject = referenceFor("removed-project");
        yield* addProject("project", { archived: true });
        yield* addProject("other");
        yield* addProject("removed", { deleted: true });
        yield* addThread("Thread:Source", { archived: true, tags: [WORK_MODE_TAG] });
        yield* addThread("fork", {
          projectId: "other",
          tags: ["Mode:work"],
          forkedFrom: "Thread:Source",
        });
        yield* addThread("deleted", { deleted: true });
        yield* addThread("removed-project", { projectId: "removed" });
        yield* sql`
        INSERT INTO orchestration_v2_projection_runs
          (run_id, thread_id, ordinal, provider, status, requested_at, payload_json)
        VALUES ('source-run', 'Thread:Source', 1, 'codex', 'completed', ${at}, '{}'),
          ('rollback', 'Thread:Source', 2, 'codex', 'rolled_back', ${at}, '{}')
      `;
        yield* addCandidate(
          "z-source",
          "Thread:Source",
          { htmlRender: source, html: "<html>body</html>" },
          {
            runId: "source-run",
          },
        );
        yield* addCandidate(
          "y-fork",
          "fork",
          [{ type: "text", text: JSON.stringify({ htmlRender: local }) }],
          { toolName: "mcp__t3-code__html_render" },
        );
        yield* addCandidate("x-foreign", "fork", { htmlRender: source });
        yield* addCandidate(
          "w-rollback",
          "Thread:Source",
          { htmlRender: rolledBack },
          {
            runId: "rollback",
          },
        );
        yield* addCandidate("v-deleted", "deleted", { htmlRender: deleted });
        yield* addCandidate("u-removed", "removed-project", {
          htmlRender: removedProject,
        });
        yield* addCandidate("t-error", "fork", {
          is_error: true,
          structuredContent: { htmlRender: local },
        });
        yield* addCandidate(
          "s-wrong-tool",
          "fork",
          { htmlRender: local },
          { toolName: "other.html_render" },
        );
        yield* addCandidate("r-pending", "fork", { htmlRender: local }, { status: "running" });
        yield* addCandidate("q-flag-off", "fork", { htmlRender: local }, { inline: 0 });
        yield* addCandidate("p-invalid-id", "fork", {
          htmlRender: { ...local, attachmentId: "fork-invalid" },
        });

        const all = yield* library.list({});
        assert.deepEqual(all, {
          entries: [
            {
              ...source,
              pinned: false,
              itemId: TurnItemId.make("z-source"),
              runId: RunId.make("source-run"),
              threadId: ThreadId.make("Thread:Source"),
              threadTitle: "Thread:Source",
              projectId: ProjectId.make("project"),
              projectTitle: "project",
              updatedAt: at,
              mode: "work",
            },
            {
              ...local,
              pinned: false,
              itemId: TurnItemId.make("y-fork"),
              threadId: ThreadId.make("fork"),
              threadTitle: "fork",
              projectId: ProjectId.make("other"),
              projectTitle: "other",
              updatedAt: at,
              mode: "code",
            },
          ],
          nextCursor: null,
        });
        assert.deepEqual((yield* library.list({ mode: "work" })).entries, all.entries.slice(0, 1));
        assert.deepEqual((yield* library.list({ mode: "code" })).entries, all.entries.slice(1));
        assert.deepEqual(
          (yield* library.list({ projectIds: [ProjectId.make("other")] })).entries,
          all.entries.slice(1),
        );
        assert.deepEqual(
          (yield* library.list({ projectIds: [ProjectId.make("other")], mode: "work" })).entries,
          [],
        );
        assert.deepEqual(
          (yield* library.list({
            projectIds: [ProjectId.make("other"), ProjectId.make("project")],
          })).entries,
          all.entries,
        );
        assert.deepEqual(yield* library.list({ projectIds: [] }), {
          entries: [],
          nextCursor: null,
        });
        const sourceExact = {
          threadId: ThreadId.make("Thread:Source"),
          itemId: TurnItemId.make("z-source"),
          attachmentId: source.attachmentId,
        };
        assert.deepEqual(
          yield* library.list({
            exact: sourceExact,
            mode: "work",
            projectIds: [ProjectId.make("project")],
          }),
          { entries: all.entries.slice(0, 1), nextCursor: null },
        );
        const empty = { entries: [], nextCursor: null };
        for (const filters of [
          { projectIds: [] },
          { projectIds: [ProjectId.make("other")] },
          { mode: "code" },
        ] satisfies ReadonlyArray<OrchestrationV2ListHtmlLibraryInput>) {
          assert.deepEqual(yield* library.list({ ...filters, exact: sourceExact }), empty);
        }
        for (const [threadId, itemId, attachmentId] of [
          ["fork", "z-source", source.attachmentId],
          ["Thread:Source", "missing", source.attachmentId],
          ["Thread:Source", "z-source", rolledBack.attachmentId],
          ["fork", "x-foreign", source.attachmentId],
          ["Thread:Source", "w-rollback", rolledBack.attachmentId],
          ["deleted", "v-deleted", deleted.attachmentId],
          ["removed-project", "u-removed", removedProject.attachmentId],
        ] as const) {
          const exact = {
            threadId: ThreadId.make(threadId),
            itemId: TurnItemId.make(itemId),
            attachmentId,
          };
          assert.deepEqual(yield* library.list({ exact }), empty, itemId);
        }
        yield* sql`UPDATE orchestration_v2_projection_threads SET payload_json = '{"tags":["mode:work"]}'
        WHERE thread_id = 'fork'`;
        assert.deepEqual(
          (yield* library.list({ mode: "work" })).entries.map((entry) => entry.itemId),
          ["z-source", "y-fork"],
        );
      }).pipe(Effect.provide(layerTest)),
  );

  it.effect(
    "advances over ties, skipped candidates and duplicate references without omitting the next result",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const library = yield* HtmlLibrary.HtmlLibrary;
        yield* addProject("project");
        yield* addThread("source");
        yield* sql`
        WITH RECURSIVE candidates(value) AS (
          VALUES (1) UNION ALL SELECT value + 1 FROM candidates WHERE value < 100
        )
        INSERT INTO orchestration_v2_projection_turn_items
          (turn_item_id, thread_id, ordinal, type, status, updated_at, payload_json, inline_work_output)
        SELECT printf('z-%03d', value), 'source', value, 'dynamic_tool', 'completed', ${at}, '{}', 1
        FROM candidates
      `;
        const first = referenceFor("source");
        yield* addCandidate("a-3", "source", { htmlRender: first });
        yield* addCandidate("a-2", "source", { htmlRender: first });
        yield* addCandidate("a-1", "source", { htmlRender: referenceFor("source") });
        yield* addCandidate(
          "a-0",
          "source",
          { structuredContent: { htmlRender: referenceFor("source") } },
          { toolName: "execute" },
        );

        const page = yield* library.list({ limit: 2 });
        assert.deepEqual(page, {
          entries: [],
          nextCursor: { updatedAt: at, itemId: TurnItemId.make("z-001") },
        });
        assert.isNotNull(page.nextCursor);
        const next = yield* library.list({ limit: 2, cursor: page.nextCursor! });
        assert.deepEqual(
          next.entries.map((entry) => entry.itemId),
          ["a-3", "a-1"],
        );
        assert.deepEqual(next.nextCursor, { updatedAt: at, itemId: TurnItemId.make("a-1") });
        const exactItem = TurnItemId.make("a-2");
        const exact = yield* library.list({
          limit: 1,
          cursor: next.nextCursor!,
          exact: {
            threadId: ThreadId.make("source"),
            itemId: exactItem,
            attachmentId: first.attachmentId,
          },
        });
        assert.deepEqual(
          exact.entries.map((entry) => [entry.itemId, entry.attachmentId]),
          [[exactItem, first.attachmentId]],
        );
        assert.isNull(exact.nextCursor);
        const last = yield* library.list({ limit: 2, cursor: next.nextCursor! });
        assert.deepEqual(
          last.entries.map((entry) => entry.itemId),
          ["a-0"],
        );
        assert.isNull(last.nextCursor);
      }).pipe(Effect.provide(layerTest)),
  );

  it.effect(
    "uses indexes for the initial scan, keyset seek, and exact lookup without sorting",
    () =>
      Effect.gen(function* () {
        const library = yield* HtmlLibrary.HtmlLibrary;
        const sql = yield* SqlClient.SqlClient;
        for (const { input, bindings, access } of [
          {
            input: {},
            bindings: [101],
            access: "SCAN item USING INDEX orchestration_v2_projection_turn_items_html_library_idx",
          },
          {
            input: {
              projectIds: [ProjectId.make("other")],
              cursor: { updatedAt: at, itemId: TurnItemId.make("item") },
            },
            bindings: ["other", at, "item", 101],
            access:
              "SEARCH item USING INDEX orchestration_v2_projection_turn_items_html_library_idx",
          },
          {
            input: {
              exact: {
                threadId: ThreadId.make("source"),
                itemId: TurnItemId.make("item"),
                attachmentId: referenceFor("source").attachmentId,
              },
            },
            bindings: ["item", "source"],
            access:
              "SEARCH item USING INDEX sqlite_autoindex_orchestration_v2_projection_turn_items_1",
          },
        ] satisfies ReadonlyArray<{
          input: OrchestrationV2ListHtmlLibraryInput;
          bindings: ReadonlyArray<string | number>;
          access: string;
        }>) {
          const trace = traceSqlRouting();
          yield* trace.trace(library.list(input));
          // Published pages and user-saved versions are read separately.
          assert.lengthOf(trace.queries, 2);
          const plan = yield* sql.unsafe<{ detail: string }>(
            `EXPLAIN QUERY PLAN ${trace.queries[0]!.query}`,
            bindings,
          );
          assert.include(plan[0]?.detail, access);
          assert.notInclude(plan.map((row) => row.detail).join("\n"), "TEMP B-TREE");
          const savedPlan = yield* sql.unsafe<{ detail: string }>(
            `EXPLAIN QUERY PLAN ${trace.queries[1]!.query}`,
            bindings,
          );
          assert.include(
            savedPlan[0]?.detail,
            "exact" in input
              ? "USING INDEX sqlite_autoindex_html_library_user_versions_1"
              : "USING INDEX html_library_user_versions_order_idx",
          );
          assert.notInclude(savedPlan.map((row) => row.detail).join("\n"), "TEMP B-TREE");
        }
      }).pipe(Effect.provide(layerTest)),
  );

  it.effect(
    "applies title overrides and pin flags, and looks up pinned live entries in pin order by primary key",
    () =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        const library = yield* HtmlLibrary.HtmlLibrary;
        const settings = yield* ServerSettings.ServerSettingsService;
        yield* addProject("project");
        yield* addProject("other");
        yield* addThread("work-thread", { projectId: "project", tags: [WORK_MODE_TAG] });
        yield* addThread("code-thread", { projectId: "other" });
        yield* addThread("deleted-thread", { projectId: "project", deleted: true });
        yield* sql`
          INSERT INTO orchestration_v2_projection_runs
            (run_id, thread_id, ordinal, provider, status, requested_at, payload_json)
          VALUES ('rolled-back', 'work-thread', 1, 'codex', 'rolled_back', ${at}, '{}')
        `;
        const olderPin = referenceFor("work-thread");
        const newerPin = referenceFor("code-thread");
        const renamedOnly = referenceFor("code-thread");
        const deletedRef = referenceFor("deleted-thread");
        const rolledBackRef = referenceFor("work-thread");
        yield* addCandidate("item-older", "work-thread", { htmlRender: olderPin });
        yield* addCandidate("item-newer", "code-thread", { htmlRender: newerPin });
        yield* addCandidate("item-renamed", "code-thread", { htmlRender: renamedOnly });
        yield* addCandidate("item-deleted", "deleted-thread", { htmlRender: deletedRef });
        yield* addCandidate(
          "item-rollback",
          "work-thread",
          { htmlRender: rolledBackRef },
          { runId: "rolled-back" },
        );

        yield* settings.updateSettings({
          htmlLibraryEntries: {
            [olderPin.attachmentId]: {
              threadId: ThreadId.make("work-thread"),
              itemId: TurnItemId.make("item-older"),
              title: "Custom work title",
              pinnedAt: "2026-11-22T01:00:00.000Z",
            },
            [newerPin.attachmentId]: {
              threadId: ThreadId.make("code-thread"),
              itemId: TurnItemId.make("item-newer"),
              pinnedAt: "2026-11-22T02:00:00.000Z",
            },
            [renamedOnly.attachmentId]: {
              threadId: ThreadId.make("code-thread"),
              itemId: TurnItemId.make("item-renamed"),
              title: "Renamed only",
            },
            [deletedRef.attachmentId]: {
              threadId: ThreadId.make("deleted-thread"),
              itemId: TurnItemId.make("item-deleted"),
              pinnedAt: "2026-11-22T03:00:00.000Z",
            },
            [rolledBackRef.attachmentId]: {
              threadId: ThreadId.make("work-thread"),
              itemId: TurnItemId.make("item-rollback"),
              pinnedAt: "2026-11-22T04:00:00.000Z",
            },
          },
        });

        const all = yield* library.list({});
        assert.deepEqual(
          all.entries.map((entry) => ({
            itemId: entry.itemId,
            title: entry.title,
            pinned: entry.pinned,
            pinnedAt: entry.pinnedAt,
          })),
          [
            {
              itemId: TurnItemId.make("item-renamed"),
              title: "Renamed only",
              pinned: false,
              pinnedAt: undefined,
            },
            {
              itemId: TurnItemId.make("item-older"),
              title: "Custom work title",
              pinned: true,
              pinnedAt: "2026-11-22T01:00:00.000Z",
            },
            {
              itemId: TurnItemId.make("item-newer"),
              title: "Published page",
              pinned: true,
              pinnedAt: "2026-11-22T02:00:00.000Z",
            },
          ],
        );

        const trace = traceSqlRouting();
        const pinnedAll = yield* trace.trace(library.list({ pinned: true }));
        assert.isNull(pinnedAll.nextCursor);
        assert.deepEqual(
          pinnedAll.entries.map((entry) => ({
            itemId: entry.itemId,
            title: entry.title,
            pinned: entry.pinned,
            pinnedAt: entry.pinnedAt,
          })),
          [
            {
              itemId: TurnItemId.make("item-newer"),
              title: "Published page",
              pinned: true,
              pinnedAt: "2026-11-22T02:00:00.000Z",
            },
            {
              itemId: TurnItemId.make("item-older"),
              title: "Custom work title",
              pinned: true,
              pinnedAt: "2026-11-22T01:00:00.000Z",
            },
          ],
        );
        assert.lengthOf(trace.queries, 2);
        const savedPlan = yield* sql.unsafe<{ detail: string }>(
          `EXPLAIN QUERY PLAN ${trace.queries[1]!.query}`,
          ["item-older", "item-newer", "item-deleted", "item-rollback"],
        );
        assert.include(
          savedPlan[0]?.detail,
          "SEARCH item USING INDEX sqlite_autoindex_html_library",
        );
        const plan = yield* sql.unsafe<{ detail: string }>(
          `EXPLAIN QUERY PLAN ${trace.queries[0]!.query}`,
          ["item-older", "item-newer", "item-deleted", "item-rollback"],
        );
        assert.include(plan[0]?.detail, "SEARCH item USING INDEX");
        assert.notInclude(
          plan[0]?.detail,
          "orchestration_v2_projection_turn_items_html_library_idx",
        );

        const pinnedWork = yield* library.list({ pinned: true, mode: "work" });
        assert.deepEqual(
          pinnedWork.entries.map((entry) => entry.itemId),
          [TurnItemId.make("item-older")],
        );
        assert.deepEqual(
          yield* library.list({
            pinned: true,
            exact: {
              threadId: ThreadId.make("work-thread"),
              itemId: TurnItemId.make("item-older"),
              attachmentId: olderPin.attachmentId,
            },
          }),
          pinnedWork,
        );
        assert.deepEqual(
          yield* library.list({
            pinned: true,
            exact: {
              threadId: ThreadId.make("code-thread"),
              itemId: TurnItemId.make("item-renamed"),
              attachmentId: renamedOnly.attachmentId,
            },
          }),
          { entries: [], nextCursor: null },
        );
        const pinnedOther = yield* library.list({
          pinned: true,
          projectIds: [ProjectId.make("other")],
        });
        assert.deepEqual(
          pinnedOther.entries.map((entry) => entry.itemId),
          [TurnItemId.make("item-newer")],
        );
      }).pipe(Effect.provide(layerTest)),
  );
});

describe("HTML library artifact versions", () => {
  const addVersion = Effect.fn("HtmlLibraryTest.addVersion")(function* (
    id: string,
    thread: string,
    reference: HtmlRenderReference,
    updatedAt: string,
    runId?: string,
  ) {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      INSERT INTO orchestration_v2_projection_turn_items
        (turn_item_id, thread_id, run_id, ordinal, type, status, updated_at, payload_json, inline_work_output)
      VALUES (${id}, ${thread}, ${runId ?? null}, 1, 'dynamic_tool', 'completed', ${updatedAt},
        ${JSON.stringify({ toolName: "html_render", output: { htmlRender: reference } })}, 1)
    `;
  });
  const exactFor = (entry: { threadId: string; itemId: string; attachmentId: string }) => ({
    threadId: ThreadId.make(entry.threadId),
    itemId: TurnItemId.make(entry.itemId),
    attachmentId: entry.attachmentId,
  });
  const day = (hour: number) => `2026-11-22T${String(hour).padStart(2, "0")}:00:00.000Z`;

  it.effect("keeps the old version link while latest follows a republish", () =>
    Effect.gen(function* () {
      const library = yield* HtmlLibrary.HtmlLibrary;
      yield* addProject("a");
      yield* addThread("t1", { projectId: "a" });
      yield* addThread("t2", { projectId: "a" });
      const v1 = referenceFor("t1");
      const v2 = { ...referenceFor("t2"), artifactId: v1.attachmentId, title: "Page v2" };
      yield* addVersion("item-v1", "t1", v1, day(1));
      yield* addVersion("item-v2", "t2", v2, day(2));

      const exactV1 = yield* library.list({
        exact: exactFor({ threadId: "t1", itemId: "item-v1", attachmentId: v1.attachmentId }),
      });
      assert.deepEqual(
        exactV1.entries.map((entry) => entry.itemId),
        [TurnItemId.make("item-v1")],
      );
      const latest = yield* library.list({ latest: { artifactId: v1.attachmentId } });
      assert.deepEqual(
        latest.entries.map((entry) => [entry.itemId, entry.title, entry.artifactId]),
        [[TurnItemId.make("item-v2"), "Page v2", v1.attachmentId]],
      );
      assert.isNull(latest.nextCursor);
      // A page published before the field existed is its own artifact.
      yield* addThread("legacy", { projectId: "a" });
      const legacy = referenceFor("legacy");
      yield* addVersion("item-legacy", "legacy", legacy, day(3));
      const lone = yield* library.list({ latest: { artifactId: legacy.attachmentId } });
      assert.deepEqual(
        lone.entries.map((entry) => [entry.itemId, entry.artifactId]),
        [[TurnItemId.make("item-legacy"), undefined]],
      );
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("scopes lookups to the project and ignores an id copied into another project", () =>
    Effect.gen(function* () {
      const library = yield* HtmlLibrary.HtmlLibrary;
      yield* addProject("a");
      yield* addProject("b");
      yield* addThread("ta", { projectId: "a" });
      yield* addThread("tb", { projectId: "b" });
      const original = referenceFor("ta");
      const forged = { ...referenceFor("tb"), artifactId: original.attachmentId };
      yield* addVersion("item-a", "ta", original, day(1));
      yield* addVersion("item-b", "tb", forged, day(2));
      const projectA = ProjectId.make("a");
      const projectB = ProjectId.make("b");

      const inA = yield* library.list({
        projectIds: [projectA],
        latest: { artifactId: original.attachmentId },
      });
      assert.deepEqual(
        inA.entries.map((entry) => entry.itemId),
        [TurnItemId.make("item-a")],
      );
      // Searching both projects still answers with the page's own lineage.
      const both = yield* library.list({
        projectIds: [projectA, projectB],
        latest: { artifactId: original.attachmentId },
      });
      assert.deepEqual(
        both.entries.map((entry) => entry.itemId),
        [TurnItemId.make("item-a")],
      );
      const global = yield* library.list({ latest: { artifactId: original.attachmentId } });
      assert.deepEqual(
        global.entries.map((entry) => entry.itemId),
        [TurnItemId.make("item-a")],
      );
      const wrongProject = {
        projectIds: [projectB],
        exact: exactFor({ threadId: "ta", itemId: "item-a", attachmentId: original.attachmentId }),
      };
      assert.deepEqual((yield* library.list(wrongProject)).entries, []);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("answers a page's origin project the same way from every view", () =>
    Effect.gen(function* () {
      const library = yield* HtmlLibrary.HtmlLibrary;
      yield* addProject("a");
      yield* addProject("b");
      yield* addThread("ta", { projectId: "a" });
      yield* addThread("tb", { projectId: "b" });
      const original = referenceFor("ta");
      const revisedElsewhere = { ...referenceFor("tb"), artifactId: original.attachmentId };
      yield* addVersion("item-a", "ta", original, day(1));
      yield* addVersion("item-b", "tb", revisedElsewhere, day(2));
      const latest = { artifactId: original.attachmentId };

      assert.deepEqual(
        (yield* library.list({ latest })).entries.map((entry) => entry.itemId),
        [TurnItemId.make("item-a")],
      );
      // Project B's Library must not answer the same link with its own revision.
      assert.deepEqual(
        (yield* library.list({ projectIds: [ProjectId.make("b")], latest })).entries,
        [],
      );
      assert.strictEqual(yield* library.originProject(original.attachmentId), ProjectId.make("a"));
      assert.isUndefined(yield* library.originProject("never-published"));
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("falls back to the previous version when the newest is rolled back or deleted", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const library = yield* HtmlLibrary.HtmlLibrary;
      yield* addProject("a");
      yield* addThread("t1", { projectId: "a" });
      yield* addThread("t2", { projectId: "a" });
      yield* addThread("t3", { projectId: "a" });
      yield* sql`
        INSERT INTO orchestration_v2_projection_runs
          (run_id, thread_id, ordinal, provider, status, requested_at, payload_json)
        VALUES ('rolled', 't2', 1, 'codex', 'rolled_back', ${at}, '{}')
      `;
      const v1 = referenceFor("t1");
      yield* addVersion("item-v1", "t1", v1, day(1));
      yield* addVersion(
        "item-v2",
        "t2",
        { ...referenceFor("t2"), artifactId: v1.attachmentId },
        day(2),
        "rolled",
      );
      const latest = { latest: { artifactId: v1.attachmentId } };
      assert.deepEqual(
        (yield* library.list(latest)).entries.map((entry) => entry.itemId),
        [TurnItemId.make("item-v1")],
      );

      yield* addVersion(
        "item-v3",
        "t3",
        { ...referenceFor("t3"), artifactId: v1.attachmentId },
        day(3),
      );
      assert.deepEqual(
        (yield* library.list(latest)).entries.map((entry) => entry.itemId),
        [TurnItemId.make("item-v3")],
      );
      yield* sql`UPDATE orchestration_v2_projection_threads SET deleted_at = ${at} WHERE thread_id = 't3'`;
      assert.deepEqual(
        (yield* library.list(latest)).entries.map((entry) => entry.itemId),
        [TurnItemId.make("item-v1")],
      );

      // Deleting the thread that holds v1 empties its version link but not the newer ones.
      yield* sql`UPDATE orchestration_v2_projection_threads SET deleted_at = NULL WHERE thread_id = 't3'`;
      yield* sql`UPDATE orchestration_v2_projection_threads SET deleted_at = ${at} WHERE thread_id = 't1'`;
      assert.deepEqual(
        (yield* library.list({
          exact: exactFor({ threadId: "t1", itemId: "item-v1", attachmentId: v1.attachmentId }),
        })).entries,
        [],
      );
      assert.deepEqual(
        (yield* library.list(latest)).entries.map((entry) => entry.itemId),
        [TurnItemId.make("item-v3")],
      );
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("finds an artifact among more than a page of newer unrelated rows", () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const library = yield* HtmlLibrary.HtmlLibrary;
      yield* addProject("a");
      yield* addThread("old", { projectId: "a" });
      yield* addThread("busy", { projectId: "a" });
      const old = referenceFor("old");
      yield* addVersion("item-old", "old", old, day(1));
      for (let index = 0; index < 150; index++) {
        yield* addVersion(
          `item-noise-${String(index).padStart(3, "0")}`,
          "busy",
          referenceFor("busy"),
          day(2),
        );
      }
      const found = yield* library.list({ latest: { artifactId: old.attachmentId } });
      assert.deepEqual(
        found.entries.map((entry) => entry.itemId),
        [TurnItemId.make("item-old")],
      );
      // LIKE wildcards in an id match nothing extra.
      for (const artifactId of ["%", "_", "item-%", "\\"]) {
        assert.deepEqual((yield* library.list({ latest: { artifactId } })).entries, [], artifactId);
      }
      assert.isAbove(
        (yield* sql<{
          count: number;
        }>`SELECT COUNT(*) AS count FROM orchestration_v2_projection_turn_items`)[0]!.count,
        100,
      );
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("keeps a version's pin and rename across a republish", () =>
    Effect.gen(function* () {
      const library = yield* HtmlLibrary.HtmlLibrary;
      yield* addProject("a");
      yield* addThread("t1", { projectId: "a" });
      yield* addThread("t2", { projectId: "a" });
      const v1 = referenceFor("t1");
      yield* addVersion("item-v1", "t1", v1, day(1));
      yield* library.updateEntry({
        action: "pin",
        threadId: ThreadId.make("t1"),
        itemId: TurnItemId.make("item-v1"),
      });
      yield* library.updateEntry({
        action: "rename",
        threadId: ThreadId.make("t1"),
        itemId: TurnItemId.make("item-v1"),
        title: "Quarterly",
      });
      yield* addVersion(
        "item-v2",
        "t2",
        { ...referenceFor("t2"), artifactId: v1.attachmentId },
        day(2),
      );

      const exact = yield* library.list({
        exact: exactFor({ threadId: "t1", itemId: "item-v1", attachmentId: v1.attachmentId }),
      });
      assert.deepEqual(
        exact.entries.map((entry) => [entry.title, entry.pinned]),
        [["Quarterly", true]],
      );
      const latest = yield* library.list({ latest: { artifactId: v1.attachmentId } });
      assert.deepEqual(
        latest.entries.map((entry) => [entry.itemId, entry.pinned]),
        [[TurnItemId.make("item-v2"), false]],
      );
      assert.deepEqual(
        (yield* library.list({ pinned: true })).entries.map((entry) => entry.itemId),
        [TurnItemId.make("item-v1")],
      );
    }).pipe(Effect.provide(layerTest)),
  );
});
