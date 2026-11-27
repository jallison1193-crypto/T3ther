import * as Context from "effect/Context";
import type {
  OrchestrationV2ExecutionNode,
  OrchestrationV2ProviderRef,
  OrchestrationV2TurnItem,
  ProjectId,
} from "@t3tools/contracts";

import {
  type BotActionClassification,
  type BotActionRequest,
  classifyBotAction,
  isShellToolName,
} from "./botActionPolicy.ts";
import type { BotAllowRuleTargetInput } from "./botAllowRuleTarget.ts";

export const BackgroundBotApprovalDecline = Context.Reference<ProjectId | undefined>(
  "t3/bots/BackgroundBotApprovalDecline",
  { defaultValue: () => undefined },
);

export type ApprovalTurnItem = Extract<
  OrchestrationV2TurnItem,
  { readonly type: "approval_request" }
>;

type ActionTurnItem = Extract<
  OrchestrationV2TurnItem,
  { readonly type: "dynamic_tool" | "web_search" | "command_execution" | "file_change" }
>;

export interface ResolvedBotApprovalContext {
  readonly action: BotActionRequest;
  readonly toolInput?: unknown;
  readonly associatedTool?: Extract<ActionTurnItem, { type: "dynamic_tool" }>;
  readonly targetInput: BotAllowRuleTargetInput | null;
  readonly ambiguous: boolean;
  readonly uncertain: boolean;
  readonly candidateActions: ReadonlyArray<BotActionRequest>;
}

const PROXY_TOOL_NAMES: ReadonlySet<string> = new Set([
  "use_tool",
  "call_mcp_tool",
  "mcp_tool",
  "invoke_tool",
]);

const STRUCTURED_COMMAND_KEYS: ReadonlySet<string> = new Set(["command", "cmd", "CommandLine"]);

const OTHER_SHELL_PAYLOAD_KEYS: ReadonlySet<string> = new Set([
  "command",
  "cmd",
  "commandline",
  "command_line",
  "script",
  "code",
  "argv",
  "args",
  "arguments",
  "shell_command",
  "shellcommand",
  "shell",
  "interpreter",
  "executable",
  "shellpath",
  "shellarguments",
  "env",
  "environment",
  "input",
]);

export function isApprovalRuntimeRequestKind(kind: string): boolean {
  return (
    kind === "command" ||
    kind === "file-read" ||
    kind === "file-change" ||
    kind === "mcp-elicitation" ||
    kind === "permission"
  );
}

export function botApprovalActionFilter(approvalItem: ApprovalTurnItem) {
  return {
    ...(approvalItem.runId === null ? {} : { turnItemRunId: approvalItem.runId }),
    turnItemTypes: ["dynamic_tool", "web_search", "command_execution", "file_change"] as const,
  };
}

function isActionTurnItem(item: OrchestrationV2TurnItem): item is ActionTurnItem {
  return (
    item.type === "dynamic_tool" ||
    item.type === "web_search" ||
    item.type === "command_execution" ||
    item.type === "file_change"
  );
}

function sameNativeItemRef(
  left: OrchestrationV2ProviderRef | null,
  right: OrchestrationV2ProviderRef | null,
): boolean {
  return (
    left !== null &&
    right !== null &&
    left.driver === right.driver &&
    left.nativeId === right.nativeId
  );
}

function findAssociatedActionItems(input: {
  readonly approvalItem: ApprovalTurnItem;
  readonly approvalNode: OrchestrationV2ExecutionNode | undefined;
  readonly turnItems: ReadonlyArray<OrchestrationV2TurnItem>;
}): ReadonlyArray<ActionTurnItem> {
  const scoped = input.turnItems.filter((candidate): candidate is ActionTurnItem => {
    if (!isActionTurnItem(candidate) || candidate.id === input.approvalItem.id) return false;
    if (input.approvalItem.runId !== null && candidate.runId !== input.approvalItem.runId) {
      return false;
    }
    if (
      (input.approvalItem.providerThreadId !== null &&
        candidate.providerThreadId !== input.approvalItem.providerThreadId) ||
      (input.approvalItem.providerTurnId !== null &&
        candidate.providerTurnId !== input.approvalItem.providerTurnId)
    ) {
      return false;
    }
    return true;
  });

  const approvalRef = input.approvalItem.nativeItemRef;
  const hasDedicatedParentNode =
    input.approvalNode?.parentNodeId != null &&
    input.approvalNode.parentNodeId !== input.approvalNode.rootNodeId;

  if (approvalRef !== null) {
    const byNativeRef = scoped.filter((candidate) =>
      sameNativeItemRef(candidate.nativeItemRef, approvalRef),
    );
    if (byNativeRef.length > 0) return byNativeRef;
    // Never attach a sibling that carries a different native item id.
    if (hasDedicatedParentNode) {
      return scoped.filter(
        (candidate) =>
          candidate.nodeId === input.approvalNode?.parentNodeId && candidate.nativeItemRef === null,
      );
    }
    return [];
  }

  if (hasDedicatedParentNode) {
    return scoped.filter((candidate) => candidate.nodeId === input.approvalNode?.parentNodeId);
  }
  return [];
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseInputRecord(value: unknown): {
  readonly record: Readonly<Record<string, unknown>> | undefined;
  readonly opaque: boolean;
} {
  if (value === undefined || value === null) return { record: undefined, opaque: false };
  if (isRecord(value)) return { record: value, opaque: false };
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed.length === 0) return { record: undefined, opaque: false };
    try {
      const parsed: unknown = JSON.parse(trimmed);
      if (isRecord(parsed)) return { record: parsed, opaque: false };
    } catch {
      return { record: undefined, opaque: true };
    }
  }
  return { record: undefined, opaque: true };
}

function unwrapProxyToolCall(
  rawToolName: string,
  toolInput: unknown,
): {
  readonly toolName: string;
  readonly toolInput: unknown;
  readonly uncertain: boolean;
} {
  const trimmed = rawToolName.trim();
  if (!PROXY_TOOL_NAMES.has(trimmed.toLowerCase())) {
    return { toolName: trimmed, toolInput, uncertain: false };
  }
  const parsed = parseInputRecord(toolInput);
  if (parsed.opaque || parsed.record === undefined) {
    return { toolName: trimmed, toolInput, uncertain: true };
  }
  const record = parsed.record;
  const serverName = typeof record.ServerName === "string" ? record.ServerName.trim() : "";
  const innerToolName = typeof record.ToolName === "string" ? record.ToolName.trim() : "";
  const grokToolName = typeof record.tool_name === "string" ? record.tool_name.trim() : "";
  if ((serverName.length > 0 || innerToolName.length > 0) && grokToolName.length > 0) {
    return { toolName: trimmed, toolInput, uncertain: true };
  }
  if (serverName.length > 0 && innerToolName.length > 0) {
    return {
      toolName: `mcp__${serverName}__${innerToolName}`,
      toolInput: record.Arguments,
      uncertain: false,
    };
  }
  if (grokToolName.length > 0 && !(record.args !== undefined && record.arguments !== undefined)) {
    return {
      toolName: grokToolName,
      toolInput: record.args ?? record.arguments,
      uncertain: false,
    };
  }
  return { toolName: trimmed, toolInput, uncertain: true };
}

function extractStructuredShellCommands(toolInput: unknown) {
  const { record } = parseInputRecord(toolInput);
  if (record === undefined) return { commands: [], uncertain: true };
  const commands = new Set<string>();
  let uncertain = false;
  for (const [key, value] of Object.entries(record)) {
    if (STRUCTURED_COMMAND_KEYS.has(key)) {
      if (typeof value === "string" && value.trim().length > 0) {
        commands.add(value.trim());
      } else {
        uncertain = true;
      }
    } else if (value != null && OTHER_SHELL_PAYLOAD_KEYS.has(key.toLowerCase())) {
      uncertain = true;
    }
  }
  return { commands: [...commands], uncertain: uncertain || commands.size !== 1 };
}

interface InspectedActionItem {
  readonly actionToolName?: string;
  readonly rawToolName?: string;
  readonly toolInput?: unknown;
  readonly command?: string;
  readonly candidateCommands?: ReadonlyArray<string>;
  readonly fileChanges?: BotActionRequest["fileChanges"];
  readonly uncertain: boolean;
  readonly allowSessionCwdForRelativeDelete: boolean;
}

function inspectActionTurnItem(item: ActionTurnItem): InspectedActionItem {
  if (item.type === "dynamic_tool") {
    const rawToolName = item.toolName?.trim();
    if (!rawToolName) {
      return { toolInput: item.input, uncertain: true, allowSessionCwdForRelativeDelete: false };
    }
    const unwrapped = unwrapProxyToolCall(rawToolName, item.input);
    if (unwrapped.uncertain) {
      return {
        actionToolName: rawToolName,
        rawToolName,
        toolInput: item.input,
        uncertain: true,
        allowSessionCwdForRelativeDelete: false,
      };
    }
    if (isShellToolName(unwrapped.toolName)) {
      const { commands, uncertain } = extractStructuredShellCommands(unwrapped.toolInput);
      const command = uncertain ? undefined : commands[0];
      return {
        actionToolName: unwrapped.toolName,
        rawToolName,
        toolInput: item.input,
        ...(command === undefined ? { candidateCommands: commands } : { command }),
        uncertain,
        allowSessionCwdForRelativeDelete: false,
      };
    }
    return {
      actionToolName: unwrapped.toolName,
      rawToolName,
      toolInput: item.input,
      uncertain: parseInputRecord(unwrapped.toolInput).record === undefined,
      allowSessionCwdForRelativeDelete: false,
    };
  }
  if (item.type === "web_search") {
    const title = item.title?.trim();
    return {
      ...(title ? { actionToolName: title, rawToolName: title } : {}),
      uncertain: false,
      allowSessionCwdForRelativeDelete: false,
    };
  }
  if (item.type === "command_execution") {
    const command = item.input.trim();
    return {
      ...(command.length > 0 ? { command } : {}),
      uncertain: command.length === 0 || command.startsWith("{") || command.startsWith("["),
      allowSessionCwdForRelativeDelete: false,
    };
  }
  return {
    ...(item.changes === undefined ? {} : { fileChanges: item.changes }),
    uncertain: false,
    allowSessionCwdForRelativeDelete: true,
  };
}

function buildCandidateActions(base: BotActionRequest, details: InspectedActionItem) {
  const action = buildActionRequest(base, details);
  return [action, ...(details.candidateCommands ?? []).map((command) => ({ ...action, command }))];
}

function baseActionFromApprovalItem(approvalItem: ApprovalTurnItem): BotActionRequest {
  return {
    kind: approvalItem.requestKind,
    prompt: approvalItem.prompt,
    appName: approvalItem.appName,
  };
}

function buildActionRequest(
  baseAction: BotActionRequest,
  details: InspectedActionItem,
): BotActionRequest {
  return {
    ...baseAction,
    ...(details.actionToolName === undefined ? {} : { toolName: details.actionToolName }),
    ...(details.command === undefined ? {} : { command: details.command }),
    ...(details.fileChanges === undefined ? {} : { fileChanges: details.fileChanges }),
  };
}

/**
 * Resolve the single unambiguous action item associated with a pending approval request.
 * Never borrows unrelated sibling tools, never trusts arbitrary tool cwd keys, and never
 * infers shell relative-delete cwd from a session's initial cwd when effective cwd can differ.
 */
export function resolveBotApprovalContext(input: {
  readonly approvalItem: ApprovalTurnItem;
  readonly approvalNode: OrchestrationV2ExecutionNode | undefined;
  readonly turnItems: ReadonlyArray<OrchestrationV2TurnItem>;
  readonly botFolder?: string | null | undefined;
  readonly sessionCwd?: string | null | undefined;
}): ResolvedBotApprovalContext {
  const associated = findAssociatedActionItems({
    approvalItem: input.approvalItem,
    approvalNode: input.approvalNode,
    turnItems: input.turnItems,
  });
  const baseAction = baseActionFromApprovalItem(input.approvalItem);

  if (associated.length === 0) {
    return {
      action: baseAction,
      targetInput: {
        ...baseAction,
        ...(input.botFolder === undefined ? {} : { botFolder: input.botFolder }),
      },
      ambiguous: false,
      uncertain: false,
      candidateActions: [baseAction],
    };
  }

  if (associated.length > 1) {
    const inspected = associated.map(inspectActionTurnItem);
    const candidateActions = inspected.flatMap((details) =>
      buildCandidateActions(baseAction, details),
    );
    return {
      action: baseAction,
      targetInput: null,
      ambiguous: true,
      uncertain: true,
      candidateActions,
    };
  }

  const single = associated[0]!;
  const details = inspectActionTurnItem(single);
  const action = buildActionRequest(baseAction, details);
  const targetCwd = details.allowSessionCwdForRelativeDelete
    ? (input.sessionCwd ?? undefined)
    : undefined;

  return {
    action,
    ...(single.type === "dynamic_tool" ? { associatedTool: single } : {}),
    ...(details.toolInput === undefined ? {} : { toolInput: details.toolInput }),
    targetInput: details.uncertain
      ? null
      : {
          ...baseAction,
          ...(details.rawToolName === undefined ? {} : { toolName: details.rawToolName }),
          ...(details.command === undefined ? {} : { command: details.command }),
          ...(details.fileChanges === undefined ? {} : { fileChanges: details.fileChanges }),
          ...(details.toolInput === undefined ? {} : { toolInput: details.toolInput }),
          ...(input.botFolder === undefined ? {} : { botFolder: input.botFolder }),
          ...(targetCwd === undefined ? {} : { cwd: targetCwd }),
        },
    ambiguous: false,
    uncertain: details.uncertain,
    candidateActions: buildCandidateActions(baseAction, details),
  };
}

const HELD_CATEGORY_RANK = {
  unknown: 1,
  send: 2,
  delete: 3,
  "agent-settings": 4,
  pay: 5,
} as const;

function classificationRank(classification: BotActionClassification): number {
  if (classification.decision === "block") return 5;
  if (classification.decision === "ask") return HELD_CATEGORY_RANK[classification.category];
  return 0;
}

export function classifyResolvedBotApprovalContext(
  context: ResolvedBotApprovalContext,
): BotActionClassification {
  if (!context.ambiguous && !context.uncertain) return classifyBotAction(context.action);
  let strictest: BotActionClassification = { decision: "ask", category: "unknown" };
  for (const candidate of context.candidateActions) {
    const classified = classifyBotAction(candidate);
    if (classificationRank(classified) > classificationRank(strictest)) {
      strictest = classified;
    }
  }
  return strictest;
}
