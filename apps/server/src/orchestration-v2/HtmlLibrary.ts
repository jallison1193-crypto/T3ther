import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import {
  type HtmlLibraryCommentAuthor,
  type HtmlLibraryEntryOverride,
  type HtmlLibraryReview,
  HtmlLibraryReviewError,
  type HtmlLibraryReviewUpdate,
  type HtmlLibraryVersionRef,
  type OrchestrationV2ListHtmlLibraryInput,
  type OrchestrationV2ListHtmlLibraryResult,
  ProjectId,
  ProviderInstanceId,
  RunId,
  type ServerSettingsError,
  type SidebarModeFilter,
  StoredThreadTags,
  ThreadId,
  TurnItemId,
  WORK_MODE_TAG,
} from "@t3tools/contracts";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import {
  htmlLibraryEntryOverrideChange,
  isValidLibraryEntryTitle,
} from "@t3tools/shared/serverSettings";
import type { HtmlRenderReference } from "@t3tools/shared/htmlRender";
import { htmlRenderFromToolItem } from "@t3tools/shared/toolOutput";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";
import * as Stream from "effect/Stream";

import {
  parseThreadSegmentFromAttachmentId,
  toSafeThreadAttachmentSegment,
} from "../attachmentStore.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as OrchestrationEventStore from "../persistence/OrchestrationEventStore.ts";
import {
  createHtmlLibraryCommentsTable,
  listHtmlLibraryComments,
  writeHtmlLibraryComment,
} from "./htmlLibraryComments.ts";
import { createHtmlLibraryUserVersionsTable } from "./htmlLibraryUserVersions.ts";

const CANDIDATE_LIMIT = 100;
const DEFAULT_PAGE_SIZE = 25;
const DEFAULT_READ_LIMIT = 20;
const MAX_READ_BATCHES = 10;
const PINNED_LOOKUP_BATCH_SIZE = 500;

export class HtmlLibraryEntryNotFoundError extends Schema.TaggedError<HtmlLibraryEntryNotFoundError>()(
  "HtmlLibraryEntryNotFoundError",
  {
    threadId: ThreadId,
    itemId: TurnItemId,
  },
) {
  override get message(): string {
    return "The HTML Library page was not found.";
  }
}

export class HtmlLibraryInvalidTitleError extends Schema.TaggedError<HtmlLibraryInvalidTitleError>()(
  "HtmlLibraryInvalidTitleError",
  {},
) {
  override get message(): string {
    return "Page title must be a single line.";
  }
}

const ToolItem = Schema.fromJsonString(
  Schema.Struct({
    toolName: Schema.String,
    output: Schema.optionalKey(Schema.Unknown),
    restoredFromVersion: Schema.optionalKey(Schema.Int.check(Schema.isGreaterThan(0))),
  }),
);
const decodeToolItem = Schema.decodeUnknownOption(ToolItem);
const encodeToolItem = Schema.encodeSync(ToolItem);
const decodeTags = Schema.decodeUnknownOption(Schema.fromJsonString(StoredThreadTags));

interface Candidate {
  readonly itemId: string;
  readonly updatedAt: string;
  readonly threadId: string;
  readonly threadTitle: string | null;
  readonly projectId: string | null;
  readonly projectTitle: string | null;
  readonly tags: string | null;
  readonly payload: string | null;
  readonly userVersion: number;
  readonly runId: string | null;
  readonly providerInstanceId: string | null;
}

type LibraryEntry = OrchestrationV2ListHtmlLibraryResult["entries"][number];

function compareStrings(a: string, b: string) {
  return a < b ? -1 : a > b ? 1 : 0;
}

function newestFirst(a: Candidate, b: Candidate) {
  return compareStrings(b.updatedAt, a.updatedAt) || compareStrings(b.itemId, a.itemId);
}

function toLibraryEntry(
  row: Candidate,
  mode: SidebarModeFilter,
  seen: Set<string>,
  overrides: Readonly<Record<string, HtmlLibraryEntryOverride>>,
): LibraryEntry | null {
  if (
    row.payload === null ||
    row.threadTitle === null ||
    row.projectId === null ||
    row.projectTitle === null
  ) {
    return null;
  }
  const tags = Option.getOrUndefined(decodeTags(row.tags));
  const threadMode = tags?.includes(WORK_MODE_TAG) ? "work" : "code";
  const effectiveMode = mode === "bots" ? "all" : mode;
  if (effectiveMode !== "all" && effectiveMode !== threadMode) return null;

  const item = Option.getOrUndefined(decodeToolItem(row.payload));
  const reference = item === undefined ? undefined : htmlRenderFromToolItem(item);
  if (reference === undefined || seen.has(reference.attachmentId)) return null;
  const owner = parseThreadSegmentFromAttachmentId(reference.attachmentId);
  if (owner === null || owner !== toSafeThreadAttachmentSegment(row.threadId)) return null;

  seen.add(reference.attachmentId);
  const override = Object.hasOwn(overrides, reference.attachmentId)
    ? overrides[reference.attachmentId]
    : undefined;
  const pinnedAt = override?.pinnedAt;
  return {
    ...reference,
    ...(override?.title === undefined ? {} : { title: override.title }),
    pinned: pinnedAt !== undefined,
    ...(pinnedAt === undefined ? {} : { pinnedAt }),
    updatedAt: row.updatedAt,
    itemId: TurnItemId.make(row.itemId),
    threadId: ThreadId.make(row.threadId),
    threadTitle: row.threadTitle,
    projectId: ProjectId.make(row.projectId),
    projectTitle: row.projectTitle,
    mode: threadMode,
    ...(row.userVersion === 1 ? { editedByUser: true } : {}),
    ...(row.userVersion === 1 && item?.restoredFromVersion !== undefined
      ? { restoredFromVersion: item.restoredFromVersion }
      : {}),
    ...(row.runId === null ? {} : { runId: RunId.make(row.runId) }),
    ...(row.providerInstanceId === null
      ? {}
      : { providerInstanceId: ProviderInstanceId.make(row.providerInstanceId) }),
  };
}

export class HtmlLibrary extends Context.Service<
  HtmlLibrary,
  {
    readonly list: (
      input: OrchestrationV2ListHtmlLibraryInput,
    ) => Effect.Effect<OrchestrationV2ListHtmlLibraryResult, SqlError | ServerSettingsError>;
    /** One version by its item, whichever view it belongs to. */
    readonly findVersion: (input: {
      readonly threadId: ThreadId;
      readonly itemId: TurnItemId;
    }) => Effect.Effect<LibraryEntry | undefined, SqlError | ServerSettingsError>;
    readonly history: (
      version: HtmlLibraryVersionRef,
    ) => Effect.Effect<OrchestrationV2ListHtmlLibraryResult, HtmlLibraryReviewError>;
    readonly subscribeHistory: (
      version: HtmlLibraryVersionRef,
    ) => Stream.Stream<null, HtmlLibraryReviewError>;
    readonly readReview: (
      version: HtmlLibraryVersionRef,
    ) => Effect.Effect<HtmlLibraryReview, HtmlLibraryReviewError>;
    readonly subscribeReview: (
      version: HtmlLibraryVersionRef,
    ) => Stream.Stream<HtmlLibraryReview, HtmlLibraryReviewError>;
    readonly updateReview: (
      input: HtmlLibraryReviewUpdate,
      author: HtmlLibraryCommentAuthor,
    ) => Effect.Effect<HtmlLibraryReview, HtmlLibraryReviewError>;
    /** Records an already stored page as a version the user saved. */
    readonly addUserVersion: (input: {
      readonly threadId: ThreadId;
      readonly itemId: TurnItemId;
      readonly updatedAt: string;
      readonly reference: HtmlRenderReference;
      readonly restoredFromVersion?: number;
    }) => Effect.Effect<void, SqlError | HtmlLibraryEntryNotFoundError>;
    /** The project an artifact belongs to, or undefined when no version of it survives. */
    readonly originProject: (
      artifactId: string,
    ) => Effect.Effect<ProjectId | undefined, SqlError | ServerSettingsError>;
    readonly read: (input: {
      readonly projectId?: ProjectId | undefined;
      readonly pinned?: boolean | undefined;
      readonly limit?: number | undefined;
    }) => Effect.Effect<
      {
        readonly entries: ReadonlyArray<LibraryEntry>;
        readonly hasMore: boolean;
      },
      SqlError | ServerSettingsError
    >;
    readonly updateEntry: (input: {
      readonly action: "pin" | "unpin" | "rename";
      readonly threadId: ThreadId;
      readonly itemId: TurnItemId;
      readonly title?: string | undefined;
    }) => Effect.Effect<
      LibraryEntry,
      SqlError | ServerSettingsError | HtmlLibraryEntryNotFoundError | HtmlLibraryInvalidTitleError
    >;
  }
>()("t3/orchestration-v2/HtmlLibrary") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const random = yield* SecureRandom.SecureRandom;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const applicationEvents = yield* OrchestrationEventStore.OrchestrationEventStore;
  const updateSemaphore = yield* Semaphore.make(1);
  const reviewChanges = yield* PubSub.unbounded<HtmlLibraryVersionRef>();
  const historyChanges = yield* PubSub.unbounded<{
    readonly artifactId: string;
    readonly version: HtmlLibraryVersionRef;
  }>();
  // Fork-only index: a numbered migration would collide with upstream's next migration id.
  yield* sql`
    CREATE INDEX IF NOT EXISTS orchestration_v2_projection_turn_items_html_library_idx
    ON orchestration_v2_projection_turn_items(updated_at DESC, turn_item_id DESC)
    WHERE type = 'dynamic_tool' AND status = 'completed' AND inline_work_output = 1
  `;
  yield* createHtmlLibraryUserVersionsTable(sql);
  yield* createHtmlLibraryCommentsTable(sql);

  const notifyHistory = (version: HtmlLibraryVersionRef, reference: HtmlRenderReference) =>
    PubSub.publish(historyChanges, {
      version: { threadId: version.threadId, itemId: version.itemId },
      artifactId: reference.artifactId ?? reference.attachmentId,
    });

  // The render attachment can exist before the completed tool item is committed to history.
  const committed = yield* applicationEvents.subscribeCommitted;
  yield* committed.pipe(
    Stream.filterMap((stored) => {
      if (!("event" in stored) || stored.event.type !== "turn-item.updated") {
        return Result.failVoid;
      }
      const item = stored.event.payload;
      if (item.type !== "dynamic_tool" || item.status !== "completed") return Result.failVoid;
      const reference = htmlRenderFromToolItem(item);
      return reference === undefined
        ? Result.failVoid
        : Result.succeed({ version: { threadId: item.threadId, itemId: item.id }, reference });
    }),
    Stream.runForEach(({ version, reference }) => notifyHistory(version, reference)),
    Effect.forkScoped,
  );

  const selectCandidates = (projectIds: ReadonlyArray<ProjectId> | undefined) => sql`
    SELECT
      item.turn_item_id AS itemId, item.updated_at AS updatedAt, item.thread_id AS threadId,
      thread.title AS threadTitle, project.project_id AS projectId, project.title AS projectTitle,
      CASE WHEN json_valid(thread.payload_json) THEN thread.payload_json -> '$.tags' END AS tags,
      CASE WHEN thread.deleted_at IS NULL AND project.deleted_at IS NULL
        AND project.project_id IS NOT NULL AND run.status IS NOT 'rolled_back'
        ${projectIds === undefined ? sql`` : sql`AND project.project_id IN ${sql.in(projectIds)}`}
        THEN item.payload_json END AS payload,
      0 AS userVersion, item.run_id AS runId, run.provider_instance_id AS providerInstanceId
    FROM orchestration_v2_projection_turn_items AS item
    LEFT JOIN orchestration_v2_projection_threads AS thread ON thread.thread_id = item.thread_id
    LEFT JOIN projection_projects AS project ON project.project_id = thread.project_id
    LEFT JOIN orchestration_v2_projection_runs AS run ON run.run_id = item.run_id
  `;

  // A user's saved version has no run, so rolling a run back never removes it.
  const selectUserCandidates = (projectIds: ReadonlyArray<ProjectId> | undefined) => sql`
    SELECT
      item.turn_item_id AS itemId, item.updated_at AS updatedAt, item.thread_id AS threadId,
      thread.title AS threadTitle, project.project_id AS projectId, project.title AS projectTitle,
      CASE WHEN json_valid(thread.payload_json) THEN thread.payload_json -> '$.tags' END AS tags,
      CASE WHEN thread.deleted_at IS NULL AND project.deleted_at IS NULL
        AND project.project_id IS NOT NULL
        ${projectIds === undefined ? sql`` : sql`AND project.project_id IN ${sql.in(projectIds)}`}
        THEN item.payload_json END AS payload,
      1 AS userVersion, NULL AS runId, NULL AS providerInstanceId
    FROM html_library_user_versions AS item
    LEFT JOIN orchestration_v2_projection_threads AS thread ON thread.thread_id = item.thread_id
    LEFT JOIN projection_projects AS project ON project.project_id = thread.project_id
  `;

  const selectExactCandidate = Effect.fn("HtmlLibrary.selectExactCandidate")(function* (
    threadId: ThreadId,
    itemId: TurnItemId,
    projectIds?: ReadonlyArray<ProjectId>,
  ) {
    const rows = yield* sql<Candidate>`
      ${selectCandidates(projectIds)}
      WHERE item.turn_item_id = ${itemId}
        AND item.thread_id = ${threadId}
        AND item.type = 'dynamic_tool' AND item.status = 'completed' AND item.inline_work_output = 1
      LIMIT 1
    `.pipe(NodeSqliteClient.readOnly);
    if (rows[0] !== undefined) return rows[0];
    const saved = yield* sql<Candidate>`
      ${selectUserCandidates(projectIds)}
      WHERE item.turn_item_id = ${itemId} AND item.thread_id = ${threadId}
    `.pipe(NodeSqliteClient.readOnly);
    return saved[0];
  });

  // A page belongs to the project of its oldest surviving version, so no view filters here:
  // every view must agree on it, and an id copied into another project cannot take the page over.
  const selectArtifactVersions = Effect.fn("HtmlLibrary.selectArtifactVersions")(function* (
    artifactId: string,
    overrides: Readonly<Record<string, HtmlLibraryEntryOverride>>,
  ) {
    // A substring scan narrows the rows without paging; the match itself is checked on the
    // decoded reference. `instr` takes the id as a bound value, so no wildcard needs escaping.
    const rows = yield* sql<Candidate>`
      ${selectCandidates(undefined)}
      WHERE item.type = 'dynamic_tool' AND item.status = 'completed' AND item.inline_work_output = 1
        AND instr(item.payload_json, ${artifactId}) > 0
      ORDER BY item.updated_at DESC, item.turn_item_id DESC
    `.pipe(NodeSqliteClient.readOnly);
    const saved = yield* sql<Candidate>`
      ${selectUserCandidates(undefined)}
      WHERE instr(item.payload_json, ${artifactId}) > 0
      ORDER BY item.updated_at DESC, item.turn_item_id DESC
    `.pipe(NodeSqliteClient.readOnly);
    const seen = new Set<string>();
    const versions = [...rows, ...saved].toSorted(newestFirst).flatMap((row) => {
      const entry = toLibraryEntry(row, "all", seen, overrides);
      return entry !== null && (entry.artifactId ?? entry.attachmentId) === artifactId
        ? [entry]
        : [];
    });
    const origin = versions.at(-1)?.projectId;
    return versions.filter((entry) => entry.projectId === origin);
  });

  const originProject = Effect.fn("HtmlLibrary.originProject")(function* (artifactId: string) {
    const { htmlLibraryEntries } = yield* serverSettings.getSettings;
    const versions = yield* selectArtifactVersions(artifactId, htmlLibraryEntries);
    return versions[0]?.projectId;
  });

  const list = Effect.fn("HtmlLibrary.list")(function* ({
    projectIds,
    mode = "all",
    limit = DEFAULT_PAGE_SIZE,
    cursor,
    pinned,
    exact,
    latest,
  }: OrchestrationV2ListHtmlLibraryInput) {
    if (projectIds?.length === 0) return { entries: [], nextCursor: null };
    const { htmlLibraryEntries } = yield* serverSettings.getSettings;

    if (exact !== undefined) {
      const row = yield* selectExactCandidate(exact.threadId, exact.itemId, projectIds);
      const entry =
        row === undefined ? null : toLibraryEntry(row, mode, new Set(), htmlLibraryEntries);
      if (
        entry === null ||
        entry.attachmentId !== exact.attachmentId ||
        (pinned && !entry.pinned)
      ) {
        return { entries: [], nextCursor: null };
      }
      return { entries: [entry], nextCursor: null };
    }

    if (latest !== undefined) {
      const versions = yield* selectArtifactVersions(latest.artifactId, htmlLibraryEntries);
      const newest = versions.find(
        (entry) => mode === "all" || mode === "bots" || entry.mode === mode,
      );
      const hidden =
        newest === undefined ||
        (pinned && !newest.pinned) ||
        (projectIds !== undefined && !projectIds.includes(newest.projectId));
      return { entries: hidden ? [] : [newest], nextCursor: null };
    }

    if (pinned) {
      const itemIds = [
        ...new Set(
          Object.values(htmlLibraryEntries).flatMap((entry) =>
            entry.pinnedAt === undefined ? [] : [entry.itemId],
          ),
        ),
      ];
      if (itemIds.length === 0) return { entries: [], nextCursor: null };

      const entries: Array<LibraryEntry> = [];
      const seen = new Set<string>();
      for (let start = 0; start < itemIds.length; start += PINNED_LOOKUP_BATCH_SIZE) {
        const batch = itemIds.slice(start, start + PINNED_LOOKUP_BATCH_SIZE);
        const rows = yield* sql<Candidate>`
          ${selectCandidates(projectIds)}
          WHERE item.turn_item_id IN ${sql.in(batch)}
            AND item.type = 'dynamic_tool' AND item.status = 'completed' AND item.inline_work_output = 1
        `.pipe(NodeSqliteClient.readOnly);
        const saved = yield* sql<Candidate>`
          ${selectUserCandidates(projectIds)}
          WHERE item.turn_item_id IN ${sql.in(batch)}
        `.pipe(NodeSqliteClient.readOnly);
        for (const row of [...rows, ...saved]) {
          const entry = toLibraryEntry(row, mode, seen, htmlLibraryEntries);
          if (entry?.pinned) entries.push(entry);
        }
      }
      entries.sort(
        (a, b) =>
          compareStrings(b.pinnedAt ?? "", a.pinnedAt ?? "") ||
          compareStrings(b.updatedAt, a.updatedAt) ||
          compareStrings(b.itemId, a.itemId),
      );
      return { entries, nextCursor: null };
    }

    // Filter in the SELECT so even a sparse project or mode examines a bounded batch.
    const published = yield* sql<Candidate>`
      ${selectCandidates(projectIds)}
      WHERE item.type = 'dynamic_tool' AND item.status = 'completed' AND item.inline_work_output = 1
        ${
          cursor === undefined
            ? sql``
            : sql`AND (item.updated_at, item.turn_item_id) < (${cursor.updatedAt}, ${cursor.itemId})`
        }
      ORDER BY item.updated_at DESC, item.turn_item_id DESC
      LIMIT ${CANDIDATE_LIMIT + 1}
    `.pipe(NodeSqliteClient.readOnly);
    const saved = yield* sql<Candidate>`
      ${selectUserCandidates(projectIds)}
      ${
        cursor === undefined
          ? sql``
          : sql`WHERE (item.updated_at, item.turn_item_id) < (${cursor.updatedAt}, ${cursor.itemId})`
      }
      ORDER BY item.updated_at DESC, item.turn_item_id DESC
      LIMIT ${CANDIDATE_LIMIT + 1}
    `.pipe(NodeSqliteClient.readOnly);
    // Both queries are sorted prefixes, so their merge is the newest batch of the two together.
    const rows = [...published, ...saved].toSorted(newestFirst).slice(0, CANDIDATE_LIMIT + 1);

    const entries: Array<LibraryEntry> = [];
    const seen = new Set<string>();
    let examined = 0;
    for (const row of rows.slice(0, CANDIDATE_LIMIT)) {
      examined++;
      const entry = toLibraryEntry(row, mode, seen, htmlLibraryEntries);
      if (entry === null) continue;
      entries.push(entry);
      if (entries.length === limit) break;
    }

    const last = rows[examined - 1];
    return {
      entries,
      nextCursor:
        last !== undefined && examined < rows.length
          ? { updatedAt: last.updatedAt, itemId: TurnItemId.make(last.itemId) }
          : null,
    };
  });

  const read = Effect.fn("HtmlLibrary.read")(function* (input: {
    readonly projectId?: ProjectId | undefined;
    readonly pinned?: boolean | undefined;
    readonly limit?: number | undefined;
  }) {
    const limit = input.limit ?? DEFAULT_READ_LIMIT;
    const projectFilter = input.projectId === undefined ? {} : { projectIds: [input.projectId] };
    if (input.pinned === true) {
      const result = yield* list({ ...projectFilter, pinned: true });
      return {
        entries: result.entries.slice(0, limit),
        hasMore: result.entries.length > limit,
      };
    }
    const entries: Array<LibraryEntry> = [];
    const seen = new Set<string>();
    let cursor: OrchestrationV2ListHtmlLibraryInput["cursor"];
    let hasMore = false;
    for (let batch = 0; batch < MAX_READ_BATCHES && entries.length < limit; batch++) {
      const page = yield* list({
        ...projectFilter,
        limit: limit - entries.length,
        ...(cursor === undefined ? {} : { cursor }),
      });
      for (const entry of page.entries) {
        if (seen.has(entry.attachmentId)) continue;
        seen.add(entry.attachmentId);
        entries.push(entry);
        if (entries.length === limit) break;
      }
      hasMore = page.nextCursor !== null;
      if (page.nextCursor === null) break;
      cursor = page.nextCursor;
    }
    return { entries, hasMore };
  });

  const updateEntry = Effect.fn("HtmlLibrary.updateEntry")(function* (input: {
    readonly action: "pin" | "unpin" | "rename";
    readonly threadId: ThreadId;
    readonly itemId: TurnItemId;
    readonly title?: string | undefined;
  }) {
    if (
      input.action === "rename" &&
      input.title !== undefined &&
      !isValidLibraryEntryTitle(input.title)
    ) {
      return yield* new HtmlLibraryInvalidTitleError();
    }
    return yield* updateSemaphore.withPermits(1)(
      Effect.gen(function* () {
        const row = yield* selectExactCandidate(input.threadId, input.itemId);
        const { htmlLibraryEntries } = yield* serverSettings.getSettings;
        const current =
          row === undefined ? null : toLibraryEntry(row, "all", new Set(), htmlLibraryEntries);
        if (row === undefined || current === null) {
          return yield* new HtmlLibraryEntryNotFoundError({
            threadId: input.threadId,
            itemId: input.itemId,
          });
        }
        const stored = Object.hasOwn(htmlLibraryEntries, current.attachmentId)
          ? htmlLibraryEntries[current.attachmentId]
          : undefined;
        const change =
          input.action === "pin"
            ? { kind: "pin" as const, pinnedAt: DateTime.formatIso(yield* DateTime.now) }
            : input.action === "unpin"
              ? { kind: "unpin" as const }
              : { kind: "rename" as const, title: input.title ?? null };
        const nextOverride = htmlLibraryEntryOverrideChange(current, stored, change);
        const nextSettings = yield* serverSettings.updateSettings({
          htmlLibraryEntries: { [current.attachmentId]: nextOverride },
        });
        const updated = toLibraryEntry(row, "all", new Set(), nextSettings.htmlLibraryEntries);
        if (updated === null) {
          return yield* new HtmlLibraryEntryNotFoundError({
            threadId: input.threadId,
            itemId: input.itemId,
          });
        }
        yield* notifyHistory(input, updated);
        return updated;
      }),
    );
  });

  const findVersion = Effect.fn("HtmlLibrary.findVersion")(function* (input: {
    readonly threadId: ThreadId;
    readonly itemId: TurnItemId;
  }) {
    const row = yield* selectExactCandidate(input.threadId, input.itemId);
    const { htmlLibraryEntries } = yield* serverSettings.getSettings;
    return row === undefined
      ? undefined
      : (toLibraryEntry(row, "all", new Set(), htmlLibraryEntries) ?? undefined);
  });

  const reviewUnavailable = (cause: unknown) =>
    new HtmlLibraryReviewError({ reason: "unavailable", cause });
  const requireVersion = Effect.fn("HtmlLibrary.requireVersion")(function* (
    version: HtmlLibraryVersionRef,
  ) {
    const entry = yield* findVersion(version).pipe(Effect.mapError(reviewUnavailable));
    if (entry === undefined)
      return yield* new HtmlLibraryReviewError({ reason: "version-not-found" });
    return entry;
  });

  const history = Effect.fn("HtmlLibrary.history")(function* (version: HtmlLibraryVersionRef) {
    const entry = yield* requireVersion(version);
    const { htmlLibraryEntries } = yield* serverSettings.getSettings.pipe(
      Effect.mapError(reviewUnavailable),
    );
    const versions = yield* selectArtifactVersions(
      entry.artifactId ?? entry.attachmentId,
      htmlLibraryEntries,
    ).pipe(Effect.mapError(reviewUnavailable));
    return {
      entries: versions.some(
        (candidate) => candidate.threadId === entry.threadId && candidate.itemId === entry.itemId,
      )
        ? versions
        : [entry],
      nextCursor: null,
    };
  });

  const subscribeHistory = (version: HtmlLibraryVersionRef) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const subscription = yield* PubSub.subscribe(historyChanges);
        const entry = yield* requireVersion(version);
        const artifactId = entry.artifactId ?? entry.attachmentId;
        // The initial notice lets the client read after the watch is in place, including on reconnect.
        return Stream.concat(
          Stream.make(null),
          Stream.fromSubscription(subscription).pipe(
            Stream.filter((changed) => changed.artifactId === artifactId),
            Stream.filterEffect(({ version: changed }) =>
              Effect.map(history(version), ({ entries }) =>
                entries.some(
                  (entry) => entry.threadId === changed.threadId && entry.itemId === changed.itemId,
                ),
              ),
            ),
            Stream.as(null),
          ),
        );
      }),
    );

  const loadComments = (version: HtmlLibraryVersionRef) =>
    listHtmlLibraryComments(sql, version).pipe(
      Effect.map((comments) => ({ version, comments })),
      Effect.mapError(reviewUnavailable),
    );

  const readReview = Effect.fn("HtmlLibrary.readReview")(
    function* (version: HtmlLibraryVersionRef) {
      yield* requireVersion(version);
      return yield* loadComments(version);
    },
    (effect) =>
      NodeSqliteClient.readOnly(sql.withTransaction(effect)).pipe(
        Effect.catchTags({ SqlError: (cause) => Effect.fail(reviewUnavailable(cause)) }),
      ),
  );

  const subscribeReview = (version: HtmlLibraryVersionRef) =>
    Stream.unwrap(
      Effect.gen(function* () {
        const subscription = yield* PubSub.subscribe(reviewChanges);
        const initial = yield* readReview(version);
        return Stream.concat(
          Stream.make(initial),
          Stream.fromSubscription(subscription).pipe(
            Stream.filter(
              (changed) =>
                changed.threadId === version.threadId && changed.itemId === version.itemId,
            ),
            Stream.mapEffect(() => readReview(version)),
          ),
        );
      }),
    );

  const updateReview = Effect.fn("HtmlLibrary.updateReview")(function* (
    input: HtmlLibraryReviewUpdate,
    author: HtmlLibraryCommentAuthor,
  ) {
    const review = yield* sql
      .withTransaction(
        Effect.gen(function* () {
          yield* requireVersion(input.version);
          yield* writeHtmlLibraryComment(sql, input, author).pipe(
            Effect.provideService(SecureRandom.SecureRandom, random),
          );
          return yield* loadComments(input.version);
        }),
      )
      .pipe(
        Effect.mapError((cause) =>
          cause._tag === "HtmlLibraryReviewError" ? cause : reviewUnavailable(cause),
        ),
      );
    yield* PubSub.publish(reviewChanges, input.version);
    return review;
  }, Effect.uninterruptible);

  const addUserVersion = Effect.fn("HtmlLibrary.addUserVersion")(function* (input: {
    readonly threadId: ThreadId;
    readonly itemId: TurnItemId;
    readonly updatedAt: string;
    readonly reference: HtmlRenderReference;
    readonly restoredFromVersion?: number;
  }) {
    const payload = encodeToolItem({
      toolName: "html_render",
      output: { htmlRender: input.reference },
      ...(input.restoredFromVersion === undefined
        ? {}
        : { restoredFromVersion: input.restoredFromVersion }),
    });
    const inserted = yield* sql`
      INSERT INTO html_library_user_versions (turn_item_id, thread_id, updated_at, payload_json)
      SELECT ${input.itemId}, ${input.threadId}, ${input.updatedAt}, ${payload}
      FROM orchestration_v2_projection_threads AS thread
      JOIN projection_projects AS project ON project.project_id = thread.project_id
      WHERE thread.thread_id = ${input.threadId} AND thread.deleted_at IS NULL
        AND project.deleted_at IS NULL
      RETURNING turn_item_id
    `;
    if (inserted.length === 0) return yield* new HtmlLibraryEntryNotFoundError(input);
    yield* notifyHistory(input, input.reference);
  }, Effect.uninterruptible);

  return HtmlLibrary.of({
    list,
    findVersion,
    history,
    subscribeHistory,
    readReview,
    subscribeReview,
    updateReview,
    addUserVersion,
    originProject,
    read,
    updateEntry,
  });
});

export const layer = Layer.effect(HtmlLibrary, make).pipe(Layer.provide(NodeCrypto.layer));
