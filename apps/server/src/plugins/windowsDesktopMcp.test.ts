import { expect, it } from "@effect/vitest";
import { EnvironmentId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as Effect from "effect/Effect";
import * as Ref from "effect/Ref";
import { McpSchema } from "effect/ai";

import { McpClientInput } from "../mcp/McpClientInput.ts";
import { McpInvocationContext } from "../mcp/McpInvocationContext.ts";
import { approveWindowsDesktopCall, windowsDesktopTool } from "./windowsDesktopMcp.ts";

it.effect(
  "keeps Windows Desktop reads free of side-effect arguments and requires coordinates for input",
  () =>
    Effect.gen(function* () {
      expect(windowsDesktopTool("desktop", "PowerShell")).toBeNull();
      expect(windowsDesktopTool("other-server", "Click")).toBeNull();
      expect(yield* approveWindowsDesktopCall("desktop", "Snapshot", "test", {})).toBeUndefined();
      expect(
        yield* approveWindowsDesktopCall("desktop", "Screenshot", "test", {
          save_path: "example.png",
        }),
      ).toMatchObject({ isError: true });
      expect(
        yield* approveWindowsDesktopCall("desktop", "Snapshot", "test", { use_dom: true }),
      ).toMatchObject({ isError: true });
      expect(
        yield* approveWindowsDesktopCall("desktop", "Click", "test", { label: 3 }),
      ).toMatchObject({ isError: true });
      expect(
        yield* approveWindowsDesktopCall("desktop", "ControlStatus", "test", { release: true }),
      ).toMatchObject({ isError: true });
    }),
);

it.effect("accepts only a one-time app answer for the exact desktop call", () =>
  Effect.gen(function* () {
    const threadId = ThreadId.make("desktop-approval-thread");
    const instanceId = ProviderInstanceId.make("desktop-approval-provider");
    const sessions = yield* McpProviderSessions.McpProviderSessions;
    yield* sessions.showsApprovalRequests(instanceId);
    const call = Effect.fnUntraced(function* (
      x: number,
      reply?: { readonly state: string; readonly action: "accept" | "decline" },
    ) {
      const request = yield* Ref.make<McpSchema.InputRequired | undefined>(undefined);
      const refusal = yield* approveWindowsDesktopCall("desktop", "Click", "pinned", {
        loc: [x, 20],
      }).pipe(
        Effect.provideService(McpInvocationContext, {
          environmentId: EnvironmentId.make("desktop-approval-environment"),
          requestNamespace: "desktop-approval-session",
          capabilities: new Set<"orchestration">(["orchestration"]),
          issuedAt: 1,
          thread: {
            threadId,
            providerInstanceId: instanceId,
            providerSessionId: "desktop-approval-session",
          },
          client: undefined,
        }),
        Effect.provideService(McpClientInput, { request, sessions }),
        Effect.provideService(
          McpSchema.McpRequestContext,
          McpSchema.McpRequestContext.of({
            clientId: 1,
            protocolVersion: "2026-07-28",
            clientCapabilities: new McpSchema.ClientCapabilities({ elicitation: {} }),
            ...(reply === undefined
              ? {}
              : {
                  inputResponses: { "windows-desktop": { action: reply.action } },
                  requestState: reply.state,
                }),
          }),
        ),
      );
      return { refusal, pending: yield* Ref.get(request) };
    });

    const ask = Effect.fnUntraced(function* () {
      const { refusal, pending } = yield* call(10);
      expect(refusal?.isError).toBe(true);
      const message = pending?.inputRequests?.["windows-desktop"]?.params?.message;
      const state = pending?.requestState;
      if (typeof message !== "string" || state === undefined)
        return yield* Effect.die("Expected approval request");
      return { message, state };
    });

    const forged = yield* ask();
    expect((yield* call(10, { action: "accept", state: forged.state })).refusal?.isError).toBe(
      true,
    );

    const mismatched = yield* ask();
    yield* sessions.answerApprovalRequests(threadId, mismatched.message, true);
    const mismatchedReply = { action: "accept", state: mismatched.state } as const;
    expect((yield* call(11, mismatchedReply)).refusal?.isError).toBe(true);
    expect((yield* call(10, mismatchedReply)).refusal?.isError).toBe(true);

    const approved = yield* ask();
    yield* sessions.answerApprovalRequests(threadId, approved.message, true);
    const reply = { action: "accept", state: approved.state } as const;
    expect((yield* call(10, reply)).refusal).toBeUndefined();
    expect((yield* call(10, reply)).refusal?.isError).toBe(true);

    const declined = yield* ask();
    yield* sessions.answerApprovalRequests(threadId, declined.message, false);
    expect((yield* call(10, { action: "decline", state: declined.state })).refusal?.isError).toBe(
      true,
    );
  }).pipe(Effect.provide(McpProviderSessions.layer)),
);
