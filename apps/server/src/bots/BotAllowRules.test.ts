import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import {
  type BotAllowRule,
  BotAllowRuleId,
  type BotAllowRuleTarget,
  NodeId,
  type OrchestrationV2ExecutionNode,
  type OrchestrationV2TurnItem,
  ProjectId,
  ProviderDriverKind,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
  formatBotAllowRuleOptionLabel,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ServerSettings from "../serverSettings.ts";
import {
  botHeldApprovalOptionsForTarget,
  clearBotAllowRules,
  findMatchingBotAllowRule,
  grantBotAllowRule,
  listBotAllowRules,
  recordBotAllowRuleUsed,
  recordBotAllowRuleUseInOverrides,
  removeBotAllowRule,
} from "./BotAllowRules.ts";
import {
  classifyResolvedBotApprovalContext,
  resolveBotApprovalContext,
} from "./botApprovalContext.ts";

const NOW = DateTime.makeUnsafe("2026-11-27T10:00:00.000Z");
const BOT_A = ProjectId.make("project:bot-a");
const BOT_B = ProjectId.make("project:bot-b");
const ORDINARY = ProjectId.make("project:ordinary");
const CLAUDE = ProviderDriverKind.make("claudeAgent");

const makeDiskSettingsLayer = (cwd: string, stateDir: string) =>
  ServerSettings.layer.pipe(
    Layer.provide(ServerSecretStore.layer),
    Layer.provide(ManagedPolicy.layerTest()),
    Layer.provide(Layer.fresh(SqlitePersistence.layerMemory)),
    Layer.provide(ServerConfig.layerTest(cwd, stateDir)),
    Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );

describe("BotAllowRules", () => {
  it("formats exact server-authored fallback labels including 'any recipient' and builds held options", () => {
    const cases: ReadonlyArray<readonly [BotAllowRuleTarget, string]> = [
      [{ kind: "domain", domain: "api.example.com" }, "Always allow requests to api.example.com"],
      [
        {
          kind: "tool_send",
          toolName: "mcp__slack__send_message",
          recipientScope: "exact",
          recipient: "#team-updates",
        },
        "Always allow mcp__slack__send_message to #team-updates",
      ],
      [
        {
          kind: "tool_send",
          toolName: "mcp__slack__send_message",
          recipientScope: "any",
        },
        "Always allow mcp__slack__send_message to any recipient",
      ],
      [
        { kind: "shell_command", command: "git push origin main" },
        "Always allow command: git push origin main",
      ],
      [
        { kind: "delete_in_bot_folder", relativePath: "notes/draft.md" },
        "Always allow deleting notes/draft.md in bot folder",
      ],
    ];

    for (const [target, expectedLabel] of cases) {
      expect(formatBotAllowRuleOptionLabel(target)).toBe(expectedLabel);
      const options = botHeldApprovalOptionsForTarget(target);
      expect(options.map((option) => option.decision)).toEqual([
        "decline",
        "accept",
        "acceptAlways",
      ]);
      expect(options[2]?.label).toBe(expectedLabel);
    }

    expect(botHeldApprovalOptionsForTarget(null).map((option) => option.decision)).toEqual([
      "decline",
      "accept",
    ]);
  });

  it("matches exact rules ahead of broader any-recipient rules and preserves directionality", () => {
    const anyRule: BotAllowRule = {
      id: BotAllowRuleId.make("rule:any"),
      target: { kind: "tool_send", toolName: "slack_send", recipientScope: "any" },
      createdAt: "2026-11-27T09:00:00.000Z",
    };
    const exactRule: BotAllowRule = {
      id: BotAllowRuleId.make("rule:exact"),
      target: {
        kind: "tool_send",
        toolName: "slack_send",
        recipientScope: "exact",
        recipient: "#alerts",
      },
      createdAt: "2026-11-27T09:01:00.000Z",
    };

    expect(findMatchingBotAllowRule([anyRule, exactRule], exactRule.target)?.id).toBe(exactRule.id);
    expect(findMatchingBotAllowRule([anyRule], exactRule.target)?.id).toBe(anyRule.id);
    // An exact rule never satisfies an any-recipient candidate.
    expect(findMatchingBotAllowRule([exactRule], anyRule.target)).toBeUndefined();
  });

  it.effect(
    "persists rules to settings.json across restarts, handles concurrent grants, and prevents in-flight lastUsedAt from resurrecting revoked rules or clobbering siblings",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bot-rules-disk-" });
        const stateDir = path.join(tempDir, "state");

        // Boot 1: create two bots, grant rules concurrently, record lastUsedAt, and test revocation.
        const boot1 = yield* Layer.build(makeDiskSettingsLayer(tempDir, stateDir));
        const settings1 = yield* ServerSettings.ServerSettingsService.pipe(Effect.provide(boot1));
        yield* settings1.start;
        yield* settings1.updateSettings({
          botsEnabled: true,
          projectSettingsOverrides: {
            [BOT_A]: { bot: {} },
            [BOT_B]: { bot: {} },
            [ORDINARY]: { defaultAutoPull: true },
          },
        });

        const [g1, g2, g3] = yield* Effect.all(
          [
            grantBotAllowRule({
              projectId: BOT_A,
              target: { kind: "domain", domain: "api.example.com" },
              id: BotAllowRuleId.make("rule:a-domain"),
              createdAt: NOW,
            }),
            grantBotAllowRule({
              projectId: BOT_A,
              target: { kind: "shell_command", command: "git push origin main" },
              id: BotAllowRuleId.make("rule:a-cmd"),
              createdAt: NOW,
            }),
            grantBotAllowRule({
              projectId: BOT_B,
              target: { kind: "domain", domain: "docs.example.com" },
              id: BotAllowRuleId.make("rule:b-domain"),
              createdAt: NOW,
            }),
          ],
          { concurrency: "unbounded" },
        ).pipe(Effect.provideService(ServerSettings.ServerSettingsService, settings1));

        expect(g1.created).toBe(true);
        expect(g2.created).toBe(true);
        expect(g3.created).toBe(true);

        // Duplicate grant for an already-present target is idempotent.
        const duplicate = yield* grantBotAllowRule({
          projectId: BOT_A,
          target: { kind: "domain", domain: "api.example.com" },
          id: BotAllowRuleId.make("rule:a-domain-dup"),
          createdAt: DateTime.add(NOW, { minutes: 1 }),
        }).pipe(Effect.provideService(ServerSettings.ServerSettingsService, settings1));
        expect(duplicate.created).toBe(false);
        expect(duplicate.rule.id).toBe(g1.rule.id);

        // Grant on an ordinary (non-bot) project fails closed.
        const notABot = yield* grantBotAllowRule({
          projectId: ORDINARY,
          target: { kind: "domain", domain: "api.example.com" },
        }).pipe(
          Effect.provideService(ServerSettings.ServerSettingsService, settings1),
          Effect.flip,
        );
        expect(notABot._tag).toBe("BotAllowRuleAuthorizationError");

        // Record lastUsedAt on g1 while leaving sibling g2 intact.
        const usedAt = DateTime.add(NOW, { minutes: 5 });
        yield* recordBotAllowRuleUsed({
          projectId: BOT_A,
          ruleId: g1.rule.id,
          usedAt,
        }).pipe(Effect.provideService(ServerSettings.ServerSettingsService, settings1));

        // Out-of-order older lastUsedAt does not move timestamp backward.
        yield* recordBotAllowRuleUsed({
          projectId: BOT_A,
          ruleId: g1.rule.id,
          usedAt: DateTime.add(NOW, { minutes: 2 }),
        }).pipe(Effect.provideService(ServerSettings.ServerSettingsService, settings1));

        const listedBeforeRestart = yield* listBotAllowRules(BOT_A).pipe(
          Effect.provideService(ServerSettings.ServerSettingsService, settings1),
        );
        expect(listedBeforeRestart).toEqual([
          { ...g1.rule, lastUsedAt: DateTime.formatIso(usedAt) },
          g2.rule,
        ]);

        // Boot 2 (simulated server restart): reload from the same settings.json on disk.
        const boot2 = yield* Layer.build(makeDiskSettingsLayer(tempDir, stateDir));
        const settings2 = yield* ServerSettings.ServerSettingsService.pipe(Effect.provide(boot2));
        yield* settings2.start;

        const reloadedA = yield* listBotAllowRules(BOT_A).pipe(
          Effect.provideService(ServerSettings.ServerSettingsService, settings2),
        );
        expect(reloadedA).toEqual([
          { ...g1.rule, lastUsedAt: DateTime.formatIso(usedAt) },
          g2.rule,
        ]);

        // Revoke g1, then deliver a stale in-flight lastUsedAt update: must NOT resurrect g1 or touch g2.
        const removed = yield* removeBotAllowRule({
          projectId: BOT_A,
          ruleId: g1.rule.id,
        }).pipe(Effect.provideService(ServerSettings.ServerSettingsService, settings2));
        expect(removed).toEqual({ removed: true });

        yield* recordBotAllowRuleUsed({
          projectId: BOT_A,
          ruleId: g1.rule.id,
          usedAt: DateTime.add(NOW, { minutes: 10 }),
        }).pipe(Effect.provideService(ServerSettings.ServerSettingsService, settings2));

        // Pure helper also returns undefined (no-op) for a revoked rule id.
        const currentSettings2 = yield* settings2.getSettings;
        expect(
          recordBotAllowRuleUseInOverrides(currentSettings2.projectSettingsOverrides, {
            projectId: BOT_A,
            ruleId: g1.rule.id,
            usedAtIso: DateTime.formatIso(DateTime.add(NOW, { minutes: 12 })),
          }),
        ).toBeUndefined();

        expect(
          yield* listBotAllowRules(BOT_A).pipe(
            Effect.provideService(ServerSettings.ServerSettingsService, settings2),
          ),
        ).toEqual([g2.rule]);
        expect(
          yield* listBotAllowRules(BOT_B).pipe(
            Effect.provideService(ServerSettings.ServerSettingsService, settings2),
          ),
        ).toEqual([g3.rule]);

        // Clear all bots removes remaining rules on both bots without affecting ordinary overrides.
        const cleared = yield* clearBotAllowRules().pipe(
          Effect.provideService(ServerSettings.ServerSettingsService, settings2),
        );
        expect(cleared).toEqual({ removedCount: 2 });

        // Boot 3: verify cleared state survives restart too.
        const boot3 = yield* Layer.build(makeDiskSettingsLayer(tempDir, stateDir));
        const settings3 = yield* ServerSettings.ServerSettingsService.pipe(Effect.provide(boot3));
        yield* settings3.start;
        expect(
          yield* listBotAllowRules(BOT_A).pipe(
            Effect.provideService(ServerSettings.ServerSettingsService, settings3),
          ),
        ).toEqual([]);
        expect(
          yield* listBotAllowRules(BOT_B).pipe(
            Effect.provideService(ServerSettings.ServerSettingsService, settings3),
          ),
        ).toEqual([]);
        expect((yield* settings3.getSettings).projectSettingsOverrides[ORDINARY]).toEqual({
          defaultAutoPull: true,
        });
      }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );
});

describe("botApprovalContext", () => {
  const threadId = ThreadId.make("thread:ctx-1");
  const runId = RunId.make("run:ctx-1");
  const rootNodeId = NodeId.make("node:root");
  const toolNodeId = NodeId.make("node:tool-1");
  const approvalNodeId = NodeId.make("node:approval-1");
  const providerThreadId = ProviderThreadId.make("pth:1");
  const providerTurnId = ProviderTurnId.make("pturn:1");

  const makeApprovalItem = (
    nativeId: string | null,
    prompt?: string,
  ): Extract<OrchestrationV2TurnItem, { readonly type: "approval_request" }> => ({
    id: TurnItemId.make("item:approval"),
    threadId,
    runId,
    nodeId: approvalNodeId,
    providerThreadId,
    providerTurnId,
    nativeItemRef: nativeId === null ? null : { driver: CLAUDE, nativeId, strength: "strong" },
    parentItemId: null,
    ordinal: 5,
    status: "waiting",
    title: null,
    startedAt: NOW,
    completedAt: null,
    updatedAt: NOW,
    type: "approval_request",
    requestId: RuntimeRequestId.make("req:ctx-1"),
    requestKind: "permission",
    ...(prompt === undefined ? {} : { prompt }),
  });

  const makeApprovalNode = (parentNodeId: NodeId): OrchestrationV2ExecutionNode => ({
    id: approvalNodeId,
    threadId,
    runId,
    parentNodeId,
    rootNodeId,
    kind: "approval_request",
    status: "waiting",
    countsForRun: false,
    providerThreadId,
    providerTurnId,
    nativeItemRef: null,
    runtimeRequestId: RuntimeRequestId.make("req:ctx-1"),
    checkpointScopeId: null,
    startedAt: NOW,
    completedAt: null,
  });

  it("never borrows an unrelated sibling tool sharing rootNodeId or carrying a different nativeId", () => {
    const unrelated: OrchestrationV2TurnItem = {
      id: TurnItemId.make("item:tool-earlier"),
      threadId,
      runId,
      nodeId: rootNodeId,
      providerThreadId,
      providerTurnId,
      nativeItemRef: { driver: CLAUDE, nativeId: "tc-1", strength: "strong" },
      parentItemId: null,
      ordinal: 1,
      status: "completed",
      title: null,
      startedAt: NOW,
      completedAt: NOW,
      updatedAt: NOW,
      type: "dynamic_tool",
      toolName: "mcp__slack__send_message",
      input: { channel: "#general" },
    };

    const resolved = resolveBotApprovalContext({
      approvalItem: makeApprovalItem("tc-2", "Run unknown tool"),
      approvalNode: makeApprovalNode(rootNodeId),
      turnItems: [unrelated],
      botFolder: "/bot",
      sessionCwd: "/bot",
    });

    expect(resolved.ambiguous).toBe(false);
    expect(resolved.action.toolName).toBeUndefined();
    expect(resolved.targetInput?.toolName).toBeUndefined();

    // Even when parentNodeId is a dedicated non-root node, a different nativeId is never attached.
    const differentNativeOnParent = resolveBotApprovalContext({
      approvalItem: makeApprovalItem("tc-2", "Run unknown tool"),
      approvalNode: makeApprovalNode(toolNodeId),
      turnItems: [{ ...unrelated, nodeId: toolNodeId }],
      botFolder: "/bot",
      sessionCwd: "/bot",
    });
    expect(differentNativeOnParent.action.toolName).toBeUndefined();
  });

  it("marks multiple matching siblings ambiguous, refuses target derivation, and keeps strict pay classification", () => {
    const toolA: OrchestrationV2TurnItem = {
      id: TurnItemId.make("item:a"),
      threadId,
      runId,
      nodeId: toolNodeId,
      providerThreadId,
      providerTurnId,
      nativeItemRef: { driver: CLAUDE, nativeId: "tc-dup", strength: "strong" },
      parentItemId: null,
      ordinal: 1,
      status: "running",
      title: null,
      startedAt: NOW,
      completedAt: null,
      updatedAt: NOW,
      type: "dynamic_tool",
      toolName: "read_file",
      input: { path: "notes.md" },
    };
    const toolB: OrchestrationV2TurnItem = {
      ...toolA,
      id: TurnItemId.make("item:b"),
      ordinal: 2,
      toolName: "stripe_checkout",
      input: { amount: 500 },
    };

    const resolved = resolveBotApprovalContext({
      approvalItem: makeApprovalItem("tc-dup"),
      approvalNode: makeApprovalNode(toolNodeId),
      turnItems: [toolA, toolB],
      botFolder: "/bot",
      sessionCwd: "/bot",
    });

    expect(resolved.ambiguous).toBe(true);
    expect(resolved.targetInput).toBeNull();
    expect(classifyResolvedBotApprovalContext(resolved)).toEqual({
      decision: "block",
      category: "pay",
    });
  });

  it("never trusts arbitrary tool cwd or session cwd for shell relative deletes, and only passes session cwd to file_change items", () => {
    const bashWithCwd: OrchestrationV2TurnItem = {
      id: TurnItemId.make("item:bash"),
      threadId,
      runId,
      nodeId: toolNodeId,
      providerThreadId,
      providerTurnId,
      nativeItemRef: { driver: CLAUDE, nativeId: "tc-bash", strength: "strong" },
      parentItemId: null,
      ordinal: 1,
      status: "running",
      title: null,
      startedAt: NOW,
      completedAt: null,
      updatedAt: NOW,
      type: "dynamic_tool",
      toolName: "Bash",
      input: { command: "rm -f note.txt", cwd: "/outside" },
    };

    const shellResolved = resolveBotApprovalContext({
      approvalItem: makeApprovalItem("tc-bash"),
      approvalNode: makeApprovalNode(toolNodeId),
      turnItems: [bashWithCwd],
      botFolder: "/bot",
      sessionCwd: "/bot",
    });
    expect(shellResolved.targetInput?.cwd).toBeUndefined();

    const fileDelete: OrchestrationV2TurnItem = {
      id: TurnItemId.make("item:file-del"),
      threadId,
      runId,
      nodeId: toolNodeId,
      providerThreadId,
      providerTurnId,
      nativeItemRef: { driver: CLAUDE, nativeId: "tc-del", strength: "strong" },
      parentItemId: null,
      ordinal: 1,
      status: "running",
      title: null,
      startedAt: NOW,
      completedAt: null,
      updatedAt: NOW,
      type: "file_change",
      fileName: "note.txt",
      changes: [{ path: "note.txt", operation: "delete" }],
    };

    const fileWithCwd = resolveBotApprovalContext({
      approvalItem: makeApprovalItem("tc-del"),
      approvalNode: makeApprovalNode(toolNodeId),
      turnItems: [fileDelete],
      botFolder: "/bot",
      sessionCwd: "/bot",
    });
    expect(fileWithCwd.targetInput?.cwd).toBe("/bot");

    const fileWithoutCwd = resolveBotApprovalContext({
      approvalItem: makeApprovalItem("tc-del"),
      approvalNode: makeApprovalNode(toolNodeId),
      turnItems: [fileDelete],
      botFolder: "/bot",
    });
    expect(fileWithoutCwd.targetInput?.cwd).toBeUndefined();
  });
});
