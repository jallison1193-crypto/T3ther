import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  ORCHESTRATION_V2_WS_METHODS,
  ThreadId,
  TurnItemId,
  WsRpcGroup,
} from "@t3tools/contracts";
import type { HtmlRenderReference } from "@t3tools/shared/htmlRender";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as RpcTest from "effect/rpc/RpcTest";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";

import { createAttachmentId } from "../attachmentStore.ts";
import * as RpcAuthorization from "../auth/RpcAuthorization.ts";
import * as ServerConfig from "../config.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as HtmlLibrary from "./HtmlLibrary.ts";
import * as HtmlLibraryEdits from "./HtmlLibraryEdits.ts";
import * as ProjectionStore from "./ProjectionStore.ts";

const at = "2026-11-21T13:00:00.000Z";

const layerTest = HtmlLibraryEdits.layer.pipe(
  Layer.provideMerge(HtmlLibrary.layer),
  Layer.provideMerge(ProjectionStore.layer),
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
      assert.strictEqual(handled, authorized ? 1 : 0);
    }).pipe(Effect.scoped),
  );
});
