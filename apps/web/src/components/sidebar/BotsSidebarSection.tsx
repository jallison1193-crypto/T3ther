import { useAtomValue } from "@effect/atom-react";
import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentId, ScheduledTaskListResult } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { T } from "gt-react";
import { PlusIcon } from "lucide-react";

import type { BotSidebarEntry } from "~/bots/bots.logic";
import { openNewBotDialog } from "~/bots/newBotDialogState";
import { useBotWritableEnvironments } from "~/bots/useBots";
import { useNowMinute } from "~/hooks/useNowMinute";
import { useClientSettings } from "~/hooks/useSettings";
import { environmentAtomList, environmentIdsKey } from "~/state/environmentAtomList";
import { useEnvironments } from "~/state/environments";
import { serverEnvironment } from "~/state/server";
import { ThreadStatusDot } from "../ThreadStatusDot";
import { Button } from "../ui/button";
import {
  SidebarGroup,
  SidebarMenu,
  SidebarMenuButton,
  SidebarMenuItem,
  SidebarMenuSub,
  SidebarMenuSubItem,
} from "../ui/sidebar";
import { BotCard } from "./BotCard";
import { collectConnectedBotEnvironmentIds, pickBotNextRunAt } from "./BotCard.logic";
import type { ProjectsSidebarGroupInput, ProjectsSidebarThread } from "./ProjectsSidebar.logic";

const botScheduledTasksListAtom = environmentAtomList(
  "web-bot-sidebar-scheduled-tasks",
  (environmentId) => serverEnvironment.scheduledTasksLive({ environmentId, input: {} }),
);

function BotsSidebarList<
  TGroup extends ProjectsSidebarGroupInput,
  TThread extends ProjectsSidebarThread,
>({
  bots,
  expandedByProjectKey,
  activeProjectKey,
  activeThreadKey,
  canCreate,
  onToggleBot,
  onOpenBot,
  onOpenThread,
}: {
  readonly bots: ReadonlyArray<BotSidebarEntry<TGroup, TThread>>;
  readonly expandedByProjectKey: Readonly<Record<string, boolean>>;
  readonly activeProjectKey: string | null;
  readonly activeThreadKey: string | null;
  readonly canCreate: boolean;
  readonly onToggleBot: (projectKey: string) => void;
  readonly onOpenBot: (projectKey: string) => void;
  readonly onOpenThread: (thread: TThread) => void;
}) {
  const { presentationById } = useEnvironments();
  const nowMinute = useNowMinute();
  const timestampFormat = useClientSettings((settings) => settings.timestampFormat);
  const connectedEnvironmentIds = collectConnectedBotEnvironmentIds(bots, (environmentId) => {
    const presentation = presentationById.get(environmentId);
    return presentation?.connection.phase === "connected" && presentation.serverConfig !== null;
  });
  const scheduledTaskResults = useAtomValue(
    botScheduledTasksListAtom(environmentIdsKey(connectedEnvironmentIds)),
  );

  const nowMs = Date.parse(`${nowMinute}:00.000Z`);
  const taskListsByEnvironment = new Map<EnvironmentId, ScheduledTaskListResult>();
  connectedEnvironmentIds.forEach((environmentId, index) => {
    const result = scheduledTaskResults[index];
    const data = result === undefined ? null : AsyncResult.getOrElse(result, () => null);
    if (data !== null) {
      taskListsByEnvironment.set(environmentId, data);
    }
  });

  return (
    <SidebarMenu>
      {bots.map((bot) => {
        const isExpanded = expandedByProjectKey[bot.group.projectKey] === true;
        const isBotActive = activeProjectKey === bot.group.projectKey;
        const presentation = presentationById.get(bot.environmentId);
        const settings = presentation?.serverConfig?.settings ?? null;
        const connected = presentation?.connection.phase === "connected" && settings !== null;
        const taskList = taskListsByEnvironment.get(bot.environmentId) ?? null;
        const nextRunAt = pickBotNextRunAt(taskList?.tasks, bot.projectId);
        return (
          <SidebarMenuItem key={bot.group.projectKey}>
            <BotCard
              bot={bot}
              connected={connected}
              settings={settings}
              tasksLoaded={connected && taskList !== null}
              nextRunAt={nextRunAt}
              nowMs={nowMs}
              timestampFormat={timestampFormat}
              isActive={isBotActive}
              isExpanded={isExpanded}
              onOpenBot={onOpenBot}
              onToggleBot={onToggleBot}
            />
            {isExpanded ? (
              <div className="mt-1">
                {bot.runThreads.length > 0 ? (
                  <SidebarMenuSub>
                    {bot.runThreads.map((thread) => {
                      const key = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
                      return (
                        <SidebarMenuSubItem key={key}>
                          <SidebarMenuButton
                            size="sm"
                            isActive={activeThreadKey === key}
                            onClick={() => onOpenThread(thread)}
                          >
                            <ThreadStatusDot thread={thread} />
                            <span className="min-w-0 flex-1 truncate">{thread.title}</span>
                          </SidebarMenuButton>
                        </SidebarMenuSubItem>
                      );
                    })}
                  </SidebarMenuSub>
                ) : (
                  <p className="py-1 pl-8 pr-2 text-xs text-sidebar-muted-foreground">
                    <T>No runs yet</T>
                  </p>
                )}
              </div>
            ) : null}
          </SidebarMenuItem>
        );
      })}
      {canCreate ? (
        <SidebarMenuItem>
          <SidebarMenuButton size="sm" onClick={() => openNewBotDialog()}>
            <PlusIcon />
            <T>New bot</T>
          </SidebarMenuButton>
        </SidebarMenuItem>
      ) : null}
    </SidebarMenu>
  );
}

export function BotsSidebarSection<
  TGroup extends ProjectsSidebarGroupInput,
  TThread extends ProjectsSidebarThread,
>({
  bots,
  expandedByProjectKey,
  activeProjectKey,
  activeThreadKey,
  onToggleBot,
  onOpenBot,
  onOpenThread,
}: {
  readonly bots: ReadonlyArray<BotSidebarEntry<TGroup, TThread>>;
  readonly expandedByProjectKey: Readonly<Record<string, boolean>>;
  readonly activeProjectKey: string | null;
  readonly activeThreadKey: string | null;
  readonly onToggleBot: (projectKey: string) => void;
  readonly onOpenBot: (projectKey: string) => void;
  readonly onOpenThread: (thread: TThread) => void;
}) {
  const writableEnvironments = useBotWritableEnvironments();
  const canCreate = writableEnvironments.length > 0;

  return (
    <SidebarGroup>
      {bots.length === 0 ? (
        <div className="flex flex-col items-start gap-2 px-(--sidebar-row-content-inset) py-1.5">
          <p className="text-xs text-sidebar-muted-foreground">
            <T>No bots yet. Create one to run on a schedule or webhook.</T>
          </p>
          {canCreate ? (
            <Button variant="outline" size="xs" onClick={() => openNewBotDialog()}>
              <PlusIcon className="size-3.5" />
              <T>New bot</T>
            </Button>
          ) : null}
        </div>
      ) : (
        <BotsSidebarList
          bots={bots}
          expandedByProjectKey={expandedByProjectKey}
          activeProjectKey={activeProjectKey}
          activeThreadKey={activeThreadKey}
          canCreate={canCreate}
          onToggleBot={onToggleBot}
          onOpenBot={onOpenBot}
          onOpenThread={onOpenThread}
        />
      )}
    </SidebarGroup>
  );
}
