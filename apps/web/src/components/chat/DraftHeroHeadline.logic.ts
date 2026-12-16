import {
  isScratchProject,
  normalizeProjectPathForComparison,
} from "@t3tools/client-runtime/state/projects";

export function isDraftPickerScratchProject(
  project: { readonly title: string; readonly workspaceRoot: string; readonly isScratch?: true },
  scratchWorkspaceRoot: string | null,
): boolean {
  return (
    isScratchProject(project, scratchWorkspaceRoot) ||
    (project.title === "No project" &&
      /[/\\]\.t3[/\\]scratch$/.test(normalizeProjectPathForComparison(project.workspaceRoot)))
  );
}
