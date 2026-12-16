import {
  DEFAULT_SERVER_SETTINGS,
  type DesktopArtifactWindowRequest,
  EnvironmentId,
  type HtmlLibraryVersionRef,
  ProjectId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import { htmlRenderFileName, injectHtmlRenderBootstrap } from "@t3tools/shared/htmlRender";
import { AsyncResult, Atom } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { AppAtomRegistryProvider, appAtomRegistry } from "~/rpc/atomRegistry";
import { act, render, stubGlobal } from "../../../test/render";
import { SidebarProvider } from "../ui/sidebar";
import { HtmlLibraryPage } from "./HtmlLibraryPage";
import type { HtmlLibraryEntry } from "./htmlLibraryPages";

const primary = EnvironmentId.make("primary");
const mocks = vi.hoisted(() => ({
  read: vi.fn(),
  asset: vi.fn(),
  save: vi.fn(),
  other: vi.fn(),
  canSave: true,
  history: vi.fn(),
}));

vi.mock("~/state/use-atom-query-runner", () => ({
  useAtomQueryRunner: () => mocks.read,
}));

vi.mock("~/state/orchestration", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/state/orchestration")>()),
  saveHtmlLibraryVersion: { permissionAtom: () => Atom.make(mocks.canSave) },
  htmlLibraryHistory: mocks.history,
  htmlLibraryReview: ({ input }: { input: HtmlLibraryVersionRef }) =>
    Atom.make(
      AsyncResult.success({
        version: input,
        comments: [
          {
            id: input.itemId,
            author: { kind: "user" },
            body:
              input.itemId === original.itemId
                ? "Feedback on the original"
                : "Feedback on the edit",
            createdAt: original.updatedAt,
            resolvedAt: null,
            replies: [],
          },
        ],
      }),
    ),
  updateHtmlLibraryReview: { permissionAtom: () => Atom.make(mocks.canSave) },
}));

vi.mock("~/state/use-atom-command", async () => {
  const { saveHtmlLibraryVersion } = await import("~/state/orchestration");
  return {
    useAtomCommand: (command: unknown) =>
      command === saveHtmlLibraryVersion ? mocks.save : mocks.other,
  };
});

vi.mock("~/state/session", async (original) => ({
  ...(await original<typeof import("~/state/session")>()),
  useEnvironmentsWithScope: () => new Set([primary]),
  readPreparedConnection: () => ({ httpBaseUrl: window.location.origin }),
}));

vi.mock("~/assets/longLivedAssetUrls", () => ({
  useLongLivedAssetUrl: mocks.asset,
}));

vi.mock("~/state/environments", async (original) => ({
  ...(await original<typeof import("~/state/environments")>()),
  useConnectedEnvironmentIds: () => [primary],
  useEnvironments: () => ({
    isReady: true,
    environments: [
      {
        environmentId: primary,
        label: "Local",
        serverConfig: { settings: DEFAULT_SERVER_SETTINGS },
      },
    ],
    presentationById: new Map(),
    networkStatus: "online",
  }),
}));

const original: HtmlLibraryEntry = {
  environmentId: primary,
  updatedAt: "2026-11-19T00:00:00.000Z",
  itemId: TurnItemId.make("published"),
  attachmentId: "first",
  artifactId: "first",
  title: "Quarterly chart",
  height: 300,
  mode: "code",
  pinned: false,
  threadId: ThreadId.make("source"),
  threadTitle: "Analysis",
  projectId: ProjectId.make("reports"),
  projectTitle: "Reports",
};

const edited: HtmlLibraryEntry = {
  ...original,
  updatedAt: "2026-11-20T00:00:00.000Z",
  itemId: TurnItemId.make("edit"),
  attachmentId: "second",
  editedByUser: true,
};

const restored: HtmlLibraryEntry = {
  ...edited,
  attachmentId: "restored",
  itemId: TurnItemId.make("restored"),
  updatedAt: "2026-11-21T00:00:00.000Z",
  restoredFromVersion: 1,
};

const pageUrl = (body: string) =>
  URL.createObjectURL(new Blob([injectHtmlRenderBootstrap(body)], { type: "text/html" }));

function setup(options: { readonly canSave?: boolean } = {}) {
  mocks.canSave = options.canSave ?? true;
  mocks.read.mockReset();
  mocks.asset.mockReset();
  mocks.save.mockReset();
  const history = (entries: ReadonlyArray<HtmlLibraryEntry>) =>
    AsyncResult.success({ entries, nextCursor: null });
  const historyAtom = Atom.make(history([edited, original]));
  const publishHistory = (entries: ReadonlyArray<HtmlLibraryEntry>) =>
    appAtomRegistry.set(historyAtom, history(entries));
  mocks.history.mockReset().mockReturnValue(historyAtom);
  const urls = {
    first: pageUrl("<p>first version</p>"),
    second: pageUrl("<p>second version</p>"),
    restored: pageUrl("<p>first version</p>"),
  };
  const urlsByAttachment: Readonly<Record<string, string>> = urls;
  let entries: readonly HtmlLibraryEntry[] = [original];
  mocks.asset.mockImplementation((_environmentId, resource: { attachmentId: string }) => ({
    _tag: "Success",
    url: urlsByAttachment[resource.attachmentId],
    expiresAt: Number.MAX_SAFE_INTEGER,
  }));
  mocks.read.mockImplementation(async ({ input }) => {
    if (input.resource) {
      return AsyncResult.success({ relativeUrl: urlsByAttachment[input.resource.attachmentId] });
    }
    return AsyncResult.success({
      entries: input.pinned ? [] : entries,
      nextCursor: null,
    });
  });
  mocks.save.mockImplementation(async ({ input }) => {
    const entry = input.restore ? restored : edited;
    entries = input.restore ? [entry, edited, original] : [entry, original];
    publishHistory(entries);
    return AsyncResult.success({ entry });
  });

  const downloads: Array<{ readonly name: string; readonly href: string }> = [];
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    downloads.push({ name: this.download, href: this.href });
  });
  return {
    downloads,
    publishHistory,
    urls,
    [Symbol.dispose]: () => {
      click.mockRestore();
      for (const url of Object.values(urls)) URL.revokeObjectURL(url);
    },
  };
}

const renderLibrary = () =>
  render(
    <AppAtomRegistryProvider>
      <SidebarProvider>
        <HtmlLibraryPage />
      </SidebarProvider>
    </AppAtomRegistryProvider>,
  );

const preview = () => page.getByRole("dialog", { name: "Expanded Quarterly chart preview" });
const editor = () => page.getByRole("dialog", { name: "Edit Quarterly chart" });
const source = () => editor().getByRole("textbox", { name: "Page HTML" });
const shownUrl = () => preview().getByTitle("Quarterly chart").element().getAttribute("src");

it("opens saved versions from review history and only shows the selected version's comments", async () => {
  using fixture = setup({ canSave: false });
  await using screen = await renderLibrary();
  await screen.getByRole("button", { name: /Quarterly chart/ }).click();
  await preview().getByRole("button", { name: "Review", exact: true }).click();
  await expect.element(preview().getByText("Feedback on the original")).toBeVisible();
  expect(preview().getByRole("link", { name: "Analysis" }).all()).toHaveLength(2);
  await preview().getByRole("button", { name: "Version 2" }).click();
  await expect.element(preview().getByText("Feedback on the edit")).toBeVisible();
  await expect.element(preview().getByText("Feedback on the original")).not.toBeInTheDocument();
  await expect
    .element(preview().getByRole("button", { name: "Post comment" }))
    .not.toBeInTheDocument();
  expect(shownUrl()?.split("#", 1)[0]).toBe(fixture.urls.second);
});

it("downloads the version from its menu and from the preview, named after the page", async () => {
  using library = setup();
  await using screen = await renderLibrary();

  await userEvent.click(screen.getByRole("button", { name: "Page actions" }));
  await userEvent.click(page.getByRole("menuitem", { name: "Download HTML" }));
  await expect.poll(() => library.downloads.length).toBe(1);

  await userEvent.click(screen.getByRole("button", { name: /Quarterly chart/ }));
  await userEvent.click(preview().getByRole("button", { name: "Download HTML" }));
  await expect.poll(() => library.downloads.length).toBe(2);

  for (const download of library.downloads) {
    expect(download.name).toBe(htmlRenderFileName("Quarterly chart"));
    expect(await (await fetch(download.href)).text()).toContain("<p>first version</p>");
  }
});

it("edits beside a sandboxed preview and shows the saved version", async () => {
  using library = setup();
  await using screen = await renderLibrary();

  await userEvent.click(screen.getByRole("button", { name: /Quarterly chart/ }));
  await userEvent.click(preview().getByRole("button", { name: "Edit" }));
  await expect.element(source()).toHaveValue("<!doctype html><p>first version</p>");
  const save = editor().getByRole("button", { name: "Save as new version" });
  await expect.element(save).toBeDisabled();

  await userEvent.fill(source(), "<p>my version</p>");
  const frame = editor().getByTitle("Preview of Quarterly chart");
  await expect.element(frame).toHaveAttribute("sandbox", "allow-scripts allow-forms");
  await expect.poll(() => frame.element().getAttribute("srcdoc")).toContain("<p>my version</p>");
  await userEvent.click(save);

  await expect.element(editor()).not.toBeInTheDocument();
  expect(mocks.save.mock.calls).toEqual([
    [
      {
        environmentId: primary,
        input: { threadId: original.threadId, itemId: original.itemId, html: "<p>my version</p>" },
      },
    ],
  ]);
  await expect.element(preview()).toBeVisible();
  expect(shownUrl()?.split("#")[0]).toBe(library.urls.second);
  await userEvent.click(preview().getByRole("button", { name: "Close" }));
  await expect.element(screen.getByText("Reports · Edited by you · Local")).toBeVisible();
});

it("asks before discarding unsaved edits, and keeps them when saving fails", async () => {
  using _library = setup();
  mocks.save.mockImplementation(async () =>
    AsyncResult.fail(new Error("The new version could not be saved.")),
  );
  await using screen = await renderLibrary();

  await userEvent.click(screen.getByRole("button", { name: /Quarterly chart/ }));
  await userEvent.click(preview().getByRole("button", { name: "Edit" }));
  await userEvent.click(editor().getByRole("button", { name: "Cancel" }));
  await expect.element(preview()).toBeVisible();

  await userEvent.click(preview().getByRole("button", { name: "Edit" }));
  await userEvent.fill(source(), "<p>unsaved</p>");
  await userEvent.click(editor().getByRole("button", { name: "Save as new version" }));
  await expect
    .element(editor().getByRole("alert"))
    .toHaveTextContent("The new version could not be saved.");

  await userEvent.click(editor().getByRole("button", { name: "Cancel" }));
  const confirm = page.getByRole("alertdialog", { name: "Discard your edits?" });
  await userEvent.click(confirm.getByRole("button", { name: "Keep editing" }));
  await expect.element(confirm).not.toBeInTheDocument();
  await expect.element(source()).toHaveValue("<p>unsaved</p>");

  await userEvent.keyboard("{Escape}");
  await userEvent.click(confirm.getByRole("button", { name: "Discard" }));
  await expect.element(editor()).not.toBeInTheDocument();
  await expect.element(preview()).toBeVisible();
});

it("offers no editing without permission to operate the environment", async () => {
  using _library = setup({ canSave: false });
  await using screen = await renderLibrary();

  await userEvent.click(screen.getByRole("button", { name: /Quarterly chart/ }));
  await expect.element(preview().getByRole("button", { name: "Download HTML" })).toBeVisible();
  await expect.element(preview().getByRole("button", { name: "Edit" })).not.toBeInTheDocument();
  await expect.element(preview().getByRole("button", { name: "Pop out" })).not.toBeInTheDocument();
  await preview().getByRole("button", { name: "Review", exact: true }).click();
  await expect
    .element(preview().getByRole("button", { name: "Restore version 1" }))
    .not.toBeInTheDocument();
  await preview().getByRole("button", { name: "Compare versions" }).click();
  const compare = page.getByRole("dialog", { name: "Compare versions" });
  for (const title of ["Before version", "After version"]) {
    await expect
      .element(compare.getByTitle(title))
      .toHaveAttribute("sandbox", "allow-scripts allow-forms");
  }
  await compare.getByRole("button", { name: "Source changes" }).click();
  await expect.element(compare.getByText("− <!doctype html><p>first version</p>")).toBeVisible();
  await expect.element(compare.getByText("+ <!doctype html><p>second version</p>")).toBeVisible();
});

it("restores an older version from history and opens the saved copy", async () => {
  using fixture = setup();
  await using screen = await renderLibrary();

  await screen.getByRole("button", { name: /Quarterly chart/ }).click();
  await preview().getByRole("button", { name: "Review", exact: true }).click();
  await preview().getByRole("button", { name: "Restore version 1" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Restore", exact: true }).click();
  await expect.element(preview().getByText("Restored from version 1")).toBeVisible();
  await expect
    .element(preview().getByRole("button", { name: "Version 3" }))
    .toHaveAttribute("aria-current", "true");
  expect(shownUrl()?.split("#")[0]).toBe(fixture.urls.restored);
  expect(mocks.save).toHaveBeenCalledWith({
    environmentId: primary,
    input: { threadId: original.threadId, itemId: original.itemId, restore: true },
  });
});

it("updates a detached preview when live history changes and returns it on native close", async () => {
  using fixture = setup();
  const update = vi.fn(async (_request: DesktopArtifactWindowRequest) => undefined);
  const listeners = new Set<(id: string) => void>();
  using _bridge = stubGlobal("desktopBridge", {
    artifactWindow: {
      update,
      onClose: (listener: (id: string) => void) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
  });
  await using screen = await renderLibrary();
  using interval = vi.spyOn(window, "setInterval");

  await screen.getByRole("button", { name: /Quarterly chart/ }).click();
  await preview().getByRole("button", { name: "Pop out" }).click();
  const opened = update.mock.calls.find(([request]) => request.action === "open")?.[0];
  expect(opened).toMatchObject({ src: expect.stringContaining(fixture.urls.first) });
  await expect.element(preview().getByTitle("Quarterly chart")).not.toBeInTheDocument();
  await preview().getByRole("button", { name: "Review", exact: true }).click();
  await preview().getByRole("button", { name: "Version 2" }).click();
  await expect
    .poll(() => update.mock.calls.at(-1)?.[0])
    .toMatchObject({
      action: "update",
      id: opened?.id,
      src: expect.stringContaining(fixture.urls.second),
    });
  await act(() => fixture.publishHistory([restored, edited, original]));
  await expect
    .poll(() => update.mock.calls.at(-1)?.[0])
    .toMatchObject({
      action: "update",
      id: opened?.id,
      src: expect.stringContaining(fixture.urls.restored),
    });
  expect(interval.mock.calls.some(([, delay]) => delay === 5000)).toBe(false);
  await act(() => {
    for (const listener of listeners) listener(opened!.id);
  });
  await expect.element(preview().getByTitle("Quarterly chart")).toBeVisible();
  expect(shownUrl()?.split("#")[0]).toBe(fixture.urls.restored);
});
