import { coordinatorThreadIdOf } from "@t3tools/client-runtime/coordinator-thread";
import { scopedThreadKey } from "@t3tools/client-runtime/environment";
import type { ProjectId, ScopedThreadRef } from "@t3tools/contracts";
import { Atom } from "effect/reactivity";

import { appAtomRegistry } from "~/rpc/atomRegistry";
import { serverEnvironment } from "~/state/server";

export const creatingCoordinatorKeysAtom = Atom.make<ReadonlySet<string>>(new Set<string>()).pipe(
  Atom.keepAlive,
  Atom.withLabel("web-creating-coordinators"),
);

export function trackCoordinatorCreation(ref: ScopedThreadRef, projectId: ProjectId) {
  const key = scopedThreadKey(ref);
  appAtomRegistry.update(creatingCoordinatorKeysAtom, (keys) => new Set(keys).add(key));
  let pending = true;

  function finish() {
    if (!pending) return;
    pending = false;
    stopWatching();
    appAtomRegistry.update(creatingCoordinatorKeysAtom, (keys) => {
      const next = new Set(keys);
      next.delete(key);
      return next;
    });
  }

  const stopWatching = appAtomRegistry.subscribe(
    serverEnvironment.configValueAtom(ref.environmentId),
    (config) => {
      if (coordinatorThreadIdOf(config?.settings, projectId) === ref.threadId) finish();
    },
  );
  return finish;
}
