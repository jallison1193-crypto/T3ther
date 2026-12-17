import { htmlRenderThemeFragment } from "@t3tools/shared/htmlRender";
import { useGT } from "gt-react";
import { useEffect, useState } from "react";

import { useHtmlRenderTheme } from "~/hooks/useHtmlRenderTheme";
import { toastManager } from "../ui/toast";

let nextWindowId = 0;
const allocateWindowId = () => String(++nextWindowId);

export function useHtmlPagePopout(title: string, src: string | undefined) {
  const gt = useGT();
  const bridge = window.desktopBridge?.artifactWindow;
  const theme = useHtmlRenderTheme();
  const url = src === undefined ? null : `${src.split("#", 1)[0]}${htmlRenderThemeFragment(theme)}`;
  const [session, setSession] = useState<{
    readonly id: string;
    readonly opened: Promise<void>;
  } | null>(null);
  const id = session?.id;

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens to the native close button and tears the window down with the pane
  useEffect(() => {
    if (!bridge || !session) return;
    const unsubscribe = bridge.onClose((closed) => {
      if (closed === session.id) {
        setSession((current) => (current?.id === closed ? null : current));
      }
    });
    return () => {
      unsubscribe();
      void session.opened
        .then(() => bridge.update({ action: "close", id: session.id }))
        .catch(() => undefined);
    };
  }, [bridge, session]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- sends the native window the same document and theme as the pane
  useEffect(() => {
    if (!bridge || !session) return;
    let active = true;
    void session.opened
      .then(async () => {
        if (active) await bridge.update({ action: "update", id: session.id, title, src: url });
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [bridge, session, title, url]);

  function open() {
    if (!bridge || id !== undefined || url === null) return;
    const nextId = allocateWindowId();
    const opened = bridge.update({ action: "open", id: nextId, title, src: url });
    setSession({ id: nextId, opened });
    void opened.catch(() => {
      setSession((current) => (current?.id === nextId ? null : current));
      toastManager.add({ type: "error", title: gt`Could not open a separate window.` });
    });
  }

  return {
    available: bridge !== undefined,
    poppedOut: id !== undefined,
    open,
    close: () => setSession(null),
  };
}
