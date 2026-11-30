import type { DesktopCompanionComputerUse } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Ref from "effect/Ref";
import * as Semaphore from "effect/Semaphore";

import * as Electron from "electron";

import * as DesktopState from "../app/DesktopState.ts";
import { makeComponentLogger } from "../app/DesktopObservability.ts";
import * as ElectronTheme from "../electron/ElectronTheme.ts";
import * as ElectronWindow from "../electron/ElectronWindow.ts";
import { COMPANION_TAKE_BACK_CONTROL_CHANNEL } from "../ipc/channels.ts";
import {
  EMPTY_NOTICE_MODEL,
  isTakeBackNavigation,
  noticeBounds,
  noticeHtml,
  noticeUrl,
  pressTakeBack,
  reportComputerUse,
  visibleNotice,
} from "./DesktopComputerUseNotice.logic.ts";

const LOAD_ABORTED = -3;
const TAKE_BACK_SHORTCUT = "Escape";

const { logWarning } = makeComponentLogger("desktop-computer-use-notice");

export class DesktopComputerUseNotice extends Context.Service<
  DesktopComputerUseNotice,
  {
    /**
     * Shows a notice at the top of the screen while an agent uses the computer, and turns Escape
     * into Take back control meanwhile. Null, or a request for the user, hides it.
     */
    readonly setComputerUse: (
      computerUse: DesktopCompanionComputerUse | null,
    ) => Effect.Effect<void>;
  }
>()("@t3tools/desktop/window/DesktopComputerUseNotice") {}

interface Shown {
  readonly window: Electron.BrowserWindow;
  html: string;
}

const make = Effect.gen(function* () {
  const desktopState = yield* DesktopState.DesktopState;
  const electronTheme = yield* ElectronTheme.ElectronTheme;
  const electronWindow = yield* ElectronWindow.ElectronWindow;
  const context = yield* Effect.context<never>();
  const runFork = Effect.runForkWith(context);
  const mutex = yield* Semaphore.make(1);
  let model = EMPTY_NOTICE_MODEL;
  let shown: Shown | undefined;
  let shortcutHeld = false;

  const releaseShortcut = () => {
    if (!shortcutHeld) return;
    shortcutHeld = false;
    Electron.globalShortcut.unregister(TAKE_BACK_SHORTCUT);
  };

  const hide = () => {
    releaseShortcut();
    const current = shown;
    shown = undefined;
    if (current !== undefined && !current.window.isDestroyed()) current.window.destroy();
  };

  const takeBack = Effect.gen(function* () {
    const pressed = pressTakeBack(model);
    model = pressed.model;
    if (pressed.thread === null) return;
    const main = yield* electronWindow.main;
    if (Option.isSome(main)) {
      main.value.webContents.send(COMPANION_TAKE_BACK_CONTROL_CHANNEL, pressed.thread);
    }
    hide();
  }).pipe(mutex.withPermits(1), Effect.withSpan("desktop.computerUseNotice.takeBack"));

  const create = Effect.fn("desktop.computerUseNotice.create")(function* (
    html: string,
    title: string,
    dark: boolean,
  ) {
    const window = yield* electronWindow.create(
      {
        ...noticeBounds(Electron.screen.getPrimaryDisplay().workArea),
        show: false,
        frame: false,
        // Never takes focus from the window the agent is typing into.
        focusable: false,
        skipTaskbar: true,
        resizable: false,
        movable: false,
        minimizable: false,
        maximizable: false,
        fullscreenable: false,
        acceptFirstMouse: true,
        title,
        backgroundColor: dark ? "#202020" : "#ffffff",
        webPreferences: {
          backgroundThrottling: false,
          contextIsolation: true,
          nodeIntegration: false,
          sandbox: true,
        },
      },
      { auxiliary: true },
    );
    // Screenshots and screen capture leave it out, so the agent never sees it.
    window.setContentProtection(true);
    window.setAlwaysOnTop(true, "screen-saver");
    const created: Shown = { window, html };
    shown = created;

    const contents = window.webContents;
    contents.setWindowOpenHandler(() => ({ action: "deny" }));
    contents.on("will-navigate", (event, target) => {
      event.preventDefault();
      if (isTakeBackNavigation(target)) runFork(takeBack);
    });
    contents.on("did-fail-load", (_event, errorCode, errorDescription, _url, isMainFrame) => {
      if (!isMainFrame || errorCode === LOAD_ABORTED) return;
      runFork(logWarning("computer use notice failed to load", { errorCode, errorDescription }));
      if (!window.isDestroyed()) window.destroy();
    });
    contents.on("render-process-gone", (_event, details) => {
      runFork(logWarning("computer use notice render process gone", { reason: details.reason }));
      if (!window.isDestroyed()) window.destroy();
    });
    window.once("ready-to-show", () => {
      if (!window.isDestroyed()) window.showInactive();
    });
    window.once("closed", () => {
      if (shown !== created) return;
      shown = undefined;
      releaseShortcut();
    });

    // With the app window gone nothing can stop the agent from here.
    const main = yield* electronWindow.main;
    if (Option.isSome(main)) {
      const owner = main.value;
      const closeWithMain = () => {
        if (shown === created) hide();
      };
      owner.once("closed", closeWithMain);
      window.once("closed", () => {
        if (!owner.isDestroyed()) owner.removeListener("closed", closeWithMain);
      });
    }

    const loadFailed = (cause: unknown) =>
      runFork(logWarning("computer use notice load was rejected", { cause }));
    void window.loadURL(noticeUrl(html)).catch(loadFailed);
  });

  const sync = Effect.gen(function* () {
    const visible = visibleNotice(model);
    if (visible === null) {
      hide();
      return;
    }
    const dark = yield* electronTheme.shouldUseDarkColors;
    const html = noticeHtml(visible.text, dark);
    if (shown === undefined || shown.window.isDestroyed()) {
      yield* create(html, visible.text.title, dark);
    } else if (shown.html !== html) {
      const current = shown;
      current.html = html;
      current.window.setTitle(visible.text.title);
      void current.window.loadURL(noticeUrl(html)).catch((cause) => {
        runFork(logWarning("computer use notice load was rejected", { cause }));
      });
    }
    if (!shortcutHeld) {
      shortcutHeld = Electron.globalShortcut.register(TAKE_BACK_SHORTCUT, () => {
        runFork(takeBack);
      });
      if (!shortcutHeld) yield* logWarning("could not register the Escape shortcut for the notice");
    }
  });

  yield* Effect.addFinalizer(() => Effect.sync(hide));

  return DesktopComputerUseNotice.of({
    setComputerUse: Effect.fn("desktop.computerUseNotice.setComputerUse")(function* (computerUse) {
      model = reportComputerUse(model, computerUse);
      if (yield* Ref.get(desktopState.quitting)) {
        hide();
        return;
      }
      yield* sync.pipe(
        Effect.catch((cause) => logWarning("could not show the computer use notice", { cause })),
      );
    }, mutex.withPermits(1)),
  });
});

export const layer = Layer.effect(DesktopComputerUseNotice, make);
