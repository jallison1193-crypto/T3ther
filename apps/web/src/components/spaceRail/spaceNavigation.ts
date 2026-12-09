export type Space = "projects" | "code" | "work" | "bots" | "library" | "plugins" | "scheduled";

const listeners = new Set<(space: Space) => void>();

export function registerSpaceNavigation(listener: (space: Space) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function navigateToSpace(space: Space): void {
  for (const listener of listeners) listener(space);
}
