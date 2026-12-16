import { ORCHESTRATION_V2_WS_METHODS, WS_METHODS } from "@t3tools/contracts";
import { createOrchestrationEnvironmentAtoms } from "@t3tools/client-runtime/state/orchestration";
import {
  createEnvironmentRpcCommand,
  createEnvironmentRpcQueryAtomFamily,
  createEnvironmentRpcSubscriptionAtomFamily,
} from "@t3tools/client-runtime/state/runtime";

import { connectionAtomRuntime } from "../connection/runtime";
import { environmentShell } from "./shell";

export const orchestrationEnvironment = createOrchestrationEnvironmentAtoms(connectionAtomRuntime, {
  shellState: environmentShell.stateValueAtom,
});

export const saveHtmlLibraryVersion = createEnvironmentRpcCommand(connectionAtomRuntime, {
  label: "environment-data:orchestration:html-library-save-version",
  tag: ORCHESTRATION_V2_WS_METHODS.saveHtmlLibraryVersion,
});

export const htmlLibraryHistory = createEnvironmentRpcQueryAtomFamily(connectionAtomRuntime, {
  label: "environment-data:orchestration:html-library-history",
  tag: ORCHESTRATION_V2_WS_METHODS.getHtmlLibraryHistory,
  staleTimeMs: 0,
  idleTtlMs: 0,
});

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
