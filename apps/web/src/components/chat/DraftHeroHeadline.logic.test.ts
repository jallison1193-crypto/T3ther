import { expect, it } from "vite-plus/test";

import { isDraftPickerScratchProject } from "./DraftHeroHeadline.logic";

it.each([
  { home: "C:/Users/test", legacy: "c:\\USERS\\test\\.t3\\Scratch\\" },
  { home: "/home/test", legacy: "/home/test/.t3/scratch/" },
])("keeps both scratch roots out of the project choices on $home", ({ home, legacy }) => {
  const current = `${home}/.t3ther/scratch`;
  const unrelated = `${home}/projects/scratch`;
  const choices = [current, legacy, unrelated]
    .map((workspaceRoot) => ({ title: "No project", workspaceRoot }))
    .filter((project) => !isDraftPickerScratchProject(project, current));
  expect(choices.map((project) => project.workspaceRoot)).toEqual([unrelated]);
});
