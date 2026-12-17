import {
  ORCHESTRATION_V2_WS_METHODS,
  WS_METHODS,
  type HtmlLibraryVersionRef,
} from "@t3tools/contracts";
import { requestInSession, subscribeDynamicWithSession } from "@t3tools/client-runtime/rpc";
import { createOrchestrationEnvironmentAtoms } from "@t3tools/client-runtime/state/orchestration";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
  createEnvironmentSubscriptionAtomFamily,
} from "@t3tools/client-runtime/state/runtime";
import * as Effect from "effect/Effect";
import { identity } from "effect/Function";
import { AsyncResult, Atom } from "effect/reactivity";
import * as Stream from "effect/Stream";

import { connectionAtomRuntime } from "../connection/runtime";
import { environmentShell } from "./shell";

export const orchestrationEnvironment = createOrchestrationEnvironmentAtoms(connectionAtomRuntime, {
  shellState: environmentShell.stateValueAtom,
});

export const saveHtmlLibraryVersion = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:orchestration:html-library-save-version",
  tag: ORCHESTRATION_V2_WS_METHODS.saveHtmlLibraryVersion,
});

const liveHtmlLibraryHistory = createEnvironmentSubscriptionAtomFamily(connectionAtomRuntime, {
  label: "environment-data:orchestration:html-library-history",
  idleTtlMs: 0,
  subscribe: (input: HtmlLibraryVersionRef) =>
    subscribeDynamicWithSession(ORCHESTRATION_V2_WS_METHODS.subscribeHtmlLibraryHistory, () =>
      Effect.succeed(input),
    ).pipe(
      Stream.mapEffect(([session]) =>
        requestInSession(session, ORCHESTRATION_V2_WS_METHODS.getHtmlLibraryHistory, input).pipe(
          Effect.exit,
          Effect.map(AsyncResult.fromExit),
        ),
      ),
    ),
});

const historyResult = Atom.family((live: ReturnType<typeof liveHtmlLibraryHistory>) =>
  Atom.map(live, (result) => AsyncResult.flatMap(result, identity)).pipe(Atom.setIdleTTL(0)),
);

export const htmlLibraryHistory = (target: Parameters<typeof liveHtmlLibraryHistory>[0]) =>
  historyResult(liveHtmlLibraryHistory(target));

export const htmlLibraryReview = createEnvironmentRpcSubscriptionAtomFamily(connectionAtomRuntime, {
  label: "environment-data:orchestration:html-library-review",
  tag: ORCHESTRATION_V2_WS_METHODS.subscribeHtmlLibraryReview,
  idleTtlMs: 0,
});

export const updateHtmlLibraryReview = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:orchestration:html-library-update-review",
  tag: ORCHESTRATION_V2_WS_METHODS.updateHtmlLibraryReview,
});

export const threadTitlesRead = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:orchestration:thread-titles-read",
  tag: ORCHESTRATION_V2_WS_METHODS.getThreadTitles,
});

export const threadTetherRead = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:orchestration:thread-tether-read",
  tag: WS_METHODS.threadsGetTether,
  staleTimeMs: 0,
  idleTtlMs: 0,
});

export const threadTetherSet = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:orchestration:thread-tether-set",
  tag: WS_METHODS.threadsSetTether,
});
