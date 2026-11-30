import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { deriveThreadStructureRuntime } from "@t3tools/client-runtime/state/thread-execution";
import {
  AuthOrchestrationOperateScope,
  type DesktopCompanionComputerUse,
  type EnvironmentId,
  type ThreadId,
} from "@t3tools/contracts";
import { Atom } from "effect/reactivity";
import { msg } from "gt-react";
import { useEffect } from "react";

import { m } from "../../i18n/messages";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { deriveCanInterruptRunningThread } from "../../session-logic";
import { registerCommands } from "../../shortcuts/dispatcher";
import { localEnvironmentIdAtom } from "../../state/primaryEnvironment";
import { readEnvironmentScope } from "../../state/session";
import {
  environmentThreadDetails,
  environmentThreadShells,
  runningThreadKeepAliveAtom,
  threadEnvironment,
} from "../../state/threads";
import {
  computerUseHoldRemaining,
  type ComputerUsePhase,
  createTakeBackControl,
  nextComputerUsePhase,
  threadComputerUse,
} from "./companionComputerUse.logic";

// Only this computer's own threads: an agent on another machine never clicks on this screen.
// Reads the detail streams RunningThreadKeepAlive already holds, so nothing more is fetched.
const localComputerUseAtom = Atom.make((get) => {
  const environmentId: EnvironmentId | null = get(localEnvironmentIdAtom);
  if (environmentId === null) return null;
  const running = get(runningThreadKeepAliveAtom).get(environmentId) ?? new Set<ThreadId>();
  const threads = [...running].flatMap((threadId) => {
    const thread = get(
      environmentThreadDetails.quietThreadAtom(scopeThreadRef(environmentId, threadId)),
    );
    const use = thread === null ? null : threadComputerUse(threadId, thread.projection);
    return use === null ? [] : [use];
  });
  const waitingThreadIds = new Set(
    get(environmentThreadShells.environmentThreadsAtom(environmentId)).flatMap((thread) =>
      thread.pendingRuntimeRequest === null ? [] : [thread.id],
    ),
  );
  return { environmentId, threads, waitingThreadIds };
}).pipe(Atom.withLabel("web-local-computer-use"));

// Spoken by the desktop shell, outside React, so they resolve here when the state is reported.
function computerUseNoticeText() {
  return {
    title: m(msg("Computer use in progress")),
    action: m(
      msg("Take back control", { $context: "button that stops an agent using the computer" }),
    ),
    hint: m(
      msg("or press Esc", {
        $context: "follows the Take back control button; Esc is the Escape key",
      }),
    ),
  };
}

/**
 * Tells the desktop shell which thread is driving the computer, for the companion window and the
 * notice that lets the user take back control.
 */
export function CompanionComputerUseCoordinator() {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reports thread activity to the desktop shell and times the end of each phase
  useEffect(() => {
    const companion = window.desktopBridge?.companion;
    if (companion === undefined) return;
    let phase: ComputerUsePhase | null = null;
    let reported: string | undefined;
    let timer: number | undefined;
    const update = () => {
      window.clearTimeout(timer);
      const input = appAtomRegistry.get(localComputerUseAtom);
      const now = Date.now();
      phase = input === null ? null : nextComputerUsePhase({ ...input, previous: phase, now });
      const remaining = phase === null ? null : computerUseHoldRemaining(phase, now);
      if (remaining !== null) timer = window.setTimeout(update, remaining);
      const state: DesktopCompanionComputerUse | null =
        input === null || phase === null
          ? null
          : {
              thread: scopeThreadRef(input.environmentId, phase.threadId),
              waitingOnUser: phase.waitingOnUser,
              notice: computerUseNoticeText(),
            };
      const key = JSON.stringify(state);
      if (key === reported) return;
      reported = key;
      void companion.setComputerUse(state);
    };
    const unsubscribe = appAtomRegistry.subscribe(localComputerUseAtom, update);
    update();
    const takeBackControl = createTakeBackControl({
      // The same conditions as the thread's Stop button.
      canInterrupt: (thread) => {
        const detail = appAtomRegistry.get(environmentThreadDetails.quietThreadAtom(thread));
        return (
          detail !== null &&
          readEnvironmentScope(thread.environmentId, AuthOrchestrationOperateScope) &&
          deriveCanInterruptRunningThread(true, deriveThreadStructureRuntime(detail.projection))
        );
      },
      interrupt: (thread) =>
        runAtomCommand(appAtomRegistry, threadEnvironment.interruptTurn, {
          environmentId: thread.environmentId,
          input: { threadId: thread.threadId },
        }),
    });
    const stopTakeBack = companion.onTakeBackControl((thread) => {
      void takeBackControl(thread);
    });
    // Here and not in the chat view: a click-through window must be recoverable from any page.
    const unregister = registerCommands(
      {
        "companionWindow.toggleClickThrough": (event) => {
          event.preventDefault();
          event.stopPropagation();
          if (!event.repeat) void companion.toggleClickThrough();
        },
      },
      {
        when: (event) =>
          !(event.target instanceof Element && event.target.closest("[data-keybinding-capture]")),
      },
    );
    return () => {
      window.clearTimeout(timer);
      unsubscribe();
      stopTakeBack();
      unregister();
    };
  }, []);
  return null;
}
