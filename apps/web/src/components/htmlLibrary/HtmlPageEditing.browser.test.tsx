import {
  DEFAULT_SERVER_SETTINGS,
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
import { render } from "../../../test/render";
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
}));

vi.mock("~/state/use-atom-query-runner", () => ({
  useAtomQueryRunner: () => mocks.read,
}));

vi.mock("~/state/orchestration", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/state/orchestration")>()),
  saveHtmlLibraryVersion: { permissionAtom: () => Atom.make(mocks.canSave) },
  htmlLibraryHistory: () =>
    Atom.make(AsyncResult.success({ entries: [edited, original], nextCursor: null })),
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

const pageUrl = (body: string) =>
  URL.createObjectURL(new Blob([injectHtmlRenderBootstrap(body)], { type: "text/html" }));

function setup(options: { readonly canSave?: boolean } = {}) {
  mocks.canSave = options.canSave ?? true;
  mocks.read.mockReset();
  mocks.asset.mockReset();
  mocks.save.mockReset();
  const urls: Record<string, string> = {
    first: pageUrl("<p>first version</p>"),
    second: pageUrl("<p>second version</p>"),
  };
  let entries: readonly HtmlLibraryEntry[] = [original];
  mocks.asset.mockImplementation((_environmentId, resource: { attachmentId: string }) => ({
    _tag: "Success",
    url: urls[resource.attachmentId],
    expiresAt: Number.MAX_SAFE_INTEGER,
  }));
  mocks.read.mockImplementation(async ({ input }) => {
    if (input.resource) {
      return AsyncResult.success({ relativeUrl: urls[input.resource.attachmentId] });
    }
    return AsyncResult.success({
      entries: input.pinned ? [] : entries,
      nextCursor: null,
    });
  });
  mocks.save.mockImplementation(async () => {
    entries = [edited, original];
    return AsyncResult.success({ entry: edited });
  });

  const downloads: Array<{ readonly name: string; readonly href: string }> = [];
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (
    this: HTMLAnchorElement,
  ) {
    downloads.push({ name: this.download, href: this.href });
  });
  return {
    downloads,
    urls,
    [Symbol.dispose]: () => {
      click.mockRestore();
      for (const url of Object.values(urls)) URL.revokeObjectURL(url);
    },
  };
}

const renderLibrary = () =>
  render(
    <SidebarProvider>
      <HtmlLibraryPage />
    </SidebarProvider>,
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
});
