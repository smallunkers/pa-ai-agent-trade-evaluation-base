type WorkspaceMode = "live" | "replay";

/** Invalidate callbacks at the click boundary, before React cleans up effects. */
export function createWorkspaceScope(initial: WorkspaceMode) {
  let mode = initial;
  let generation = 0;
  return {
    current: () => mode,
    switchTo(next: WorkspaceMode) {
      mode = next;
      generation++;
    },
    capture() {
      const captured = generation;
      return () => captured === generation;
    },
  };
}
