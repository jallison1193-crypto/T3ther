import {
  OrchestrationV2SaveHtmlLibraryVersionError,
  type OrchestrationV2SaveHtmlLibraryVersionInput,
  type OrchestrationV2SaveHtmlLibraryVersionResult,
  TurnItemId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Semaphore from "effect/Semaphore";

import * as ServerConfig from "../config.ts";
import { resolveAttachmentPathById } from "../attachmentStore.ts";
import { storeEditedHtmlPage } from "../htmlRender/HtmlRender.ts";
import * as HtmlLibrary from "./HtmlLibrary.ts";

export class HtmlLibraryEdits extends Context.Service<
  HtmlLibraryEdits,
  {
    /** Publishes edited HTML as a new version of the page the base version belongs to. */
    readonly save: (
      input: OrchestrationV2SaveHtmlLibraryVersionInput,
    ) => Effect.Effect<
      OrchestrationV2SaveHtmlLibraryVersionResult,
      OrchestrationV2SaveHtmlLibraryVersionError
    >;
  }
>()("t3/orchestration-v2/HtmlLibraryEdits") {}

const failed = (cause: unknown) =>
  new OrchestrationV2SaveHtmlLibraryVersionError({
    detail: "The new version could not be saved.",
    cause,
  });

const notFound = () =>
  new OrchestrationV2SaveHtmlLibraryVersionError({
    detail: "The page you edited is no longer in the Library.",
  });

const make = Effect.gen(function* () {
  const library = yield* HtmlLibrary.HtmlLibrary;
  const config = yield* ServerConfig.ServerConfig;
  const fileSystem = yield* FileSystem.FileSystem;
  const random = yield* SecureRandom.SecureRandom;
  const writes = yield* Semaphore.make(1);

  const save = Effect.fn("HtmlLibraryEdits.save")(function* (
    input: OrchestrationV2SaveHtmlLibraryVersionInput,
  ) {
    const base = yield* library.findVersion(input).pipe(Effect.mapError(failed));
    if (base === undefined) return yield* notFound();
    const artifactId = base.artifactId ?? base.attachmentId;
    const latest = (yield* library.list({ latest: { artifactId } }).pipe(Effect.mapError(failed)))
      .entries[0];
    if (latest === undefined) return yield* notFound();
    // A page stays in its origin project, so a base copied elsewhere saves beside the newest
    // version there.
    const home = base.projectId === latest.projectId ? base : latest;

    let restoredFromVersion: number | undefined;
    let source: Parameters<typeof storeEditedHtmlPage>[0]["source"];
    if ("restore" in input) {
      const { entries } = yield* library.history(input).pipe(Effect.mapError(failed));
      const index = entries.findIndex((version) => version.attachmentId === base.attachmentId);
      if (index <= 0) {
        return yield* new OrchestrationV2SaveHtmlLibraryVersionError({
          detail: "Only an older version can be restored.",
        });
      }
      const storedAttachmentPath = resolveAttachmentPathById({
        attachmentsDir: config.attachmentsDir,
        attachmentId: base.attachmentId,
      });
      if (storedAttachmentPath === null) return yield* notFound();
      restoredFromVersion = entries.length - index;
      source = { storedAttachmentPath };
    } else {
      source = { html: input.html };
    }

    const itemId = TurnItemId.make(
      `html-edit:${yield* random.uuidV4().pipe(Effect.mapError(failed))}`,
    );
    yield* Effect.gen(function* () {
      const reference = yield* storeEditedHtmlPage({
        attachmentsDir: config.attachmentsDir,
        threadId: home.threadId,
        artifactId,
        title: base.title,
        height: base.height,
        source,
      }).pipe(
        Effect.provideService(FileSystem.FileSystem, fileSystem),
        Effect.mapError((error) =>
          error._tag === "HtmlRenderStoreError"
            ? failed(error)
            : new OrchestrationV2SaveHtmlLibraryVersionError({ detail: error.message }),
        ),
      );
      const now = DateTime.toEpochMillis(yield* DateTime.now);
      const latestTime = DateTime.toEpochMillis(DateTime.makeUnsafe(latest.updatedAt));
      const updatedAt = DateTime.formatIso(DateTime.makeUnsafe(Math.max(now, latestTime + 1)));
      yield* library
        .addUserVersion({
          threadId: home.threadId,
          itemId,
          updatedAt,
          reference,
          ...(restoredFromVersion === undefined ? {} : { restoredFromVersion }),
        })
        .pipe(
          Effect.onError(() => {
            const path = resolveAttachmentPathById({
              attachmentsDir: config.attachmentsDir,
              attachmentId: reference.attachmentId,
            });
            return path === null
              ? Effect.void
              : fileSystem.remove(path, { force: true }).pipe(Effect.ignore);
          }),
          Effect.mapError((error) =>
            error._tag === "HtmlLibraryEntryNotFoundError" ? notFound() : failed(error),
          ),
        );
    }).pipe(Effect.uninterruptible);
    const entry = yield* library
      .findVersion({ threadId: home.threadId, itemId })
      .pipe(Effect.mapError(failed));
    if (entry === undefined) return yield* notFound();
    return { entry };
  }, writes.withPermit);

  return HtmlLibraryEdits.of({ save });
});

export const layer = Layer.effect(HtmlLibraryEdits, make);
