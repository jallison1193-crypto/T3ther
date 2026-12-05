import { resolveBotLimits, type ServerSettings } from "@t3tools/contracts";
import type { TimestampFormat } from "@t3tools/contracts/settings";
import { useGT, useLocale, useMessages } from "gt-react";
import { BotIcon, ChevronDownIcon } from "lucide-react";

import {
  isBotEnvironmentEnabled,
  resolveBotListStatus,
  type BotSidebarEntry,
} from "~/bots/bots.logic";
import { cn } from "~/lib/utils";
import { useEnvironmentQuery } from "~/state/query";
import { serverEnvironment } from "~/state/server";
import { buildBotUsageMeters, formatBotNextRunLabel, type BotUsageMeter } from "./BotCard.logic";
import type { ProjectsSidebarGroupInput, ProjectsSidebarThread } from "./ProjectsSidebar.logic";

function BotMeterRow({ meter }: { readonly meter: BotUsageMeter }) {
  return (
    <span className="flex flex-col gap-1">
      <span
        className={cn(
          "truncate text-2xs tabular-nums",
          meter.atLimit ? "font-medium text-warning-foreground" : "text-sidebar-muted-foreground",
        )}
      >
        {meter.label}
      </span>
      {meter.fraction !== null && meter.percent !== null ? (
        <span
          aria-hidden="true"
          data-bot-meter={meter.kind}
          className="block h-1 w-full overflow-hidden rounded-full bg-sidebar-foreground/12"
        >
          <span
            data-bot-meter-fill=""
            className={cn(
              "block h-full rounded-full",
              meter.fraction > 0 && "min-w-0.5",
              meter.atLimit ? "bg-warning" : "bg-sidebar-foreground/60",
            )}
            style={{ width: `${meter.percent}%` }}
          />
        </span>
      ) : null}
    </span>
  );
}

export function BotCard({
  bot,
  connected,
  settings,
  tasksLoaded,
  nextRunAt,
  nowMs,
  timestampFormat,
  isActive,
  isExpanded,
  onOpenBot,
  onToggleBot,
}: {
  readonly bot: Pick<
    BotSidebarEntry<ProjectsSidebarGroupInput, ProjectsSidebarThread>,
    "environmentId" | "projectId" | "name" | "paused"
  > & {
    readonly group: Pick<ProjectsSidebarGroupInput, "projectKey">;
  };
  readonly connected: boolean;
  readonly settings: Pick<ServerSettings, "botsEnabled" | "projectSettingsOverrides"> | null;
  readonly tasksLoaded: boolean;
  readonly nextRunAt: string | null;
  readonly nowMs: number;
  readonly timestampFormat: TimestampFormat;
  readonly isActive: boolean;
  readonly isExpanded: boolean;
  readonly onOpenBot: (projectKey: string) => void;
  readonly onToggleBot: (projectKey: string) => void;
}) {
  const gt = useGT();
  const locale = useLocale();
  const messages = useMessages();
  const usageQuery = useEnvironmentQuery(
    connected
      ? serverEnvironment.botUsage({
          environmentId: bot.environmentId,
          input: { projectId: bot.projectId },
        })
      : null,
    messages,
  );

  const botsEnabled = settings === null ? true : isBotEnvironmentEnabled(settings);
  const savedLimits = resolveBotLimits(
    settings?.projectSettingsOverrides[bot.projectId]?.bot ??
      (usageQuery.data ? { limits: usageQuery.data.limits } : undefined),
  );
  const status = resolveBotListStatus(
    {
      botsEnabled,
      paused: bot.paused,
      blockedByPolicy: usageQuery.data?.blockedByPolicy,
      blockedReasonCode: usageQuery.data?.blockedReasonCode,
    },
    messages,
  );
  const nextRunLabel = formatBotNextRunLabel({
    paused: bot.paused,
    tasksLoaded,
    nextRunAt,
    nowMs,
    timestampFormat,
    locale,
    resolve: messages,
  });
  const meters = buildBotUsageMeters(usageQuery.data?.usage, savedLimits, messages);

  return (
    <div
      data-bot-card=""
      data-active={isActive ? "true" : undefined}
      className={cn(
        "relative rounded-(--control-radius) border transition-colors",
        isActive
          ? "border-foreground/20 bg-sidebar-row-selected"
          : "border-sidebar-border bg-card hover:bg-sidebar-row-hover",
      )}
    >
      <button
        type="button"
        onClick={() => onOpenBot(bot.group.projectKey)}
        className="flex w-full cursor-pointer flex-col gap-1.5 rounded-(--control-radius) px-2.5 py-2 text-left outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <span className="flex w-full items-start gap-2 pr-6">
          <BotIcon aria-hidden className="mt-0.5 size-4 shrink-0 text-sidebar-muted-foreground" />
          <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <span className="min-w-20 flex-1 truncate text-sm font-medium text-sidebar-foreground">
              {bot.name}
            </span>
            <span
              data-bot-status={status.kind}
              className={cn(
                "text-2xs font-medium",
                status.kind === "blocked"
                  ? "basis-full text-warning-foreground"
                  : "max-w-full truncate",
                status.kind === "active" && "text-success-foreground",
                status.kind === "paused" && "text-sidebar-muted-foreground",
              )}
            >
              {status.label}
            </span>
          </span>
        </span>
        {nextRunLabel !== null ? (
          <span className="block truncate text-xs text-sidebar-muted-foreground">
            {nextRunLabel}
          </span>
        ) : null}
        {meters !== null ? (
          <span className="flex flex-col gap-1.5 pt-0.5">
            <BotMeterRow meter={meters.runs} />
            <BotMeterRow meter={meters.tokens} />
          </span>
        ) : null}
      </button>
      <button
        type="button"
        aria-expanded={isExpanded}
        aria-label={
          isExpanded ? gt`Collapse ${{ name: bot.name }}` : gt`Expand ${{ name: bot.name }}`
        }
        onClick={() => onToggleBot(bot.group.projectKey)}
        className="absolute top-1.5 right-1.5 flex size-6 cursor-pointer items-center justify-center rounded-(--control-radius) text-sidebar-muted-foreground outline-none hover:bg-accent hover:text-sidebar-foreground focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
      >
        <ChevronDownIcon
          aria-hidden
          className={cn("size-3.5 transition-transform", !isExpanded && "-rotate-90")}
        />
      </button>
    </div>
  );
}
