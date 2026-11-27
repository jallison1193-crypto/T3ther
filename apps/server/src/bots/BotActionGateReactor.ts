import {
  type BotAllowRuleTarget,
  CommandId,
  EventId,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ProviderSession,
  type ProviderApprovalOption,
  ProjectId,
  type RuntimeRequestId,
  type ThreadId,
  botAllowRuleTargetsEqual,
  isBotProject,
  resolveBotAllowRules,
  resolveBotPaymentsMode,
} from "@t3tools/contracts";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import { stableStringify } from "@t3tools/shared/relaySigning";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import { forkParked } from "../serverActivation.ts";
import * as ServerSettings from "../serverSettings.ts";
import {
  BOT_PAY_BLOCKED_FEEDBACK,
  botHeldApprovalReason,
  isShellToolName,
} from "./botActionPolicy.ts";
import {
  approvalOptionsEqual,
  botHeldApprovalOptionsForTarget,
  findMatchingBotAllowRule,
  BotRuleApproval,
} from "./BotAllowRules.ts";
import { deriveBotAllowRuleTarget } from "./botAllowRuleTarget.ts";
import {
  type ApprovalTurnItem,
  BackgroundBotApprovalDecline,
  botApprovalActionFilter,
  type ResolvedBotApprovalContext,
  classifyResolvedBotApprovalContext,
  isApprovalRuntimeRequestKind,
  resolveBotApprovalContext,
} from "./botApprovalContext.ts";
import { formatBotPaymentHeldReason } from "./botPaymentDetails.ts";

function isAlreadyHeld(
  item: ApprovalTurnItem,
  expectedReason: string,
  expectedOptions: ReadonlyArray<ProviderApprovalOption>,
  expectedTarget: BotAllowRuleTarget | null,
): boolean {
  if (item.reason !== expectedReason) return false;
  if (item.fullAccessOverride !== undefined) return false;
  if (item.botAllowRuleId !== undefined) return false;
  if (expectedTarget === null) {
    if (item.botAllowRuleTarget !== undefined) return false;
  } else if (
    item.botAllowRuleTarget === undefined ||
    !botAllowRuleTargetsEqual(item.botAllowRuleTarget, expectedTarget)
  ) {
    return false;
  }
  return approvalOptionsEqual(item.options, expectedOptions);
}

function backgroundApprovalAction(
  approval: ApprovalTurnItem,
  context: ResolvedBotApprovalContext,
  session: OrchestrationV2ProviderSession | undefined,
  digest: Digest.Digest["Service"],
) {
  const tool = context.associatedTool;
  // Projected shell and file summaries can omit effective cwd, arguments or other inputs.
  if (
    context.ambiguous ||
    context.uncertain ||
    session === undefined ||
    tool?.toolName === undefined ||
    tool.toolSource?.kind === "browser" ||
    tool.toolSource?.kind === "computer" ||
    context.action.toolName === undefined ||
    isShellToolName(context.action.toolName) ||
    tool.input === undefined
  ) {
    return Effect.undefined;
  }
  const serialized = Option.liftThrowable(stableStringify)([
    session.providerInstanceId,
    session.cwd,
    approval.requestKind,
    approval.appName,
    tool.toolSource?.key,
    tool.toolName,
    tool.input,
  ]);
  if (Option.isNone(serialized)) return Effect.undefined;
  return digest.digest(Digest.sha256, new TextEncoder().encode(serialized.value)).pipe(
    Effect.map((hash) => ({ itemId: tool.id, fingerprint: Hex.encode(hash) })),
    Effect.orElseSucceed(() => undefined),
  );
}

function requestIdFromEvent(event: OrchestrationV2DomainEvent): RuntimeRequestId | null {
  if (event.type === "runtime-request.updated") {
    if (!isApprovalRuntimeRequestKind(event.payload.kind) || event.payload.status !== "pending") {
      return null;
    }
    return event.payload.id;
  }
  if (event.type === "turn-item.updated") {
    if (event.payload.type !== "approval_request" || event.payload.status !== "waiting") {
      return null;
    }
    return event.payload.requestId;
  }
  return null;
}

export class BotActionGateReactor extends Context.Service<
  BotActionGateReactor,
  {
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
    readonly handle: (event: OrchestrationV2DomainEvent) => Effect.Effect<void>;
  }
>()("t3/bots/BotActionGateReactor") {}

const make = Effect.gen(function* () {
  const engine = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const eventSink = yield* EventSink.EventSinkV2;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const random = yield* SecureRandom.SecureRandom;
  const digest = yield* Digest.Digest;

  const holds = yield* KeyedLock.make<ProjectId>();
  const approvalKey = (threadId: ThreadId, requestId: RuntimeRequestId) =>
    JSON.stringify([threadId, requestId]);

  const decline = (threadId: ThreadId, requestId: RuntimeRequestId, projectId: ProjectId) =>
    engine
      .dispatch({
        type: "runtime-request.respond",
        commandId: CommandId.make(
          `server:bot-approval:duplicate:${approvalKey(threadId, requestId)}`,
        ),
        threadId,
        requestId,
        decision: "decline",
      })
      .pipe(Effect.provideService(BackgroundBotApprovalDecline, projectId));

  const handle: BotActionGateReactor["Service"]["handle"] = Effect.fnUntraced(
    function* (event) {
      const requestId = requestIdFromEvent(event);
      if (requestId === null) return;

      const settings = yield* serverSettings.getSettings.pipe(
        Effect.orElseSucceed(() => undefined),
      );
      if (!settings?.botsEnabled) return;

      const thread = yield* projections.getThread(event.threadId);
      if (!isBotProject(settings, thread.projectId)) return;

      const context = yield* projections.getRuntimeResponseContext(event.threadId, requestId);
      const request = context.request;
      const item = context.item;
      if (
        request === undefined ||
        request.status !== "pending" ||
        !isApprovalRuntimeRequestKind(request.kind)
      ) {
        return;
      }
      // Wait for the matching approval_request turn item (Claude emits runtime-request before turn-item).
      if (
        item?.type !== "approval_request" ||
        item.status !== "waiting" ||
        item.botBackgroundApproval !== undefined
      ) {
        return;
      }

      const [{ turnItems }, projectOption] = yield* Effect.all([
        projections.getThreadRecords(event.threadId, ["turnItems"], botApprovalActionFilter(item)),
        projects.get(thread.projectId).pipe(Effect.orElseSucceed(() => Option.none())),
      ]);
      const botFolder =
        Option.isSome(projectOption) && projectOption.value.deletedAt === null
          ? projectOption.value.workspaceRoot
          : undefined;
      const approvalContext = resolveBotApprovalContext({
        approvalItem: item,
        approvalNode: context.node,
        turnItems,
        botFolder,
        sessionCwd: context.session?.cwd,
      });

      const classification = classifyResolvedBotApprovalContext(approvalContext);
      const commandId = CommandId.make(`server:bot-action-gate:${event.threadId}:${request.id}`);

      const background =
        item.runId !== null &&
        request.responseCapability.type === "live" &&
        (yield* projections.isScheduledBotRun(event.threadId, item.runId));
      const action = background
        ? yield* backgroundApprovalAction(item, approvalContext, context.session, digest)
        : undefined;
      const resolve = Effect.gen(function* () {
        if (background) {
          const current = yield* projections.getRuntimeResponseContext(event.threadId, requestId);
          if (
            current.request?.status !== "pending" ||
            current.request.responseCapability.type !== "live" ||
            current.item?.type !== "approval_request" ||
            current.item.status !== "waiting" ||
            current.item.botBackgroundApproval !== undefined
          ) {
            return;
          }
          if (
            action !== undefined &&
            (yield* projections.hasMatchingBackgroundBotApproval(
              thread.projectId,
              action.fingerprint,
            ))
          ) {
            yield* decline(event.threadId, requestId, thread.projectId);
            return;
          }
        }

        if (classification.decision === "allow") {
          yield* engine.dispatch({
            type: "runtime-request.respond",
            commandId,
            threadId: event.threadId,
            requestId: request.id,
            decision: "accept",
          });
          return;
        }

        const botProfile = settings.projectSettingsOverrides[thread.projectId]?.bot;
        const paymentsMode = resolveBotPaymentsMode(botProfile);
        const holdAsPayment =
          classification.decision === "block" &&
          classification.category === "pay" &&
          paymentsMode === "ask";

        if (classification.decision === "block" && !holdAsPayment) {
          const supportsFeedback =
            request.responseCapability.type === "live" &&
            request.responseCapability.supportsFeedback === true;
          yield* engine.dispatch({
            type: "runtime-request.respond",
            commandId,
            threadId: event.threadId,
            requestId: request.id,
            decision: "decline",
            ...(supportsFeedback ? { feedback: BOT_PAY_BLOCKED_FEEDBACK } : {}),
          });
          return;
        }

        const derivedTarget =
          holdAsPayment ||
          botFolder === undefined ||
          request.responseCapability.type !== "live" ||
          approvalContext.ambiguous ||
          approvalContext.uncertain ||
          approvalContext.targetInput === null
            ? null
            : yield* deriveBotAllowRuleTarget(approvalContext.targetInput).pipe(
                Effect.provideService(FileSystem.FileSystem, fileSystem),
                Effect.provideService(Path.Path, path),
              );

        if (derivedTarget !== null) {
          const accepted = yield* serverSettings.withSettingsSnapshot((latestSettings) => {
            if (!latestSettings.botsEnabled || !isBotProject(latestSettings, thread.projectId)) {
              return Effect.succeed(false);
            }
            const rule = findMatchingBotAllowRule(
              resolveBotAllowRules(latestSettings.projectSettingsOverrides[thread.projectId]?.bot),
              derivedTarget,
            );
            if (rule === undefined) return Effect.succeed(false);
            return engine
              .dispatch({
                type: "runtime-request.respond",
                commandId,
                threadId: event.threadId,
                requestId: request.id,
                decision: "accept",
              })
              .pipe(
                Effect.provideService(BotRuleApproval, {
                  projectId: thread.projectId,
                  ruleId: rule.id,
                  target: derivedTarget,
                }),
                Effect.as(true),
              );
          });
          if (accepted) return;
        }

        // `ask` (and `pay` under payments=ask): leave pending for the user with exact server options.
        const reason = holdAsPayment
          ? formatBotPaymentHeldReason({
              command: approvalContext.action.command,
              prompt: item.prompt,
              toolName: approvalContext.action.toolName,
              toolInput: approvalContext.toolInput,
            })
          : botHeldApprovalReason(classification.category);
        const expectedOptions = botHeldApprovalOptionsForTarget(derivedTarget);
        if (!background && isAlreadyHeld(item, reason, expectedOptions, derivedTarget)) return;

        const now = yield* DateTime.now;
        const eventId = EventId.make(yield* random.uuidV4());
        const {
          fullAccessOverride: _strippedOverride,
          botAllowRuleTarget: _strippedTarget,
          botAllowRuleId: _strippedRuleId,
          ...restItem
        } = item;
        const updatedItem: ApprovalTurnItem = {
          ...restItem,
          reason,
          options: [...expectedOptions],
          ...(derivedTarget === null ? {} : { botAllowRuleTarget: derivedTarget }),
          ...(background ? { botBackgroundApproval: action === undefined ? {} : { action } } : {}),
          updatedAt: now,
        };
        yield* eventSink.writeIfTurnItemUnchanged({
          expected: item,
          events: [
            {
              id: eventId,
              type: "turn-item.updated",
              threadId: event.threadId,
              ...(item.runId === null ? {} : { runId: item.runId }),
              ...(item.nodeId === null ? {} : { nodeId: item.nodeId }),
              occurredAt: now,
              payload: updatedItem,
            },
          ],
        });
      });
      yield* background ? holds.withLock(thread.projectId, resolve) : resolve;
    },
    (effect, event) =>
      effect.pipe(
        Effect.catchCause((cause) =>
          Effect.logWarning("bot action gate reaction failed", {
            threadId: event.threadId,
            eventType: event.type,
            cause,
          }),
        ),
      ),
  );

  const start: BotActionGateReactor["Service"]["start"] = Effect.fn("BotActionGateReactor.start")(
    function* () {
      const threadReactions = yield* KeyedLock.makeRunner<ThreadId>();
      yield* forkParked(
        Effect.gen(function* () {
          const latest = yield* eventSink.latestSequence();
          yield* Stream.runForEach(eventSink.stream({ afterSequence: latest }), ({ event }) =>
            requestIdFromEvent(event) === null
              ? Effect.void
              : threadReactions.run(event.threadId, handle(event)),
          );
        }).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("bot action gate event stream failed", { cause }),
          ),
        ),
      );
    },
  );

  return { start, handle } satisfies BotActionGateReactor["Service"];
});

export const layer = Layer.effect(BotActionGateReactor, make);
