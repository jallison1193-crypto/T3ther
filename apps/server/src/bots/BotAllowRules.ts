import {
  type BotAllowRule,
  BotAllowRuleId,
  type BotAllowRuleTarget,
  type CommandId,
  type OrchestrationV2AppThread,
  type OrchestrationV2ExecutionNode,
  type OrchestrationV2ProviderSession,
  type OrchestrationV2RuntimeRequest,
  type OrchestrationV2TurnItem,
  type ProjectId,
  type ProjectSettingsOverrides,
  type ProviderApprovalOption,
  type ServerSettings,
  ServerSettingsError,
  type ThreadId,
  botAllowRuleTargetKey,
  botAllowRuleTargetsEqual,
  formatBotAllowRuleOptionLabel,
  isBotProject,
  matchesBotAllowRuleTarget,
  resolveBotAllowRules,
} from "@t3tools/contracts";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ServerSettingsService from "../serverSettings.ts";
import { BOT_HELD_APPROVAL_OPTIONS } from "./botActionPolicy.ts";
import { deriveBotAllowRuleTarget } from "./botAllowRuleTarget.ts";
import {
  botApprovalActionFilter,
  classifyResolvedBotApprovalContext,
  isApprovalRuntimeRequestKind,
  resolveBotApprovalContext,
} from "./botApprovalContext.ts";

export const BotRuleApproval = Context.Reference<
  | {
      readonly projectId: ProjectId;
      readonly ruleId: BotAllowRuleId;
      readonly target: BotAllowRuleTarget;
    }
  | undefined
>("t3/bots/BotRuleApproval", { defaultValue: () => undefined });

export class BotAllowRuleAuthorizationError extends Schema.TaggedError<BotAllowRuleAuthorizationError>()(
  "BotAllowRuleAuthorizationError",
  {
    reason: Schema.Literals([
      "bots-disabled",
      "ineligible-request",
      "not-offered",
      "target-changed",
      "not-a-bot",
      "session-not-supported",
    ]),
  },
) {
  override get message(): string {
    switch (this.reason) {
      case "bots-disabled":
        return "Bots are turned off in Settings.";
      case "ineligible-request":
        return "This request cannot be remembered as a bot rule.";
      case "not-offered":
        return "Always allow is not available for this bot approval.";
      case "target-changed":
        return "This approval target changed or can no longer be remembered.";
      case "not-a-bot":
        return "That project is not a bot.";
      case "session-not-supported":
        return "Bots do not support session-wide approvals.";
    }
  }
}

export function botHeldApprovalOptionsForTarget(
  target: BotAllowRuleTarget | null,
): ReadonlyArray<ProviderApprovalOption> {
  if (target === null) return [...BOT_HELD_APPROVAL_OPTIONS];
  return [
    ...BOT_HELD_APPROVAL_OPTIONS,
    {
      decision: "acceptAlways",
      label: formatBotAllowRuleOptionLabel(target),
    },
  ];
}

export function approvalOptionsEqual(
  left: ReadonlyArray<ProviderApprovalOption> | undefined,
  right: ReadonlyArray<ProviderApprovalOption>,
): boolean {
  if (left === undefined || left.length !== right.length) return false;
  return left.every(
    (option, index) =>
      option.decision === right[index]?.decision &&
      option.label === right[index]?.label &&
      option.warning === right[index]?.warning,
  );
}

/** Prefer an exact target match over a broader `any`-recipient rule when both exist. */
export function findMatchingBotAllowRule(
  rules: ReadonlyArray<BotAllowRule>,
  candidateTarget: BotAllowRuleTarget,
): BotAllowRule | undefined {
  const exact = rules.find((rule) => botAllowRuleTargetsEqual(rule.target, candidateTarget));
  if (exact !== undefined) return exact;
  return rules.find((rule) => matchesBotAllowRuleTarget(rule.target, candidateTarget));
}

function withBotAllowRules(
  overrides: Readonly<Record<string, ProjectSettingsOverrides>>,
  projectId: ProjectId,
  rules: ReadonlyArray<BotAllowRule>,
  metadata: Pick<
    NonNullable<ProjectSettingsOverrides["bot"]>,
    "allowRuleGeneration" | "allowRuleRevocations"
  > = {},
): Record<string, ProjectSettingsOverrides> {
  const existing = overrides[projectId];
  if (existing?.bot === undefined) return { ...overrides };
  const { allowRules: _prev, ...restBot } = existing.bot;
  const nextBot = {
    ...restBot,
    ...(rules.length > 0 ? { allowRules: rules } : {}),
    ...metadata,
  };
  return {
    ...overrides,
    [projectId]: {
      ...existing,
      bot: nextBot,
    },
  };
}

function grantBotAllowRuleInOverrides(
  overrides: Readonly<Record<string, ProjectSettingsOverrides>>,
  input: {
    readonly projectId: ProjectId;
    readonly target: BotAllowRuleTarget;
    readonly id: BotAllowRuleId;
    readonly nowIso: string;
  },
): {
  readonly overrides: Record<string, ProjectSettingsOverrides> | undefined;
  readonly rule: BotAllowRule | undefined;
  readonly created: boolean;
} {
  const existingOverride = overrides[input.projectId];
  if (existingOverride?.bot === undefined) {
    return { overrides: undefined, rule: undefined, created: false };
  }
  const rules = resolveBotAllowRules(existingOverride.bot);
  const key = botAllowRuleTargetKey(input.target);
  const existingRule = rules.find(
    (rule) => rule.id === input.id || botAllowRuleTargetKey(rule.target) === key,
  );
  if (existingRule !== undefined) {
    return { overrides: undefined, rule: existingRule, created: false };
  }
  const createdRule: BotAllowRule = {
    id: input.id,
    target: input.target,
    createdAt: input.nowIso,
  };
  return {
    overrides: withBotAllowRules(overrides, input.projectId, [...rules, createdRule]),
    rule: createdRule,
    created: true,
  };
}

export function recordBotAllowRuleUseInOverrides(
  overrides: Readonly<Record<string, ProjectSettingsOverrides>>,
  input: {
    readonly projectId: ProjectId;
    readonly ruleId: BotAllowRuleId;
    readonly usedAtIso: string;
  },
): Record<string, ProjectSettingsOverrides> | undefined {
  const existingOverride = overrides[input.projectId];
  if (existingOverride?.bot === undefined) return undefined;
  const rules = resolveBotAllowRules(existingOverride.bot);
  const index = rules.findIndex((rule) => rule.id === input.ruleId);
  // Revoked or missing rules must never be resurrected by an in-flight last-used update.
  if (index === -1) return undefined;
  const targetRule = rules[index]!;
  if (
    targetRule.lastUsedAt !== undefined &&
    Date.parse(targetRule.lastUsedAt) >= Date.parse(input.usedAtIso)
  ) {
    return undefined;
  }
  const updatedRule: BotAllowRule = {
    ...targetRule,
    lastUsedAt: input.usedAtIso,
  };
  const nextRules = rules.with(index, updatedRule);
  return withBotAllowRules(overrides, input.projectId, nextRules);
}

function removeBotAllowRuleInOverrides(
  overrides: Readonly<Record<string, ProjectSettingsOverrides>>,
  input: {
    readonly projectId: ProjectId;
    readonly ruleId: BotAllowRuleId;
  },
): {
  readonly overrides: Record<string, ProjectSettingsOverrides> | undefined;
  readonly removed: boolean;
} {
  const existingOverride = overrides[input.projectId];
  if (existingOverride?.bot === undefined) {
    return { overrides: undefined, removed: false };
  }
  const rules = resolveBotAllowRules(existingOverride.bot);
  const removed = rules.find((rule) => rule.id === input.ruleId);
  if (removed === undefined) return { overrides: undefined, removed: false };
  const targetKey = botAllowRuleTargetKey(removed.target);
  const revocations = existingOverride.bot.allowRuleRevocations;
  return {
    overrides: withBotAllowRules(
      overrides,
      input.projectId,
      rules.filter((rule) => rule.id !== input.ruleId),
      {
        allowRuleRevocations: { ...revocations, [targetKey]: (revocations?.[targetKey] ?? 0) + 1 },
      },
    ),
    removed: true,
  };
}

function clearBotAllowRulesInOverrides(
  overrides: Readonly<Record<string, ProjectSettingsOverrides>>,
  projectId?: ProjectId,
): {
  readonly overrides: Record<string, ProjectSettingsOverrides> | undefined;
  readonly removedCount: number;
} {
  let removedCount = 0;
  let nextOverrides: Record<string, ProjectSettingsOverrides> | undefined;
  for (const [id, entry] of Object.entries(overrides)) {
    if (entry.bot === undefined || (projectId !== undefined && projectId !== id)) continue;
    const { allowRules, allowRuleRevocations: _revocations, ...restBot } = entry.bot;
    removedCount += allowRules?.length ?? 0;
    nextOverrides ??= { ...overrides };
    nextOverrides[id] = {
      ...entry,
      bot: { ...restBot, allowRuleGeneration: (restBot.allowRuleGeneration ?? 0) + 1 },
    };
  }
  return { overrides: nextOverrides, removedCount };
}

function requireUpdateBotAllowRules(
  serverSettings: ServerSettingsService.ServerSettingsService["Service"],
): Effect.Effect<
  NonNullable<ServerSettingsService.ServerSettingsService["Service"]["updateBotAllowRules"]>,
  ServerSettingsError
> {
  if (serverSettings.updateBotAllowRules === undefined) {
    return Effect.fail(
      new ServerSettingsError({
        settingsPath: "<memory>",
        operation: "write-file",
        cause: new Error(
          "ServerSettingsService does not support serialized bot allow rule updates.",
        ),
      }),
    );
  }
  return Effect.succeed(serverSettings.updateBotAllowRules);
}

export const listBotAllowRules = Effect.fn("BotAllowRules.list")(function* (projectId: ProjectId) {
  const serverSettings = yield* ServerSettingsService.ServerSettingsService;
  const settings = yield* serverSettings.getSettings;
  return resolveBotAllowRules(settings.projectSettingsOverrides[projectId]?.bot);
});

const persistBotAllowRuleGrant = Effect.fn("BotAllowRules.persistGrant")(function* (input: {
  readonly projectId: ProjectId;
  readonly target: BotAllowRuleTarget;
  readonly id: BotAllowRuleId;
  readonly createdAt?: DateTime.Utc;
}): Effect.fn.Return<
  { readonly rule: BotAllowRule; readonly created: boolean },
  ServerSettingsError | BotAllowRuleAuthorizationError,
  ServerSettingsService.ServerSettingsService
> {
  const serverSettings = yield* ServerSettingsService.ServerSettingsService;
  const updateBotAllowRules = yield* requireUpdateBotAllowRules(serverSettings);
  const now = input.createdAt ?? (yield* DateTime.now);
  const nowIso = DateTime.formatIso(now);

  let result: { readonly rule: BotAllowRule | undefined; readonly created: boolean } = {
    rule: undefined,
    created: false,
  };
  yield* updateBotAllowRules((overrides) => {
    const granted = grantBotAllowRuleInOverrides(overrides, {
      projectId: input.projectId,
      target: input.target,
      id: input.id,
      nowIso,
    });
    result = { rule: granted.rule, created: granted.created };
    return granted.overrides;
  });

  if (result.rule === undefined) {
    return yield* new BotAllowRuleAuthorizationError({ reason: "not-a-bot" });
  }
  return { rule: result.rule, created: result.created };
});

export const grantBotAllowRule = Effect.fn("BotAllowRules.grant")(function* (input: {
  readonly projectId: ProjectId;
  readonly target: BotAllowRuleTarget;
  readonly id?: BotAllowRuleId;
  readonly createdAt?: DateTime.Utc;
}): Effect.fn.Return<
  { readonly rule: BotAllowRule; readonly created: boolean },
  ServerSettingsError | BotAllowRuleAuthorizationError,
  ServerSettingsService.ServerSettingsService | SecureRandom.SecureRandom
> {
  const ruleId =
    input.id !== undefined
      ? input.id
      : BotAllowRuleId.make(yield* (yield* SecureRandom.SecureRandom).uuidV4());
  return yield* persistBotAllowRuleGrant({
    projectId: input.projectId,
    target: input.target,
    id: ruleId,
    ...(input.createdAt === undefined ? {} : { createdAt: input.createdAt }),
  });
});

export const executeBotAllowRuleGrantEffect = Effect.fn("BotAllowRules.executeGrantEffect")(
  function* (input: {
    readonly projectId: ProjectId;
    readonly target: BotAllowRuleTarget;
    readonly ruleId: BotAllowRuleId;
    readonly createdAt: DateTime.Utc;
    readonly generation: number;
    readonly targetRevocations: number;
  }): Effect.fn.Return<void, ServerSettingsError, ServerSettingsService.ServerSettingsService> {
    const settings = yield* ServerSettingsService.ServerSettingsService;
    const update = yield* requireUpdateBotAllowRules(settings);
    yield* update((overrides, current) => {
      const bot = overrides[input.projectId]?.bot;
      // A clear or removal invalidates queued grants, including retries after a successful write.
      const targetKey = botAllowRuleTargetKey(input.target);
      if (
        !current.botsEnabled ||
        bot === undefined ||
        (bot.allowRuleGeneration ?? 0) !== input.generation ||
        (bot.allowRuleRevocations?.[targetKey] ?? 0) !== input.targetRevocations
      ) {
        return undefined;
      }
      return grantBotAllowRuleInOverrides(overrides, {
        projectId: input.projectId,
        target: input.target,
        id: input.ruleId,
        nowIso: DateTime.formatIso(input.createdAt),
      }).overrides;
    });
  },
);

export const recordBotAllowRuleUsed = Effect.fn("BotAllowRules.recordUsed")(function* (input: {
  readonly projectId: ProjectId;
  readonly ruleId: BotAllowRuleId;
  readonly usedAt?: DateTime.Utc;
}): Effect.fn.Return<void, ServerSettingsError, ServerSettingsService.ServerSettingsService> {
  const serverSettings = yield* ServerSettingsService.ServerSettingsService;
  const updateBotAllowRules = yield* requireUpdateBotAllowRules(serverSettings);
  const usedAt = input.usedAt ?? (yield* DateTime.now);
  const usedAtIso = DateTime.formatIso(usedAt);
  yield* updateBotAllowRules((overrides) =>
    recordBotAllowRuleUseInOverrides(overrides, {
      projectId: input.projectId,
      ruleId: input.ruleId,
      usedAtIso,
    }),
  );
});

export const removeBotAllowRule = Effect.fn("BotAllowRules.remove")(function* (input: {
  readonly projectId: ProjectId;
  readonly ruleId: BotAllowRuleId;
}): Effect.fn.Return<
  { readonly removed: boolean },
  ServerSettingsError,
  ServerSettingsService.ServerSettingsService
> {
  const serverSettings = yield* ServerSettingsService.ServerSettingsService;
  const updateBotAllowRules = yield* requireUpdateBotAllowRules(serverSettings);
  let removed = false;
  yield* updateBotAllowRules((overrides) => {
    const next = removeBotAllowRuleInOverrides(overrides, input);
    removed = next.removed;
    return next.overrides;
  });
  return { removed };
});

export const clearBotAllowRules = Effect.fn("BotAllowRules.clear")(function* (input?: {
  readonly projectId?: ProjectId | undefined;
}): Effect.fn.Return<
  { readonly removedCount: number },
  ServerSettingsError,
  ServerSettingsService.ServerSettingsService
> {
  const serverSettings = yield* ServerSettingsService.ServerSettingsService;
  const updateBotAllowRules = yield* requireUpdateBotAllowRules(serverSettings);
  let removedCount = 0;
  yield* updateBotAllowRules((overrides) => {
    const next = clearBotAllowRulesInOverrides(overrides, input?.projectId);
    removedCount = next.removedCount;
    return next.overrides;
  });
  return { removedCount };
});

const authorizeBotAllowAlwaysResponse = Effect.fn("BotAllowRules.authorizeAllowAlways")(
  function* (input: {
    readonly settings: ServerSettings;
    readonly thread: OrchestrationV2AppThread;
    readonly runtimeRequest: OrchestrationV2RuntimeRequest;
    readonly approvalNode: OrchestrationV2ExecutionNode | undefined;
    readonly approvalItem: OrchestrationV2TurnItem | undefined;
    readonly session: OrchestrationV2ProviderSession | undefined;
    readonly turnItems: ReadonlyArray<OrchestrationV2TurnItem>;
    readonly botFolder: string | undefined;
  }): Effect.fn.Return<
    BotAllowRuleTarget,
    BotAllowRuleAuthorizationError,
    FileSystem.FileSystem | Path.Path
  > {
    if (!input.settings.botsEnabled) {
      return yield* new BotAllowRuleAuthorizationError({ reason: "bots-disabled" });
    }
    if (!isBotProject(input.settings, input.thread.projectId)) {
      return yield* new BotAllowRuleAuthorizationError({ reason: "not-a-bot" });
    }
    if (
      input.runtimeRequest.status !== "pending" ||
      input.runtimeRequest.responseCapability.type !== "live" ||
      !isApprovalRuntimeRequestKind(input.runtimeRequest.kind)
    ) {
      return yield* new BotAllowRuleAuthorizationError({ reason: "ineligible-request" });
    }
    if (
      input.approvalNode !== undefined &&
      (input.approvalNode.id !== input.runtimeRequest.nodeId ||
        input.approvalNode.runtimeRequestId !== input.runtimeRequest.id)
    ) {
      return yield* new BotAllowRuleAuthorizationError({ reason: "ineligible-request" });
    }
    const item = input.approvalItem;
    if (
      item === undefined ||
      item.type !== "approval_request" ||
      item.status !== "waiting" ||
      item.requestId !== input.runtimeRequest.id ||
      item.requestKind !== input.runtimeRequest.kind ||
      item.nodeId !== input.runtimeRequest.nodeId ||
      item.botAllowRuleId !== undefined ||
      item.botAllowRuleTarget === undefined
    ) {
      return yield* new BotAllowRuleAuthorizationError({ reason: "not-offered" });
    }
    const expectedOptions = botHeldApprovalOptionsForTarget(item.botAllowRuleTarget);
    if (!approvalOptionsEqual(item.options, expectedOptions)) {
      return yield* new BotAllowRuleAuthorizationError({ reason: "not-offered" });
    }
    if (input.botFolder === undefined) {
      return yield* new BotAllowRuleAuthorizationError({ reason: "target-changed" });
    }

    const approvalContext = resolveBotApprovalContext({
      approvalItem: item,
      approvalNode: input.approvalNode,
      turnItems: input.turnItems,
      botFolder: input.botFolder,
      sessionCwd: input.session?.cwd,
    });
    if (
      approvalContext.ambiguous ||
      approvalContext.uncertain ||
      approvalContext.targetInput === null
    ) {
      return yield* new BotAllowRuleAuthorizationError({ reason: "target-changed" });
    }

    const classification = classifyResolvedBotApprovalContext(approvalContext);
    if (
      classification.decision !== "ask" ||
      (classification.category !== "send" && classification.category !== "delete")
    ) {
      return yield* new BotAllowRuleAuthorizationError({ reason: "target-changed" });
    }

    const rederived = yield* deriveBotAllowRuleTarget(approvalContext.targetInput);
    if (rederived === null || !botAllowRuleTargetsEqual(item.botAllowRuleTarget, rederived)) {
      return yield* new BotAllowRuleAuthorizationError({ reason: "target-changed" });
    }
    return rederived;
  },
);

export const prepareBotRuntimeRequestResponse = Effect.fn("BotAllowRules.prepareResponse")(
  function* (input: {
    readonly commandId: CommandId;
    readonly threadId: ThreadId;
    readonly decision: "acceptForSession" | "acceptAlways";
    readonly runtimeRequest: OrchestrationV2RuntimeRequest;
    readonly approvalNode: OrchestrationV2ExecutionNode | undefined;
    readonly approvalItem: OrchestrationV2TurnItem | undefined;
    readonly providerSession: OrchestrationV2ProviderSession | undefined;
  }): Effect.fn.Return<
    {
      readonly providerDecision: "accept" | "acceptForSession" | "acceptAlways";
      readonly grant?: {
        readonly projectId: ProjectId;
        readonly target: BotAllowRuleTarget;
        readonly ruleId: BotAllowRuleId;
        readonly generation: number;
        readonly targetRevocations: number;
      };
    },
    | BotAllowRuleAuthorizationError
    | ProjectionStore.ProjectionStoreV2Error
    | ProjectStore.ProjectStoreV2Error
    | ServerSettingsError,
    | ProjectionStore.ProjectionStoreV2
    | ProjectStore.ProjectStoreV2
    | ServerSettingsService.ServerSettingsService
    | FileSystem.FileSystem
    | Path.Path
  > {
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const projects = yield* ProjectStore.ProjectStoreV2;
    const serverSettings = yield* ServerSettingsService.ServerSettingsService;

    const thread = yield* projections.getThread(input.threadId);
    const settings = yield* serverSettings.getSettings;
    const isBot = isBotProject(settings, thread.projectId);
    if (!isBot) {
      return { providerDecision: input.decision };
    }
    if (input.decision === "acceptForSession") {
      return yield* new BotAllowRuleAuthorizationError({ reason: "session-not-supported" });
    }

    if (input.approvalItem?.type !== "approval_request") {
      return yield* new BotAllowRuleAuthorizationError({ reason: "not-offered" });
    }
    const [{ turnItems }, project] = yield* Effect.all([
      projections.getThreadRecords(
        input.threadId,
        ["turnItems"],
        botApprovalActionFilter(input.approvalItem),
      ),
      projects.get(thread.projectId),
    ]);
    const target = yield* authorizeBotAllowAlwaysResponse({
      settings,
      thread,
      runtimeRequest: input.runtimeRequest,
      approvalNode: input.approvalNode,
      approvalItem: input.approvalItem,
      session: input.providerSession,
      turnItems,
      botFolder:
        Option.isSome(project) && project.value.deletedAt === null
          ? project.value.workspaceRoot
          : undefined,
    });
    const bot = settings.projectSettingsOverrides[thread.projectId]?.bot;
    return {
      providerDecision: "accept",
      grant: {
        projectId: thread.projectId,
        target,
        generation: bot?.allowRuleGeneration ?? 0,
        targetRevocations: bot?.allowRuleRevocations?.[botAllowRuleTargetKey(target)] ?? 0,
        ruleId: BotAllowRuleId.make(`bot-rule:${input.commandId}`),
      },
    };
  },
);
