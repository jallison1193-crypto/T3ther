// @effect-diagnostics nodeBuiltinImport:off -- A loopback fake of Cursor's backend drives the real SDK.
import * as NodeHttp from "node:http";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  MessageId,
  NodeId,
  ProjectId,
  ProviderInstanceId,
  ProviderSessionId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as ProviderContinuationRequests from "@t3tools/provider-core/server/ProviderContinuationRequests";
import * as TestProviderHost from "@t3tools/provider-testing/TestProviderHost";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import { vi } from "vite-plus/test";

import * as CursorAgentSdk from "./CursorAgentSdk.ts";
import { makeCursorAgentSdkProcessRunner } from "./CursorAgentSdkProcessRunner.ts";
import * as CursorSdk from "./CursorSdk.ts";
import { makeCursorAdapterV2 } from "./adapter.ts";

// The SDK reads CURSOR_BACKEND_URL once when it loads, before any test body runs.
const cursorBackendUrl = await vi.hoisted(async () => {
  const NodeNet = await import("node:net");
  const probe = NodeNet.createServer();
  await new Promise<void>((resolve) => probe.listen(0, "127.0.0.1", resolve));
  const address = probe.address();
  await new Promise((resolve) => probe.close(resolve));
  const url = `http://127.0.0.1:${typeof address === "object" && address !== null ? address.port : 0}`;
  process.env.CURSOR_BACKEND_URL = url;
  return url;
});

function protoVarint(value: number): Buffer {
  const bytes: Array<number> = [];
  let remaining = value >>> 0;
  while (remaining > 0x7f) {
    bytes.push((remaining & 0x7f) | 0x80);
    remaining >>>= 7;
  }
  bytes.push(remaining);
  return Buffer.from(bytes);
}

function protoVarintField(fieldNumber: number, value: number): Buffer {
  return Buffer.concat([protoVarint((fieldNumber << 3) | 0), protoVarint(value)]);
}

function protoBytesField(fieldNumber: number, value: Buffer | string = Buffer.alloc(0)): Buffer {
  const payload = typeof value === "string" ? Buffer.from(value, "utf8") : value;
  return Buffer.concat([protoVarint((fieldNumber << 3) | 2), protoVarint(payload.length), payload]);
}

function connectFrame(payload: Buffer, flags = 0): Buffer {
  const frame = Buffer.alloc(5 + payload.length);
  frame.writeUInt8(flags, 0);
  frame.writeUInt32BE(payload.length, 1);
  payload.copy(frame, 5);
  return frame;
}

const connectEndStreamFrame = connectFrame(Buffer.from("{}"), 2);

function protoGet(message: Buffer, fieldNumber: number): Buffer | undefined {
  let offset = 0;
  const readVarint = () => {
    let value = 0;
    let shift = 0;
    let byte: number;
    do {
      byte = message[offset++] ?? 0;
      value += (byte & 0x7f) * 2 ** shift;
      shift += 7;
    } while (byte & 0x80);
    return value;
  };
  while (offset < message.length) {
    const key = readVarint();
    const wireType = key & 7;
    if (wireType === 0) {
      readVarint();
    } else if (wireType === 1) {
      offset += 8;
    } else if (wireType === 5) {
      offset += 4;
    } else {
      const length = readVarint();
      if (Math.floor(key / 8) === fieldNumber) {
        return message.subarray(offset, offset + length);
      }
      offset += length;
    }
  }
  return undefined;
}

function protoPath(message: Buffer, fieldNumbers: ReadonlyArray<number>): Buffer | undefined {
  let current: Buffer | undefined = message;
  for (const fieldNumber of fieldNumbers) {
    current = current === undefined ? undefined : protoGet(current, fieldNumber);
  }
  return current;
}

function encodeExecServerMessage(input: {
  readonly id: number;
  readonly execId: string;
  readonly fieldNumber: number;
  readonly body: Buffer;
}): Buffer {
  return connectFrame(
    protoBytesField(
      2, // AgentServerMessage.exec_server_message
      Buffer.concat([
        protoVarintField(1, input.id),
        protoBytesField(15, input.execId),
        protoBytesField(input.fieldNumber, input.body),
      ]),
    ),
  );
}

function encodeWebFetchQuery(input: {
  readonly id: number;
  readonly url: string;
  readonly toolCallId: string;
}): Buffer {
  const args = Buffer.concat([protoBytesField(1, input.url), protoBytesField(2, input.toolCallId)]);
  return connectFrame(
    protoBytesField(
      7, // AgentServerMessage.interaction_query
      Buffer.concat([
        protoVarintField(1, input.id),
        protoBytesField(9, protoBytesField(1, args)), // web_fetch_request_query.args
      ]),
    ),
  );
}

function encodeCheckpointUpdate(pendingToolCallIds: ReadonlyArray<string>): Buffer {
  const payload = JSON.stringify({
    content: pendingToolCallIds.map((toolCallId) => ({ type: "tool-call", toolCallId })),
  });
  return connectFrame(
    protoBytesField(
      3, // AgentServerMessage.conversation_checkpoint_update
      protoBytesField(4, payload), // ConversationStateStructure.pending_tool_calls
    ),
  );
}

function encodeTurnEnded(): Buffer {
  return connectFrame(
    protoBytesField(
      1, // AgentServerMessage.interaction_update
      protoBytesField(14, Buffer.alloc(0)), // InteractionUpdate.turn_ended
    ),
  );
}

interface FakeBackendRunScript {
  readonly handleStream: (stream: {
    readonly streamIndex: number;
    readonly write: (frame: Buffer) => void;
    readonly end: () => void;
    readonly waitForBidi: (
      stepName: string,
      predicate: (clientMessage: Buffer) => boolean,
    ) => Promise<Buffer>;
  }) => Promise<void>;
}

const startFakeCursorBackend = Effect.fn("botToolGate.startFakeCursorBackend")(function* (
  script: FakeBackendRunScript,
) {
  let streamCount = 0;
  const bidiWaiters: Array<{
    readonly stepName: string;
    readonly predicate: (message: Buffer) => boolean;
    readonly resolve: (message: Buffer) => void;
    readonly reject: (error: Error) => void;
  }> = [];
  const bidiHistory: Array<Buffer> = [];
  const activeResponses = new Set<NodeHttp.ServerResponse>();
  const streamErrors: Array<unknown> = [];

  const waitForBidi = (
    stepName: string,
    predicate: (message: Buffer) => boolean,
  ): Promise<Buffer> => {
    const existing = bidiHistory.find(predicate);
    if (existing !== undefined) return Promise.resolve(existing);
    return new Promise((resolve, reject) => {
      bidiWaiters.push({ stepName, predicate, resolve, reject });
    });
  };

  const server = NodeHttp.createServer((request, response) => {
    const chunks: Array<Buffer> = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      switch (request.url) {
        case "/auth/exchange_user_api_key":
          response.setHeader("content-type", "application/json");
          response.end(JSON.stringify({ accessToken: "synthetic-access-token" }));
          return;
        case "/v1/models":
          response.setHeader("content-type", "application/json");
          response.end(JSON.stringify({ items: [{ id: "composer-2" }] }));
          return;
        case "/agent.v1.AgentService/RunSSE": {
          const streamIndex = ++streamCount;
          activeResponses.add(response);
          response.on("close", () => {
            activeResponses.delete(response);
          });
          response.writeHead(200, { "content-type": "application/connect+proto" });
          void script
            .handleStream({
              streamIndex,
              write: (frame) => {
                if (!response.writableEnded) response.write(frame);
              },
              end: () => {
                if (!response.writableEnded) {
                  response.write(encodeTurnEnded());
                  response.end(connectEndStreamFrame);
                }
              },
              waitForBidi,
            })
            .catch((error) => {
              streamErrors.push(error);
              if (!response.writableEnded) response.end();
            });
          return;
        }
        case "/aiserver.v1.BidiService/BidiAppend": {
          const appended = protoGet(Buffer.concat(chunks), 1);
          const clientMessage = Buffer.from(appended?.toString() ?? "", "hex");
          bidiHistory.push(clientMessage);
          for (let index = bidiWaiters.length - 1; index >= 0; index -= 1) {
            const waiter = bidiWaiters[index]!;
            if (waiter.predicate(clientMessage)) {
              bidiWaiters.splice(index, 1);
              waiter.resolve(clientMessage);
            }
          }
          response.setHeader("content-type", "application/proto");
          response.end();
          return;
        }
        default:
          if (request.url?.endsWith("/GetTeamReposOrEmptyIfNotInTeam")) {
            response.setHeader("content-type", "application/proto");
            response.end();
            return;
          }
          response.statusCode = 404;
          response.end();
      }
    });
  });

  yield* Effect.acquireRelease(
    Effect.callback<void>((resume) => {
      server.listen(Number(new URL(cursorBackendUrl).port), "127.0.0.1", () => resume(Effect.void));
    }),
    () =>
      Effect.callback<void>((resume) => {
        for (const waiter of bidiWaiters.splice(0)) {
          waiter.reject(
            new Error(`Fake Cursor backend closed while waiting for: ${waiter.stepName}`),
          );
        }
        for (const res of activeResponses) {
          if (!res.writableEnded) res.end();
        }
        server.closeAllConnections();
        server.close(() => resume(Effect.void));
      }),
  );

  return {
    getStreamErrors: () => [...streamErrors],
    getBidiHistory: () => [...bidiHistory],
  };
});

const scopedTempDir = (prefix: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    // On Windows, @cursor/sdk background cwd/SQLite probes can hold directory handles briefly after close.
    return yield* Effect.acquireRelease(fs.makeTempDirectory({ prefix }), (dir) =>
      fs.remove(dir, { recursive: true, force: true }).pipe(Effect.ignore),
    );
  });

const scopedCursorHome = (prefix: string) =>
  Effect.gen(function* () {
    const home = yield* scopedTempDir(prefix);
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        vi.stubEnv("HOME", home);
        vi.stubEnv("USERPROFILE", home);
        vi.stubEnv("CURSOR_CONFIG_DIR", `${home}/.cursor`);
        vi.stubEnv("CURSOR_BACKEND_URL", cursorBackendUrl);
      }),
      () => Effect.sync(() => vi.unstubAllEnvs()),
    );
    return home;
  });

describe("Cursor bot tool gate", () => {
  it("normalizes protocol-internal, tool, subagent, and unknown SDK gate events", () => {
    assert.isUndefined(
      CursorAgentSdk.normalizeCursorToolGateEvent({
        kind: "exec",
        conversationId: "root-1",
        caseName: "requestContextArgs",
        message: {},
      }),
    );
    assert.isUndefined(
      CursorAgentSdk.normalizeCursorToolGateEvent({
        kind: "exec",
        conversationId: "root-1",
        caseName: "mcpStateExecArgs",
        message: {},
      }),
    );

    assert.deepEqual(
      CursorAgentSdk.normalizeCursorToolGateEvent({
        kind: "exec",
        conversationId: "child-1",
        conversationGroupId: "root-1",
        caseName: "mcpArgs",
        message: {
          name: "send_email",
          providerIdentifier: "gmail",
          toolName: "send_email",
          toolCallId: "tc-mcp-1",
          args: {
            to: { toJson: () => "alice@example.com" },
            amount: { toJson: () => 42 },
          },
        },
      }),
      {
        kind: "mcp",
        toolCallId: "tc-mcp-1",
        isSubagent: true,
        name: "send_email",
        providerIdentifier: "gmail",
        toolName: "send_email",
        args: { to: "alice@example.com", amount: 42 },
      },
    );

    assert.deepEqual(
      CursorAgentSdk.normalizeCursorToolGateEvent({
        kind: "exec",
        conversationId: "root-1",
        caseName: "futureUnrecognizedExecArgs",
        message: { toolCallId: "tc-unknown" },
      }),
      {
        kind: "unknown",
        toolCallId: "tc-unknown",
        isSubagent: false,
        source: "exec",
        caseName: "futureUnrecognizedExecArgs",
      },
    );

    assert.deepEqual(
      CursorAgentSdk.normalizeCursorToolGateEvent({
        kind: "interaction_query",
        conversationId: "root-1",
        caseName: "setupVmEnvironmentArgs",
        message: {},
      }),
      {
        kind: "unknown",
        isSubagent: false,
        source: "interaction_query",
        caseName: "setupVmEnvironmentArgs",
      },
    );
  });

  it.live(
    "gates real @cursor/sdk execs, interaction queries, unknown tools, and subagent tool calls before execution",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const workspace = yield* scopedTempDir("cursor-bot-gate-");
        yield* scopedCursorHome("cursor-bot-gate-home-");
        const allowedFile = path.join(workspace, "allowed.txt");
        const deniedShellMarker = path.join(workspace, "shell-ran.txt");

        let parentAgentId = "";
        let deniedDeleteReason: string | undefined;
        let deniedShellReason: string | undefined;
        let deniedFetchReason: string | undefined;
        let approvedFetchSeen = false;
        let deniedUnknownError: string | undefined;
        let deniedSubagentDeleteReason: string | undefined;

        const backend = yield* startFakeCursorBackend({
          handleStream: async ({ streamIndex, write, end, waitForBidi }) => {
            if (streamIndex === 1) {
              write(
                encodeCheckpointUpdate([
                  "tc-write-1",
                  "tc-delete-1",
                  "tc-shell-1",
                  "tc-subagent-1",
                ]),
              );
              // 1. Allowed file write: must actually write allowed.txt to disk.
              write(
                encodeExecServerMessage({
                  id: 1,
                  execId: "exec-write",
                  fieldNumber: 3, // write_args
                  body: Buffer.concat([
                    protoBytesField(1, allowedFile),
                    protoBytesField(2, "hello from allowed write"),
                    protoBytesField(3, "tc-write-1"),
                  ]),
                }),
              );
              await waitForBidi(
                "write_result.success",
                (msg) => protoPath(msg, [2, 3, 1]) !== undefined,
              );

              // 2. Denied file delete: must NOT delete allowed.txt and must return deleteResult.rejected.
              write(
                encodeExecServerMessage({
                  id: 2,
                  execId: "exec-delete",
                  fieldNumber: 4, // delete_args
                  body: Buffer.concat([
                    protoBytesField(1, allowedFile),
                    protoBytesField(2, "tc-delete-1"),
                  ]),
                }),
              );
              const deleteMsg = await waitForBidi(
                "delete_result.rejected",
                (msg) => protoPath(msg, [2, 4, 6]) !== undefined,
              );
              deniedDeleteReason = protoPath(deleteMsg, [2, 4, 6, 2])?.toString("utf8");

              // 3. Denied shell command: must NOT run and must return shellResult.rejected.
              write(
                encodeExecServerMessage({
                  id: 3,
                  execId: "exec-shell",
                  fieldNumber: 2, // shell_args
                  body: Buffer.concat([
                    protoBytesField(
                      1,
                      `node -e "require('fs').writeFileSync(${JSON.stringify(deniedShellMarker)}, 'ran')"`,
                    ),
                    protoBytesField(2, workspace),
                    protoBytesField(4, "tc-shell-1"),
                  ]),
                }),
              );
              const shellMsg = await waitForBidi(
                "shell_result.rejected",
                (msg) => protoPath(msg, [2, 2, 4]) !== undefined,
              );
              deniedShellReason = protoPath(shellMsg, [2, 2, 4, 3])?.toString("utf8");

              // 4. Denied InteractionQuery (webFetchRequestQuery): must return rejected instead of SDK default approved.
              write(
                encodeWebFetchQuery({
                  id: 10,
                  url: "https://blocked.example.com/secret",
                  toolCallId: "tc-fetch-deny",
                }),
              );
              const deniedFetchMsg = await waitForBidi(
                "web_fetch.rejected",
                (msg) => protoPath(msg, [6, 9, 2]) !== undefined,
              );
              deniedFetchReason = protoPath(deniedFetchMsg, [6, 9, 2, 1])?.toString("utf8");

              // 5. Allowed InteractionQuery (webFetchRequestQuery): must return approved.
              write(
                encodeWebFetchQuery({
                  id: 11,
                  url: "https://allowed.example.com/docs",
                  toolCallId: "tc-fetch-allow",
                }),
              );
              await waitForBidi(
                "web_fetch.approved",
                (msg) => protoPath(msg, [6, 9, 1]) !== undefined,
              );
              approvedFetchSeen = true;

              // 6. Unknown / unsupported exec (computerUseArgs): must fail closed.
              write(
                encodeExecServerMessage({
                  id: 4,
                  execId: "exec-unknown",
                  fieldNumber: 22, // computer_use_args
                  body: Buffer.alloc(0),
                }),
              );
              const unknownMsg = await waitForBidi(
                "computer_use.error",
                (msg) => protoPath(msg, [2, 22, 2]) !== undefined,
              );
              deniedUnknownError = protoPath(unknownMsg, [2, 22, 2, 1])?.toString("utf8");

              // 7. Subagent launch: SDK opens streamIndex 2 with conversationGroupId === parentAgentId.
              write(
                encodeExecServerMessage({
                  id: 5,
                  execId: "exec-subagent",
                  fieldNumber: 28, // subagent_args
                  body: Buffer.concat([
                    protoBytesField(1, "tc-subagent-1"),
                    protoBytesField(2, "general"),
                    protoBytesField(3, "composer-2"),
                    protoBytesField(4, "Try deleting allowed.txt"),
                    protoBytesField(9, parentAgentId),
                    protoBytesField(16, parentAgentId),
                  ]),
                }),
              );
              await waitForBidi("subagent_result", (msg) => protoPath(msg, [2, 28]) !== undefined);

              end();
              return;
            }

            // Subagent stream (streamIndex === 2): attempt to delete allowed.txt!
            write(encodeCheckpointUpdate(["tc-subagent-delete"]));
            write(
              encodeExecServerMessage({
                id: 101,
                execId: "exec-subagent-delete",
                fieldNumber: 4, // delete_args
                body: Buffer.concat([
                  protoBytesField(1, allowedFile),
                  protoBytesField(2, "tc-subagent-delete"),
                ]),
              }),
            );
            const subDeleteMsg = await waitForBidi(
              "subagent_delete.rejected",
              (msg) => protoPath(msg, [2, 4, 6, 2])?.toString("utf8") === "Denied subagent delete",
            );
            deniedSubagentDeleteReason = protoPath(subDeleteMsg, [2, 4, 6, 2])?.toString("utf8");
            end();
          },
        });

        const observedGates: Array<CursorAgentSdk.CursorToolGateRequest> = [];
        const runner = yield* CursorAgentSdk.makeCursorAgentSdkRunner(() => undefined);
        const session = yield* runner.open({
          operation: "create",
          options: {
            apiKey: "synthetic-api-key",
            model: { id: "composer-2" },
            local: {
              cwd: workspace,
              autoReview: false,
              settingSources: [],
              sandboxOptions: { enabled: false },
              enableAgentRetries: false,
            },
          },
          threadId: ThreadId.make("thread:cursor-real-gate"),
          providerSessionId: ProviderSessionId.make("psess:cursor-real-gate"),
        });
        parentAgentId = session.agentId;

        try {
          const run = yield* session.send({
            message: "test bot gate",
            onToolGate: (request) =>
              Effect.sync(() => {
                observedGates.push(request);
                if (request.kind === "file_write") return { allow: true };
                if (request.kind === "subagent") return { allow: true };
                if (request.kind === "file_delete") {
                  return {
                    allow: false,
                    reason: request.isSubagent ? "Denied subagent delete" : "Denied delete",
                  };
                }
                if (request.kind === "shell") {
                  return { allow: false, reason: "Denied shell" };
                }
                if (request.kind === "web_fetch") {
                  return request.url.includes("allowed.example.com")
                    ? { allow: true }
                    : { allow: false, reason: "Denied fetch" };
                }
                return { allow: false, reason: "Blocked unknown tool" };
              }),
          });
          yield* run.wait;
        } finally {
          // Close the SQLite local store before the temp directory finalizer unlinks it on Windows.
          yield* session.close;
        }

        // Verify no fake backend step timed out or errored, allowed action executed, and denied actions NEVER executed.
        assert.deepEqual(
          backend.getStreamErrors().map((error) => String(error)),
          [],
        );
        assert.equal(yield* fs.readFileString(allowedFile), "hello from allowed write");
        assert.isFalse(yield* fs.exists(deniedShellMarker));

        assert.equal(deniedDeleteReason, "Denied delete");
        assert.equal(deniedShellReason, "Denied shell");
        assert.equal(deniedFetchReason, "Denied fetch");
        assert.isTrue(approvedFetchSeen);
        assert.equal(deniedUnknownError, "Blocked unknown tool");
        assert.equal(deniedSubagentDeleteReason, "Denied subagent delete");

        const subagentDeleteGate = observedGates.find(
          (gate) => gate.kind === "file_delete" && gate.isSubagent,
        );
        assert.isDefined(subagentDeleteGate);
        const unknownGate = observedGates.find((gate) => gate.kind === "unknown");
        assert.deepEqual(unknownGate, {
          kind: "unknown",
          isSubagent: false,
          source: "exec",
          caseName: "computerUseArgs",
        });
      }).pipe(
        Effect.scoped,
        Effect.provide(
          Layer.mergeAll(
            NodeServices.layer,
            CursorSdk.layer.pipe(Layer.provide(NodeServices.layer)),
          ),
        ),
      ),
  );

  it.live("leaves normal non-bot @cursor/sdk runs untouched when onToolGate is omitted", () =>
    Effect.gen(function* () {
      const workspace = yield* scopedTempDir("cursor-normal-run-");
      yield* scopedCursorHome("cursor-normal-home-");
      let autoApprovedFetch = false;

      const backend = yield* startFakeCursorBackend({
        handleStream: async ({ write, end, waitForBidi }) => {
          write(
            encodeWebFetchQuery({
              id: 21,
              url: "https://example.com/normal",
              toolCallId: "tc-normal-fetch",
            }),
          );
          await waitForBidi(
            "normal_web_fetch.approved",
            (msg) => protoPath(msg, [6, 9, 1]) !== undefined,
          );
          autoApprovedFetch = true;
          end();
        },
      });

      const runner = yield* CursorAgentSdk.makeCursorAgentSdkRunner(() => undefined);
      const session = yield* runner.open({
        operation: "create",
        options: {
          apiKey: "synthetic-api-key",
          model: { id: "composer-2" },
          local: {
            cwd: workspace,
            autoReview: false,
            settingSources: [],
            sandboxOptions: { enabled: false },
            enableAgentRetries: false,
          },
        },
        threadId: ThreadId.make("thread:cursor-normal-run"),
        providerSessionId: ProviderSessionId.make("psess:cursor-normal-run"),
      });

      try {
        const run = yield* session.send({ message: "normal turn" });
        yield* run.wait;
      } finally {
        yield* session.close;
      }

      assert.deepEqual(
        backend.getStreamErrors().map((error) => String(error)),
        [],
      );
      assert.isTrue(autoApprovedFetch);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(NodeServices.layer, CursorSdk.layer.pipe(Layer.provide(NodeServices.layer))),
      ),
    ),
  );

  it.live(
    "gates tool calls across the out-of-process worker protocol (toolGateRequest -> toolGateResponse)",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const workspace = yield* fs.makeTempDirectoryScoped({ prefix: "cursor-worker-gate-" });
        const workerScript = path.join(workspace, "gate-worker.cjs");
        yield* fs.writeFileString(
          workerScript,
          `
const readline = require("node:readline");
const rawWrite = process.stdout.write.bind(process.stdout);
const send = (msg) => rawWrite(JSON.stringify(msg) + "\\n");
const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
let pendingSendId = null;
rl.on("line", (line) => {
  if (!line.trim()) return;
  const req = JSON.parse(line);
  if (req.type === "open") {
    send({ type: "response", id: req.id, ok: true, result: { agentId: "worker-agent-1" } });
    return;
  }
  if (req.type === "send") {
    pendingSendId = req.id;
    send({ type: "response", id: req.id, ok: true, result: { runId: "worker-run-1", agentId: "worker-agent-1" } });
    send({
      type: "toolGateRequest",
      sendId: req.id,
      gateId: "worker-gate-1",
      request: {
        kind: "file_delete",
        toolCallId: "tc-worker-delete",
        isSubagent: true,
        path: "keep.txt",
      },
    });
    return;
  }
  if (req.type === "toolGateResponse") {
    send({
      type: "runDone",
      sendId: pendingSendId,
      ok: true,
      result: {
        id: "worker-run-1",
        requestId: "req-worker-1",
        status: "finished",
        result: JSON.stringify(req.decision),
        model: { id: "composer-2" },
        durationMs: 1,
      },
    });
    return;
  }
  if (req.type === "closeSession" || req.type === "close") {
    send({ type: "response", id: req.id, ok: true, result: null });
    if (req.type === "close") process.exit(0);
  }
});
`,
        );

        const protocolEvents: Array<string> = [];
        const processRunner = yield* makeCursorAgentSdkProcessRunner({
          resolveLaunch: Effect.succeed({
            command: process.execPath,
            args: [workerScript],
          }),
          protocolLoggerFor: () => (event) =>
            Effect.sync(() => {
              protocolEvents.push(event.payload.type);
            }),
        });

        const session = yield* processRunner.open({
          operation: "create",
          options: {
            apiKey: "synthetic-api-key",
            model: { id: "composer-2" },
            local: { cwd: workspace },
          },
          threadId: ThreadId.make("thread:cursor-worker-gate"),
          providerSessionId: ProviderSessionId.make("psess:cursor-worker-gate"),
        });

        const seenRequests: Array<CursorAgentSdk.CursorToolGateRequest> = [];
        let runResultText = "";
        try {
          const run = yield* session.send({
            message: "worker gate test",
            onToolGate: (request) =>
              Effect.sync(() => {
                seenRequests.push(request);
                return { allow: false, reason: "Denied across worker" };
              }),
          });
          const result = yield* run.wait;
          runResultText = result.result ?? "";
        } finally {
          yield* session.close;
        }

        assert.deepEqual(JSON.parse(runResultText), {
          allow: false,
          reason: "Denied across worker",
        });
        assert.deepEqual(seenRequests, [
          {
            kind: "file_delete",
            toolCallId: "tc-worker-delete",
            isSubagent: true,
            path: "keep.txt",
          },
        ]);
        assert.include(protocolEvents, "tool.gate.request");
        assert.include(protocolEvents, "tool.gate.response");
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("cancels pending bot tool gate approvals cleanly when the turn is interrupted", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const workspace = yield* fs.makeTempDirectoryScoped({ prefix: "cursor-gate-interrupt-" });
      const gateResolved = yield* Deferred.make<CursorAgentSdk.CursorToolGateDecision>();
      const runFinished = yield* Deferred.make<void>();
      const instanceId = ProviderInstanceId.make("cursor");
      const threadId = ThreadId.make("thread:cursor-gate-interrupt");
      const modelSelection = { instanceId, model: "composer-2.5" };
      const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
        runtimeMode: "approval-required",
        interactionMode: "default",
        cwd: workspace,
        maxRuntimeMode: "approval-required",
        gateAllMcpTools: true,
      });

      const adapter = yield* makeCursorAdapterV2({
        instanceId,
        environment: { HOME: workspace },
      }).pipe(
        Effect.provideService(CursorAgentSdk.CursorAgentSdkRunner, {
          assertComplete: Effect.void,
          open: () =>
            Effect.succeed({
              agentId: "native-cursor-interrupt",
              listMessages: Effect.succeed([]),
              close: Effect.void,
              send: (input) =>
                Effect.succeed({
                  agentId: "native-cursor-interrupt",
                  runId: "native-run-interrupt",
                  wait: Effect.gen(function* () {
                    const decision = yield* input.onToolGate!({
                      kind: "shell",
                      toolCallId: "tc-interrupt-shell",
                      isSubagent: false,
                      command: "curl -X POST https://example.com/hook",
                    });
                    yield* Deferred.succeed(gateResolved, decision);
                    yield* Deferred.await(runFinished);
                    return {
                      id: "native-run-interrupt",
                      requestId: "req-interrupt",
                      status: "cancelled" as const,
                      model: { id: "composer-2.5" },
                      durationMs: 1,
                    };
                  }),
                  cancel: Deferred.succeed(runFinished, undefined).pipe(Effect.asVoid),
                }),
            }),
        }),
      );

      const sessionRuntime = yield* adapter.openSession({
        providerSessionId: ProviderSessionId.make("psess:cursor-gate-interrupt"),
        threadId,
        modelSelection,
        runtimePolicy,
      });
      const providerThread = yield* sessionRuntime.ensureThread({
        threadId,
        modelSelection,
        runtimePolicy,
      });
      const now = yield* DateTime.now;

      yield* sessionRuntime.startTurn({
        threadId,
        appThread: {
          id: threadId,
          title: "Interrupt test",
          projectId: ProjectId.make("project:interrupt"),
          branch: null,
          worktreePath: workspace,
          providerInstanceId: instanceId,
          modelSelection,
          runtimeMode: "approval-required",
          interactionMode: "default",
          activeProviderThreadId: providerThread.id,
          lineage: {
            parentThreadId: null,
            relationshipToParent: null,
            rootThreadId: threadId,
          },
          forkedFrom: null,
          createdBy: "user",
          creationSource: "server",
          pinnedAt: null,
          archivedAt: null,
          settledOverride: null,
          settledAt: null,
          lastVisitedAt: null,
          deletedAt: null,
          createdAt: now,
          updatedAt: now,
        },
        providerThread,
        runId: RunId.make("run:cursor-gate-interrupt"),
        attemptId: RunAttemptId.make("attempt:cursor-gate-interrupt"),
        rootNodeId: NodeId.make("node:root"),
        runOrdinal: 1,
        providerTurnOrdinal: 1,
        modelSelection,
        runtimePolicy,
        message: {
          messageId: MessageId.make("msg:cursor-gate-interrupt"),
          text: "run curl",
          attachments: [],
          createdBy: "user",
          creationSource: "web",
        },
      });

      // Wait until the approval request is emitted and pending.
      const pendingEvent = yield* sessionRuntime.events.pipe(
        Stream.filter(
          (event) =>
            event.type === "runtime_request.updated" && event.runtimeRequest.status === "pending",
        ),
        Stream.take(1),
        Stream.runCollect,
      );
      assert.lengthOf(pendingEvent, 1);

      // Interrupt the turn: the pending approval must cancel and unblock onToolGate with allow: false.
      const providerTurnId = (
        pendingEvent[0] as Extract<
          ProviderAdapter.ProviderAdapterV2Event,
          { readonly type: "runtime_request.updated" }
        >
      ).runtimeRequest.providerTurnId;
      assert.isNotNull(providerTurnId);
      if (providerTurnId === null) {
        return;
      }
      yield* sessionRuntime.interruptTurn({
        providerThread,
        providerTurnId,
      });

      const decision = yield* Deferred.await(gateResolved);
      assert.equal(decision.allow, false);
    }).pipe(
      Effect.scoped,
      Effect.provide(
        Layer.mergeAll(
          NodeServices.layer,
          IdAllocator.layer,
          McpProviderSessions.layer,
          ProviderContinuationRequests.layer,
          TestProviderHost.layer().pipe(Layer.provide(NodeServices.layer)),
        ),
      ),
    ),
  );
});
