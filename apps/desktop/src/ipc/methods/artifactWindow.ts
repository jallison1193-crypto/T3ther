import { DesktopArtifactWindowRequest } from "@t3tools/contracts";
import { HTML_RENDER_FRAME_SANDBOX, OPEN_LINK_METHOD } from "@t3tools/shared/htmlRender";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type { BrowserWindow } from "electron";

import * as ElectronShell from "../../electron/ElectronShell.ts";
import * as ElectronWindow from "../../electron/ElectronWindow.ts";
import { escapeHtml } from "../../window/DesktopComputerUseNotice.logic.ts";
import * as IpcChannels from "../channels.ts";
import * as DesktopIpc from "../DesktopIpc.ts";

const windows = new WeakMap<
  BrowserWindow,
  {
    readonly id: string;
    readonly scriptNonce: string;
    readonly window: BrowserWindow;
    documentUrl: string | null;
  }
>();
export function artifactWindowDocument(title: string, src: string | null, scriptNonce: string) {
  const url = src === null ? null : URL.parse(src);
  const asset =
    url !== null &&
    (url.protocol === "http:" || url.protocol === "https:") &&
    url.username === "" &&
    url.password === "" &&
    url.pathname.startsWith("/api/assets/")
      ? url.href
      : null;
  const name = escapeHtml(title);
  return `<!doctype html>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${scriptNonce}'; frame-src http: https:">
<title>${name}</title>
<style>
  html,body { margin:0; height:100%; color-scheme:light dark }
  iframe { display:block; width:100%; height:100%; border:0 }
  p { margin:1rem; font:menu }
</style>
${
  asset === null
    ? `<p>${name}</p>`
    : `
<iframe title="${name}" src="${escapeHtml(asset)}" sandbox="${HTML_RENDER_FRAME_SANDBOX}" allow="fullscreen" referrerpolicy="no-referrer"></iframe>
<script nonce="${scriptNonce}">
  const frame = document.querySelector("iframe");
  window.addEventListener("message", ({ source, data }) => {
    if (source !== frame.contentWindow || document.activeElement !== frame ||
        !navigator.userActivation.isActive || data?.jsonrpc !== "2.0" ||
        data.method !== ${JSON.stringify(OPEN_LINK_METHOD)} || typeof data.params?.url !== "string") return;
    const target = URL.parse(data.params.url);
    if (target?.protocol === "http:" || target?.protocol === "https:") {
      window.open(target.href, "_blank", "noopener");
    }
  });
</script>`
}`;
}

export const updateArtifactWindow = DesktopIpc.makeIpcMethod({
  channel: IpcChannels.ARTIFACT_WINDOW_CHANNEL,
  payload: DesktopArtifactWindowRequest,
  result: Schema.Void,
  handler: Effect.fn("desktop.ipc.artifactWindow.update")(function* (request, event) {
    const service = yield* ElectronWindow.ElectronWindow;
    const main = yield* service.main;
    if (Option.isNone(main) || main.value.webContents.id !== event?.sender.id) return;
    const owner = main.value;
    let session = windows.get(owner);
    if (request.action === "close") {
      if (session?.id === request.id) session.window.destroy();
      return;
    }
    if (request.action === "open") {
      const shell = yield* ElectronShell.ElectronShell;
      const random = yield* SecureRandom.SecureRandom;
      const scriptNonce = yield* random.uuidV4();
      const runFork = Effect.runForkWith(yield* Effect.context<never>());
      windows.get(owner)?.window.destroy();
      const window = yield* service.create(
        {
          title: request.title,
          width: 980,
          height: 760,
          show: false,
          webPreferences: { sandbox: true, contextIsolation: true, nodeIntegration: false },
        },
        { auxiliary: true },
      );
      session = { id: request.id, scriptNonce, window, documentUrl: null };
      windows.set(owner, session);
      const close = () => {
        if (!window.isDestroyed()) window.destroy();
      };
      owner.once("closed", close);
      owner.webContents.on("did-start-navigation", closeOnReload);
      owner.webContents.once("render-process-gone", close);
      function closeOnReload(event: { isMainFrame: boolean; isSameDocument: boolean }) {
        if (event.isMainFrame && !event.isSameDocument) close();
      }
      window.once("closed", () => {
        if (windows.get(owner)?.window === window) windows.delete(owner);
        owner.removeListener("closed", close);
        if (!owner.isDestroyed()) {
          owner.webContents.removeListener("did-start-navigation", closeOnReload);
          owner.webContents.removeListener("render-process-gone", close);
          owner.webContents.send(IpcChannels.ARTIFACT_WINDOW_CLOSED_CHANNEL, request.id);
        }
      });
      window.webContents.setWindowOpenHandler(({ url }) => {
        if (Option.isSome(ElectronShell.parseWebExternalUrl(url))) {
          runFork(shell.openExternal(url));
        }
        return { action: "deny" };
      });
      window.webContents.on("will-navigate", (navigation) => navigation.preventDefault());
      window.webContents.once("render-process-gone", close);
      window.once("ready-to-show", () => window.show());
    }
    if (session?.id !== request.id) return;
    const documentUrl = `data:text/html;charset=utf-8,${encodeURIComponent(artifactWindowDocument(request.title, request.src, session.scriptNonce))}`;
    if (session.documentUrl === documentUrl) return;
    session.documentUrl = documentUrl;
    const target = session;
    void target.window.loadURL(documentUrl).catch(() => {
      if (!target.window.isDestroyed() && target.documentUrl === documentUrl) {
        target.window.destroy();
      }
    });
  }),
});
