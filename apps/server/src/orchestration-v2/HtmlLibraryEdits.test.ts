import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  EventId,
  ORCHESTRATION_V2_WS_METHODS,
  ProviderInstanceId,
  ThreadId,
  TurnItemId,
  WsRpcGroup,
} from "@t3tools/contracts";
import type { HtmlRenderReference } from "@t3tools/shared/htmlRender";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as RpcTest from "effect/rpc/RpcTest";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import { createAttachmentId } from "../attachmentStore.ts";
import * as RpcAuthorization from "../auth/RpcAuthorization.ts";
import * as ServerConfig from "../config.ts";
import * as OrchestrationEventStore from "../persistence/OrchestrationEventStore.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as EventSink from "./EventSink.ts";
import * as EventStore from "./EventStore.ts";
import * as HtmlLibrary from "./HtmlLibrary.ts";
import * as HtmlLibraryEdits from "./HtmlLibraryEdits.ts";
import * as ProjectionMaintenance from "./ProjectionMaintenance.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import { ResourceCleanupError } from "./ResourceCleanupService.ts";

const at = "2026-11-21T13:00:00.000Z";

const layerTest = HtmlLibraryEdits.layer.pipe(
  Layer.provideMerge(HtmlLibrary.layer),
  Layer.provideMerge(EventSink.layer),
  Layer.provide(EventStore.layerFromOrchestrationEventStore),
  Layer.provideMerge(ProjectionStore.layer),
  Layer.provideMerge(ProjectionMaintenance.layer),
  Layer.provide(OrchestrationEventStore.layer),
  Layer.provideMerge(Layer.merge(SqlitePersistence.layerMemory, ServerSettings.layerTest())),
  Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix: "t3-html-edits-" })),
  Layer.provideMerge(Layer.merge(NodeServices.layer, NodeCrypto.layer)),
);

const addProject = Effect.fn("HtmlLibraryEditsTest.addProject")(function* (id: string) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO projection_projects
      (project_id, title, workspace_root, scripts_json, created_at, updated_at, archived_at, deleted_at)
    VALUES (${id}, ${id}, ${id}, '[]', ${at}, ${at}, NULL, NULL)
  `;
});

const addThread = Effect.fn("HtmlLibraryEditsTest.addThread")(function* (
  id: string,
  projectId = "project",
  deletedAt: string | null = null,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO orchestration_v2_projection_threads
      (thread_id, project_id, title, default_provider, runtime_mode, interaction_mode,
        created_at, updated_at, archived_at, deleted_at, payload_json)
    VALUES (${id}, ${projectId}, ${id}, 'codex', 'full-access', 'default',
      ${at}, ${at}, NULL, ${deletedAt}, '{}')
  `;
});

const addPublished = Effect.fn("HtmlLibraryEditsTest.addPublished")(function* (
  itemId: string,
  thread: string,
  reference: HtmlRenderReference,
  updatedAt = at,
) {
  const sql = yield* SqlClient.SqlClient;
  yield* sql`
    INSERT INTO orchestration_v2_projection_turn_items
      (turn_item_id, thread_id, run_id, ordinal, type, status, updated_at, payload_json, inline_work_output)
    VALUES (${itemId}, ${thread}, NULL, 1, 'dynamic_tool', 'completed', ${updatedAt},
      ${JSON.stringify({ toolName: "html_render", output: { htmlRender: reference } })}, 1)
  `;
});

const published = (thread: string): HtmlRenderReference => {
  const attachmentId = createAttachmentId(thread, "html")!;
  return { attachmentId, artifactId: attachmentId, title: "Report", height: 420 };
};

const readPage = Effect.fn("HtmlLibraryEditsTest.readPage")(function* (attachmentId: string) {
  const config = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  return yield* fileSystem.readFileString(path.join(config.attachmentsDir, `${attachmentId}.html`));
});

const setup = Effect.fn("HtmlLibraryEditsTest.setup")(function* () {
  yield* TestClock.setTime(Date.parse("2026-11-22T00:00:00.000Z"));
  const config = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  yield* fileSystem.makeDirectory(config.attachmentsDir, { recursive: true });
  yield* addProject("project");
  yield* addProject("other");
  yield* addThread("source");
  const reference = published("source");
  yield* addPublished("item-1", "source", reference);
  return reference;
});

const base = { threadId: ThreadId.make("source"), itemId: TurnItemId.make("item-1") };

describe("saving an edited library page", () => {
  it.effect("adds a version of the same page without changing the old one", () =>
    Effect.gen(function* () {
      const reference = yield* setup();
      const edits = yield* HtmlLibraryEdits.HtmlLibraryEdits;
      const library = yield* HtmlLibrary.HtmlLibrary;

      const { entry } = yield* edits.save({
        ...base,
        html: "<!doctype html><html><head></head><body>edited</body></html>",
      });

      assert.strictEqual(entry.artifactId, reference.artifactId);
      assert.notStrictEqual(entry.attachmentId, reference.attachmentId);
      assert.strictEqual(entry.title, "Report");
      assert.strictEqual(entry.editedByUser, true);
      assert.strictEqual(entry.threadId, "source");
      assert.strictEqual(entry.projectId, "project");

      const latest = yield* library.list({ latest: { artifactId: reference.attachmentId } });
      assert.deepEqual(latest.entries, [entry]);
      const exact = yield* library.list({
        exact: { ...base, attachmentId: reference.attachmentId },
      });
      assert.strictEqual(exact.entries[0]?.attachmentId, reference.attachmentId);
      assert.strictEqual(exact.entries[0]?.editedByUser, undefined);
      const exactNew = yield* library.list({
        exact: {
          threadId: entry.threadId,
          itemId: entry.itemId,
          attachmentId: entry.attachmentId,
        },
      });
      assert.deepEqual(exactNew.entries, [entry]);

      const first = yield* library.list({ limit: 1 });
      assert.deepEqual(first.entries, [entry]);
      const second = yield* library.list({ limit: 1, cursor: first.nextCursor! });
      assert.strictEqual(second.entries[0]?.attachmentId, reference.attachmentId);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("keeps one bootstrap when a published page is saved again", () =>
    Effect.gen(function* () {
      yield* setup();
      const edits = yield* HtmlLibraryEdits.HtmlLibraryEdits;
      const first = yield* edits.save({ ...base, html: "<p>one</p>" });
      const stored = yield* readPage(first.entry.attachmentId);
      const second = yield* edits.save({
        threadId: first.entry.threadId,
        itemId: first.entry.itemId,
        html: stored.replace("<p>one</p>", "<p>two</p>"),
      });
      const again = yield* readPage(second.entry.attachmentId);
      assert.strictEqual(again.match(/id="t3-theme"/g)?.length, 1);
      assert.include(again, "<p>two</p>");
      assert.strictEqual(second.entry.artifactId, first.entry.artifactId);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("restores a snapshot as the latest version and preserves the stored files", () =>
    Effect.gen(function* () {
      const reference = yield* setup();
      const edits = yield* HtmlLibraryEdits.HtmlLibraryEdits;
      const library = yield* HtmlLibrary.HtmlLibrary;
      const first = (yield* edits.save({ ...base, html: "<p>Earlier</p>" })).entry;
      const second = (yield* edits.save({ ...base, html: "<p>Later</p>" })).entry;
      const earlierHtml = yield* readPage(first.attachmentId);
      const laterHtml = yield* readPage(second.attachmentId);

      const { entry } = yield* edits.save({
        threadId: first.threadId,
        itemId: first.itemId,
        restore: true,
      });

      assert.strictEqual(entry.restoredFromVersion, 2);
      assert.notStrictEqual(entry.attachmentId, first.attachmentId);
      assert.deepEqual((yield* library.history(entry)).entries, [
        entry,
        second,
        first,
        (yield* library.findVersion(base))!,
      ]);
      assert.deepEqual(
        (yield* library.list({ latest: { artifactId: reference.attachmentId } })).entries,
        [entry],
      );
      assert.strictEqual(yield* readPage(entry.attachmentId), earlierHtml);
      assert.strictEqual(yield* readPage(first.attachmentId), earlierHtml);
      assert.strictEqual(yield* readPage(second.attachmentId), laterHtml);
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("notifies open history for saved, restored and republished versions", () =>
    Effect.gen(function* () {
      const reference = yield* setup();
      const edits = yield* HtmlLibraryEdits.HtmlLibraryEdits;
      const library = yield* HtmlLibrary.HtmlLibrary;
      const sink = yield* EventSink.EventSinkV2;
      const pull = yield* Stream.toPull(library.subscribeHistory(base));
      assert.deepEqual(yield* pull, [null]);

      const saved = (yield* edits.save({ ...base, html: "<p>Edited</p>" })).entry;
      assert.deepEqual(yield* pull, [null]);
      assert.strictEqual((yield* library.history(base)).entries[0]?.itemId, saved.itemId);

      yield* addThread("republisher");
      const threadId = ThreadId.make("republisher");
      const itemId = TurnItemId.make("republished");
      const now = DateTime.makeUnsafe("2026-11-23T00:00:00.000Z");
      yield* sink.write({
        events: [
          {
            id: EventId.make("republished"),
            type: "turn-item.updated",
            threadId,
            occurredAt: now,
            payload: {
              id: itemId,
              threadId,
              runId: null,
              nodeId: null,
              providerThreadId: null,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: 1,
              status: "completed",
              title: "Report",
              startedAt: now,
              completedAt: now,
              updatedAt: now,
              type: "dynamic_tool",
              toolName: "html_render",
              input: {},
              output: {
                htmlRender: { ...published(threadId), artifactId: reference.attachmentId },
              },
            },
          },
        ],
      });
      assert.deepEqual(yield* pull, [null]);
      assert.strictEqual((yield* library.history(base)).entries[0]?.itemId, itemId);

      yield* TestClock.setTime(Date.parse("2026-11-24T00:00:00.000Z"));
      const restored = (yield* edits.save({ ...saved, restore: true })).entry;
      assert.deepEqual(yield* pull, [null]);
      const reconnect = yield* Stream.toPull(library.subscribeHistory(base));
      assert.deepEqual(yield* reconnect, [null]);
      assert.deepEqual(
        (yield* library.history(base)).entries.map((entry) => entry.itemId),
        [restored.itemId, itemId, saved.itemId, base.itemId],
      );
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );

  it.effect("lets the saved version be pinned, renamed and found among pins", () =>
    Effect.gen(function* () {
      yield* setup();
      const edits = yield* HtmlLibraryEdits.HtmlLibraryEdits;
      const library = yield* HtmlLibrary.HtmlLibrary;
      const { entry } = yield* edits.save({ ...base, html: "<p>x</p>" });
      const target = { threadId: entry.threadId, itemId: entry.itemId };
      yield* library.updateEntry({ action: "pin", ...target });
      yield* library.updateEntry({ action: "rename", title: "Final", ...target });
      const pinned = yield* library.list({ pinned: true });
      assert.deepEqual(
        pinned.entries.map((item) => [item.title, item.editedByUser]),
        [["Final", true]],
      );
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("saves beside the page's origin project when the base was copied elsewhere", () =>
    Effect.gen(function* () {
      const reference = yield* setup();
      yield* addThread("copy", "other");
      const copied = { ...published("copy"), artifactId: reference.attachmentId };
      yield* addPublished("item-copy", "copy", copied, "2026-11-21T14:00:00.000Z");
      const edits = yield* HtmlLibraryEdits.HtmlLibraryEdits;

      const { entry } = yield* edits.save({
        threadId: ThreadId.make("copy"),
        itemId: TurnItemId.make("item-copy"),
        html: "<p>x</p>",
      });

      assert.strictEqual(entry.projectId, "project");
      assert.strictEqual(entry.threadId, "source");
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("refuses pages that are gone or would grow forever", () =>
    Effect.gen(function* () {
      yield* setup();
      yield* addThread("gone", "project", at);
      yield* addPublished("item-gone", "gone", published("gone"));
      const edits = yield* HtmlLibraryEdits.HtmlLibraryEdits;

      const missing = yield* edits
        .save({ ...base, itemId: TurnItemId.make("absent"), html: "<p>x</p>" })
        .pipe(Effect.flip);
      assert.include(missing.message, "no longer in the Library");
      const deleted = yield* edits
        .save({
          threadId: ThreadId.make("gone"),
          itemId: TurnItemId.make("item-gone"),
          html: "<p>x</p>",
        })
        .pipe(Effect.flip);
      assert.include(deleted.message, "no longer in the Library");
      const tall = yield* edits
        .save({ ...base, html: "<style>body{height:100vh}</style>" })
        .pipe(Effect.flip);
      assert.include(tall.message, "100vh");
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("frees a saved version's file with its thread", () =>
    Effect.gen(function* () {
      yield* setup();
      const edits = yield* HtmlLibraryEdits.HtmlLibraryEdits;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const { entry } = yield* edits.save({ ...base, html: "<p>x</p>" });

      const ids = yield* projections.getThreadAttachmentIds(entry.threadId);

      assert.include(ids, entry.attachmentId);
      const library = yield* HtmlLibrary.HtmlLibrary;
      for (const version of [base, entry]) {
        yield* library.updateReview(
          { version, change: { action: "addComment", body: "Feedback" } },
          { kind: "user" },
        );
      }
      const sql = yield* SqlClient.SqlClient;
      yield* sql`
        UPDATE orchestration_v2_projection_threads SET deleted_at = ${at}
        WHERE thread_id = ${entry.threadId}
      `;
      const maintenance = yield* ProjectionMaintenance.ProjectionMaintenanceV2;
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const config = yield* ServerConfig.ServerConfig;
      const file = path.join(config.attachmentsDir, `${entry.attachmentId}.html`);
      yield* maintenance.purgeDeletedThread(entry.threadId, (attachments) => {
        assert.include(attachments, entry.attachmentId);
        return fileSystem
          .remove(file)
          .pipe(
            Effect.mapError(
              (cause) => new ResourceCleanupError({ operation: "attachment", cause }),
            ),
          );
      });
      assert.isFalse(yield* fileSystem.exists(file));
      assert.deepEqual(yield* sql`SELECT * FROM html_library_user_versions`, []);
      assert.deepEqual(yield* sql`SELECT * FROM html_library_comments`, []);
    }).pipe(Effect.provide(layerTest)),
  );
});

describe("reviewing saved versions", () => {
  it.effect(
    "streams version-specific threads to two subscribers and reloads them on reconnect",
    () =>
      Effect.gen(function* () {
        yield* setup();
        const edits = yield* HtmlLibraryEdits.HtmlLibraryEdits;
        const library = yield* HtmlLibrary.HtmlLibrary;
        const { entry } = yield* edits.save({ ...base, html: "<p>Revised</p>" });
        const version = { threadId: entry.threadId, itemId: entry.itemId };
        const history = yield* library.history(base);
        assert.deepEqual(
          history.entries.map(({ itemId, editedByUser }) => [itemId, editedByUser]),
          [
            [entry.itemId, true],
            [base.itemId, undefined],
          ],
        );
        const user = { kind: "user" as const };
        const agent = {
          kind: "agent" as const,
          threadId: ThreadId.make("reviewer"),
          threadTitle: "Review thread",
          providerInstanceId: ProviderInstanceId.make("codex"),
        };
        const { comments } = yield* Effect.scoped(
          Effect.gen(function* () {
            const first = yield* Stream.toPull(library.subscribeReview(version));
            const second = yield* Stream.toPull(library.subscribeReview(version));
            assert.deepEqual(yield* first, [{ version, comments: [] }]);
            assert.deepEqual(yield* second, [{ version, comments: [] }]);
            const added = yield* library.updateReview(
              { version, change: { action: "addComment", body: "Please clarify the title." } },
              user,
            );
            assert.deepEqual(yield* first, [added]);
            assert.deepEqual(yield* second, [added]);
            return added;
          }),
        );
        const root = comments[0]!;
        const reply = { action: "reply" as const, commentId: root.id, body: "I will update it." };
        const wrongVersion = yield* library
          .updateReview({ version: base, change: reply }, agent)
          .pipe(Effect.flip);
        assert.strictEqual(wrongVersion.reason, "comment-not-found");
        yield* library.updateReview({ version, change: reply }, agent);
        const resolved = yield* library.updateReview(
          { version, change: { action: "resolve", commentId: root.id } },
          user,
        );
        assert.isString(resolved.comments[0]?.resolvedAt);
        assert.deepEqual(resolved.comments[0]?.replies[0]?.author, agent);
        const reopened = yield* library.updateReview(
          { version, change: { action: "reopen", commentId: root.id } },
          user,
        );
        assert.isNull(reopened.comments[0]?.resolvedAt);
        assert.deepEqual(
          yield* Stream.runCollect(library.subscribeReview(version).pipe(Stream.take(1))),
          [reopened],
        );
        assert.deepEqual((yield* library.readReview(base)).comments, []);
      }).pipe(Effect.provide(layerTest)),
  );
});

describe("saving a library page over the socket", () => {
  const method = ORCHESTRATION_V2_WS_METHODS.saveHtmlLibraryVersion;
  const group = WsRpcGroup.omit(
    ...[...WsRpcGroup.requests.keys()].filter(
      (tag): tag is Exclude<keyof typeof RpcAuthorization.RPC_REQUIRED_SCOPES, typeof method> =>
        tag !== method,
    ),
  );

  it.effect.each([
    { scopes: [AuthOrchestrationReadScope], authorized: false },
    { scopes: [AuthOrchestrationReadScope, AuthOrchestrationOperateScope], authorized: true },
  ])("requires permission to operate ($authorized)", ({ scopes, authorized }) =>
    Effect.gen(function* () {
      let handled = 0;
      const client = yield* RpcTest.makeClient(group).pipe(
        Effect.provide(
          Layer.mergeAll(
            group.toLayerHandler(method, () =>
              Effect.sync(() => handled++).pipe(Effect.andThen(Effect.die("reached"))),
            ),
            RpcAuthorization.layer(scopes),
          ),
        ),
      );
      yield* client[method]({
        threadId: ThreadId.make("source"),
        itemId: TurnItemId.make("item-1"),
        html: "<p>x</p>",
      }).pipe(Effect.exit);
      yield* client[method]({ ...base, restore: true }).pipe(Effect.exit);
      assert.strictEqual(handled, authorized ? 2 : 0);
    }).pipe(Effect.scoped),
  );
});
