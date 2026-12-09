import { useGT } from "gt-react";
import {
  BotIcon,
  BriefcaseBusinessIcon,
  CodeXmlIcon,
  FolderKanbanIcon,
  LibraryIcon,
} from "lucide-react";

import { useAnyBotsEnabled } from "~/bots/useBots";
import { ITEM_ICON_CLASS, type CommandPaletteActionItem } from "../CommandPalette.logic";
import { navigateToSpace } from "./spaceNavigation";

export function useSpacePaletteItems(): ReadonlyArray<CommandPaletteActionItem> {
  const gt = useGT();
  const botsEnabled = useAnyBotsEnabled();
  const botItems: ReadonlyArray<CommandPaletteActionItem> = botsEnabled
    ? [
        {
          kind: "action",
          value: "action:space:bots",
          title: gt`Go to Bots`,
          searchTerms: ["bots", "space", "sidebar"],
          icon: <BotIcon className={ITEM_ICON_CLASS} />,
          shortcutCommand: "space.bots",
          run: async () => navigateToSpace("bots"),
        },
      ]
    : [];
  return [
    {
      kind: "action",
      value: "action:space:projects",
      title: gt`Go to Projects`,
      searchTerms: ["projects", "space", "sidebar"],
      icon: <FolderKanbanIcon className={ITEM_ICON_CLASS} />,
      shortcutCommand: "space.projects",
      run: async () => navigateToSpace("projects"),
    },
    {
      kind: "action",
      value: "action:space:code",
      title: gt`Go to Code`,
      searchTerms: ["code", "space", "sidebar"],
      icon: <CodeXmlIcon className={ITEM_ICON_CLASS} />,
      shortcutCommand: "space.code",
      run: async () => navigateToSpace("code"),
    },
    {
      kind: "action",
      value: "action:space:work",
      title: gt`Go to Work`,
      searchTerms: ["work", "space", "sidebar"],
      icon: <BriefcaseBusinessIcon className={ITEM_ICON_CLASS} />,
      shortcutCommand: "space.work",
      run: async () => navigateToSpace("work"),
    },
    ...botItems,
    {
      kind: "action",
      value: "action:space:library",
      title: gt`Go to Library`,
      searchTerms: ["library", "pages", "files", "visual", "html", "reports", "space"],
      icon: <LibraryIcon className={ITEM_ICON_CLASS} />,
      shortcutCommand: "space.library",
      run: async () => navigateToSpace("library"),
    },
  ];
}
