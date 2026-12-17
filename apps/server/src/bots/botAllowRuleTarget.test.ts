// oxlint-disable effecttsgo/node-builtin-import -- directory junction fixtures work on unprivileged Windows.
import * as NodeFSP from "node:fs/promises";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import {
  BotAllowRuleDeleteTarget,
  BotAllowRuleDomainTarget,
  BotAllowRuleShellCommandTarget,
  BotAllowRuleTarget,
  BotAllowRuleToolSendTarget,
  botAllowRuleTargetKey,
  botAllowRuleTargetsEqual,
  matchesBotAllowRuleTarget,
} from "@t3tools/contracts";
import * as ByteSize from "effect/ByteSize";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";

import { type BotAllowRuleTargetInput, deriveBotAllowRuleTarget } from "./botAllowRuleTarget.ts";

const decodeTarget = Schema.decodeUnknownSync(BotAllowRuleTarget);
const decodeDomainTarget = Schema.decodeUnknownSync(BotAllowRuleDomainTarget);
const decodeToolSendTarget = Schema.decodeUnknownSync(BotAllowRuleToolSendTarget);
const decodeShellTarget = Schema.decodeUnknownSync(BotAllowRuleShellCommandTarget);
const decodeDeleteTarget = Schema.decodeUnknownSync(BotAllowRuleDeleteTarget);

const noopFsLayer = Layer.mergeAll(
  Layer.succeed(FileSystem.FileSystem, FileSystem.makeNoop({})),
  Path.layer,
);

const derivePure = (input: BotAllowRuleTargetInput) =>
  deriveBotAllowRuleTarget(input).pipe(Effect.provide(noopFsLayer));

const deriveWithNodeFs = (input: BotAllowRuleTargetInput) =>
  deriveBotAllowRuleTarget(input).pipe(Effect.provide(NodeServices.layer));

describe("BotAllowRuleTarget contracts and matching", () => {
  it("decodes all four target variants and builds collision-free deterministic keys", () => {
    const domain = decodeDomainTarget({ kind: "domain", domain: "api.example.com" });
    const exactSend = decodeToolSendTarget({
      kind: "tool_send",
      toolName: "mcp__slack__slack_send_message",
      recipientScope: "exact",
      recipient: "#team-updates",
    });
    const anySend = decodeToolSendTarget({
      kind: "tool_send",
      toolName: "mcp__slack__slack_send_message",
      recipientScope: "any",
    });
    const shell = decodeShellTarget({
      kind: "shell_command",
      command: "git push origin main",
    });
    const del = decodeDeleteTarget({
      kind: "delete_in_bot_folder",
      relativePath: "cache/report.json",
    });

    for (const target of [domain, exactSend, anySend, shell, del]) {
      expect(decodeTarget(target)).toEqual(target);
      expect(botAllowRuleTargetsEqual(target, target)).toBe(true);
    }

    const keys = [domain, exactSend, anySend, shell, del].map(botAllowRuleTargetKey);
    expect(new Set(keys).size).toBe(5);
    expect(botAllowRuleTargetsEqual(exactSend, anySend)).toBe(false);
  });

  it("matches positive cases, rejects changed targets, and enforces exact vs any recipient precedence", () => {
    const domainRule: BotAllowRuleTarget = { kind: "domain", domain: "api.example.com" };
    expect(
      matchesBotAllowRuleTarget(domainRule, { kind: "domain", domain: "api.example.com" }),
    ).toBe(true);
    expect(
      matchesBotAllowRuleTarget(domainRule, { kind: "domain", domain: "other.example.com" }),
    ).toBe(false);
    expect(matchesBotAllowRuleTarget(domainRule, { kind: "domain", domain: "example.com" })).toBe(
      false,
    );
    expect(
      matchesBotAllowRuleTarget(domainRule, { kind: "domain", domain: "api.example.com.evil.com" }),
    ).toBe(false);

    const exactRule: BotAllowRuleTarget = {
      kind: "tool_send",
      toolName: "mcp__gmail__send_email",
      recipientScope: "exact",
      recipient: "Team@example.com",
    };
    const distinctCaseLocalPart: BotAllowRuleTarget = {
      kind: "tool_send",
      toolName: "mcp__gmail__send_email",
      recipientScope: "exact",
      recipient: "team@example.com",
    };
    const anyRule: BotAllowRuleTarget = {
      kind: "tool_send",
      toolName: "mcp__gmail__send_email",
      recipientScope: "any",
    };
    const otherToolExact: BotAllowRuleTarget = {
      kind: "tool_send",
      toolName: "mcp__other__send_email",
      recipientScope: "exact",
      recipient: "Team@example.com",
    };

    expect(matchesBotAllowRuleTarget(exactRule, exactRule)).toBe(true);
    expect(matchesBotAllowRuleTarget(exactRule, distinctCaseLocalPart)).toBe(false);
    expect(matchesBotAllowRuleTarget(exactRule, anyRule)).toBe(false);
    expect(matchesBotAllowRuleTarget(exactRule, otherToolExact)).toBe(false);

    expect(matchesBotAllowRuleTarget(anyRule, exactRule)).toBe(true);
    expect(matchesBotAllowRuleTarget(anyRule, distinctCaseLocalPart)).toBe(true);
    expect(matchesBotAllowRuleTarget(anyRule, anyRule)).toBe(true);
    expect(matchesBotAllowRuleTarget(anyRule, otherToolExact)).toBe(false);

    const shellRule: BotAllowRuleTarget = {
      kind: "shell_command",
      command: "git push origin main",
    };
    expect(matchesBotAllowRuleTarget(shellRule, shellRule)).toBe(true);
    expect(
      matchesBotAllowRuleTarget(shellRule, {
        kind: "shell_command",
        command: "git push origin dev",
      }),
    ).toBe(false);

    const deleteRule: BotAllowRuleTarget = {
      kind: "delete_in_bot_folder",
      relativePath: "tmp/old.txt",
    };
    expect(matchesBotAllowRuleTarget(deleteRule, deleteRule)).toBe(true);
    expect(
      matchesBotAllowRuleTarget(deleteRule, {
        kind: "delete_in_bot_folder",
        relativePath: "tmp/other.txt",
      }),
    ).toBe(false);
  });
});

describe("deriveBotAllowRuleTarget", () => {
  describe("domain targets across positively recognized HTTP routes", () => {
    const sharedDomainRoutes: ReadonlyArray<{
      readonly name: string;
      readonly input: BotAllowRuleTargetInput;
    }> = [
      {
        name: "shell curl GET with recognized silent/fail flags",
        input: { kind: "command", command: "curl -fsS https://API.Example.COM/v1/status" },
      },
      {
        name: "shell curl POST with literal headers and inline JSON data",
        input: {
          kind: "command",
          command:
            'curl -X POST -H "Content-Type: application/json" -d \'{"link":"https://third.example.com"}\' https://api.example.com:443/v1/hook',
        },
      },
      {
        name: "shell curl with --url flag",
        input: { kind: "command", command: "curl --url=https://api.example.com/feed" },
      },
      {
        name: "shell curl with --data-raw containing literal @",
        input: {
          kind: "command",
          command: "curl --data-raw '@not-a-file' https://api.example.com/hook",
        },
      },
      {
        name: "shell wget writing only to stdout (-qO-)",
        input: { kind: "command", command: "wget -qO- https://api.example.com/data.json" },
      },
      {
        name: "shell wget --spider without file output",
        input: { kind: "command", command: "wget --spider https://api.example.com/health" },
      },
      {
        name: "shell PowerShell Invoke-WebRequest GET",
        input: {
          kind: "command",
          command: "Invoke-WebRequest -Method Get -Uri https://api.example.com/feed.xml",
        },
      },
      {
        name: "shell PowerShell irm shorthand",
        input: {
          kind: "command",
          command: "irm https://api.example.com/items",
        },
      },
      {
        name: "Claude WebFetch tool",
        input: {
          kind: "command",
          toolName: "WebFetch",
          toolInput: { url: "https://api.example.com/docs", prompt: "Summarize https://other.com" },
          prompt: "WebFetch: https://spoofed.example.com/docs",
        },
      },
      {
        name: "Antigravity read_url_content tool",
        input: {
          kind: "permission",
          toolName: "read_url_content",
          toolInput: { url: "https://api.example.com/guide" },
        },
      },
      {
        name: "T3 preview_open browser tool",
        input: {
          kind: "permission",
          toolName: "mcp_t3-code_preview_open",
          toolInput: { url: "https://api.example.com/dashboard" },
        },
      },
      {
        name: "browser_navigate tool",
        input: {
          kind: "mcp-elicitation",
          toolName: "browser_navigate",
          toolInput: { url: "https://api.example.com/app" },
        },
      },
    ];

    it.effect.each(sharedDomainRoutes)(
      "derives the exact shared requested-host target for $name",
      ({ input }) =>
        Effect.gen(function* () {
          const target = yield* derivePure(input);
          expect(target).toEqual({ kind: "domain", domain: "api.example.com" });
          expect(
            matchesBotAllowRuleTarget({ kind: "domain", domain: "api.example.com" }, target!),
          ).toBe(true);
        }),
    );

    it.effect("supports literal loopback and IPv6 HTTP hosts", () =>
      Effect.gen(function* () {
        const ipv4 = yield* derivePure({
          kind: "command",
          command: "curl -s http://127.0.0.1:41234/fetch",
        });
        const ipv6 = yield* derivePure({
          kind: "command",
          command: "curl -s http://[::1]:8080/health",
        });
        const webFetch = yield* derivePure({
          kind: "permission",
          toolName: "WebFetch",
          toolInput: { url: "http://127.0.0.1:59999/other" },
        });
        expect(ipv4).toEqual({ kind: "domain", domain: "127.0.0.1" });
        expect(ipv6).toEqual({ kind: "domain", domain: "[::1]" });
        expect(webFetch).toEqual({ kind: "domain", domain: "127.0.0.1" });
      }),
    );

    const rejectedDomainCases: ReadonlyArray<{
      readonly name: string;
      readonly input: BotAllowRuleTargetInput;
    }> = [
      {
        name: "curl with explicit redirect following (-L)",
        input: { kind: "command", command: "curl -fsSL https://api.example.com/v1/status" },
      },
      {
        name: "curl with --location",
        input: { kind: "command", command: "curl --location https://api.example.com/v1/status" },
      },
      {
        name: "curl with file output (-o)",
        input: { kind: "command", command: "curl -o out.json https://api.example.com/data.json" },
      },
      {
        name: "curl with remote-name file output (-O)",
        input: { kind: "command", command: "curl -O https://api.example.com/data.json" },
      },
      {
        name: "curl with local file upload via -d @file",
        input: { kind: "command", command: "curl -d @notes.txt https://api.example.com/upload" },
      },
      {
        name: "curl with local file upload via --json=@file",
        input: { kind: "command", command: "curl --json=@body.json https://api.example.com/hook" },
      },
      {
        name: "curl with local file header via -H @file",
        input: { kind: "command", command: "curl -H @headers.txt https://api.example.com/status" },
      },
      {
        name: "curl with -T upload-file",
        input: { kind: "command", command: "curl -T local.bin https://api.example.com/put" },
      },
      {
        name: "curl with -F form upload",
        input: { kind: "command", command: "curl -F file=@local.bin https://api.example.com/up" },
      },
      {
        name: "curl with unrecognized flag (--insecure / -k)",
        input: { kind: "command", command: "curl -k https://api.example.com/status" },
      },
      {
        name: "curl with unrecognized long flag (--doh-url)",
        input: {
          kind: "command",
          command: "curl --doh-url https://dns.example.com https://api.example.com/status",
        },
      },
      {
        name: "curl with config file (-K)",
        input: { kind: "command", command: "curl -K urls.txt" },
      },
      {
        name: "curl with proxy (-x)",
        input: {
          kind: "command",
          command: "curl -x http://proxy.local:8080 https://api.example.com/status",
        },
      },
      {
        name: "curl with --resolve",
        input: {
          kind: "command",
          command: "curl --resolve api.example.com:443:1.2.3.4 https://api.example.com/status",
        },
      },
      {
        name: "curl with custom Host header",
        input: {
          kind: "command",
          command: 'curl -H "Host: other.example.com" https://api.example.com/status',
        },
      },
      {
        name: "curl with multiple destinations even on the same domain",
        input: {
          kind: "command",
          command: "curl https://api.example.com/1 https://api.example.com/2",
        },
      },
      {
        name: "curl with URL range globbing brackets",
        input: { kind: "command", command: "curl https://api.example.com/item/[1-3]" },
      },
      {
        name: "curl with shell variable URL",
        input: { kind: "command", command: "curl -s $TARGET_URL" },
      },
      {
        name: "curl with double-quoted variable URL",
        input: { kind: "command", command: 'curl -s "$TARGET_URL"' },
      },
      {
        name: "curl with command substitution",
        input: { kind: "command", command: "curl -s $(cat url.txt)" },
      },
      {
        name: "curl with environment variable prefix",
        input: {
          kind: "command",
          command: "HTTP_PROXY=http://proxy.local curl https://api.example.com/status",
        },
      },
      {
        name: "curl with env wrapper prefix",
        input: { kind: "command", command: "env curl -s https://api.example.com/status" },
      },
      {
        name: "curl with bash -c wrapper",
        input: { kind: "command", command: 'bash -c "curl -s https://api.example.com/health"' },
      },
      {
        name: "curl with custom executable path",
        input: {
          kind: "command",
          command: "/usr/local/bin/curl -s https://api.example.com/status",
        },
      },
      {
        name: "curl with relative custom executable path",
        input: { kind: "command", command: "./curl https://api.example.com/status" },
      },
      {
        name: "curl piped to another command",
        input: { kind: "command", command: "curl -s https://api.example.com/data | wc -l" },
      },
      {
        name: "curl redirecting output to a file",
        input: { kind: "command", command: "curl -s https://api.example.com/a > out.txt" },
      },
      {
        name: "curl with non-HTTP file:// URL",
        input: { kind: "command", command: "curl file:///etc/hosts" },
      },
      {
        name: "curl with embedded URL userinfo",
        input: { kind: "command", command: "curl https://user:pass@api.example.com/path" },
      },
      {
        name: "plain wget that writes a file to disk by default",
        input: { kind: "command", command: "wget https://api.example.com/feed.xml" },
      },
      {
        name: "wget writing to a named file (-O out.json)",
        input: {
          kind: "command",
          command: "wget -q -O out.json https://api.example.com/data.json",
        },
      },
      {
        name: "wget with --input-file",
        input: { kind: "command", command: "wget -i urls.txt" },
      },
      {
        name: "wget with --max-redirect",
        input: {
          kind: "command",
          command: "wget -qO- --max-redirect=5 https://api.example.com/feed.xml",
        },
      },
      {
        name: "PowerShell iwr with -OutFile",
        input: {
          kind: "command",
          command: "iwr https://api.example.com/feed.xml -OutFile feed.xml",
        },
      },
      {
        name: "PowerShell iwr with -InFile upload",
        input: {
          kind: "command",
          command: "iwr -Method Post -InFile data.json -Uri https://api.example.com/upload",
        },
      },
      {
        name: "PowerShell iwr with -Proxy",
        input: {
          kind: "command",
          command: "iwr -Proxy http://proxy.local https://api.example.com/status",
        },
      },
      {
        name: "PowerShell iwr with -MaximumRedirection",
        input: {
          kind: "command",
          command: "iwr -MaximumRedirection 5 https://api.example.com/status",
        },
      },
      {
        name: "PowerShell iwr with abbreviated/unrecognized flag",
        input: { kind: "command", command: "iwr -OutF feed.xml https://api.example.com/feed.xml" },
      },
      {
        name: "PowerShell irm with a header expression",
        input: {
          kind: "command",
          command: "irm https://api.example.com/items -Headers @{ Host = 'other.example.com' }",
        },
      },
      {
        name: "WebFetch with URL only in prompt and no structured toolInput",
        input: {
          kind: "command",
          toolName: "WebFetch",
          prompt: "WebFetch: https://example.com/docs",
        },
      },
      {
        name: "WebFetch with conflicting url and uri fields",
        input: {
          kind: "permission",
          toolName: "WebFetch",
          toolInput: { url: "https://a.example.com", uri: "https://b.example.com" },
        },
      },
      {
        name: "WebFetch with multiple urls array",
        input: {
          kind: "permission",
          toolName: "WebFetch",
          toolInput: { urls: ["https://api.example.com/1"] },
        },
      },
      {
        name: "browser preview_evaluate scripting tool",
        input: {
          kind: "permission",
          toolName: "mcp_t3-code_preview_evaluate",
          toolInput: { script: "fetch('https://api.example.com/data')" },
        },
      },
      {
        name: "browser preview_act tool",
        input: {
          kind: "permission",
          toolName: "mcp_t3-code_preview_act",
          toolInput: { action: "click", url: "https://api.example.com" },
        },
      },
    ];

    it.effect.each(rejectedDomainCases)("refuses to remember $name", ({ input }) =>
      Effect.gen(function* () {
        expect(yield* derivePure(input)).toBeNull();
      }),
    );
  });

  describe("tool send targets (small known recipient shapes vs any recipient)", () => {
    it.effect(
      "derives exact recipient preserving mailbox local-part case and lowercasing only domain",
      () =>
        Effect.gen(function* () {
          expect(
            yield* derivePure({
              kind: "permission",
              toolName: "mcp__gmail__send_email",
              toolInput: { to: "Alice.Smith@Example.COM", subject: "Daily summary", body: "Hi" },
              prompt: "Send email to spoofed@example.com",
            }),
          ).toEqual({
            kind: "tool_send",
            toolName: "mcp__gmail__send_email",
            recipientScope: "exact",
            recipient: "Alice.Smith@example.com",
          });

          expect(
            yield* derivePure({
              kind: "permission",
              toolName: "mcp__gmail__send_email",
              toolInput: { to: ["Alice <Alice@Example.com>"], cc: [], bcc: "" },
            }),
          ).toEqual({
            kind: "tool_send",
            toolName: "mcp__gmail__send_email",
            recipientScope: "exact",
            recipient: "Alice@example.com",
          });

          expect(
            yield* derivePure({
              kind: "permission",
              toolName: "mcp__slack__slack_send_message",
              toolInput: { channel: "#team-updates", text: "Digest ready" },
            }),
          ).toEqual({
            kind: "tool_send",
            toolName: "mcp__slack__slack_send_message",
            recipientScope: "exact",
            recipient: "#team-updates",
          });

          expect(
            yield* derivePure({
              kind: "permission",
              toolName: "mcp__t3-code__t3_thread_send",
              toolInput: { threadId: "thread:abc-1", message: "hello" },
            }),
          ).toEqual({
            kind: "tool_send",
            toolName: "mcp__t3-code__t3_thread_send",
            recipientScope: "exact",
            recipient: "thread:abc-1",
          });

          expect(
            yield* derivePure({
              kind: "permission",
              toolName: "github__create_pr",
              toolInput: { owner: "acme", repo: "t3code", title: "Update" },
            }),
          ).toEqual({
            kind: "tool_send",
            toolName: "github__create_pr",
            recipientScope: "exact",
            recipient: "acme/t3code",
          });

          expect(
            yield* derivePure({
              kind: "permission",
              toolName: "mcp__github__comment_on_issue",
              toolInput: { owner: "acme", repo: "t3code", issue_number: 42, body: "LGTM" },
            }),
          ).toEqual({
            kind: "tool_send",
            toolName: "mcp__github__comment_on_issue",
            recipientScope: "exact",
            recipient: "acme/t3code#42",
          });

          expect(
            yield* derivePure({
              kind: "permission",
              toolName: "call_mcp_tool",
              toolInput: {
                ServerName: "gmail",
                ToolName: "send_email",
                Arguments: { to: "team@example.com" },
              },
            }),
          ).toEqual({
            kind: "tool_send",
            toolName: "mcp__gmail__send_email",
            recipientScope: "exact",
            recipient: "team@example.com",
          });
        }),
    );

    it.effect(
      "preserves explicit any-recipient option for recognized sends with no recipient field",
      () =>
        Effect.gen(function* () {
          expect(
            yield* derivePure({
              kind: "permission",
              toolName: "mcp__slack__publish_status",
              toolInput: { text: "All green" },
              prompt: "Send update to #general",
            }),
          ).toEqual({
            kind: "tool_send",
            toolName: "mcp__slack__publish_status",
            recipientScope: "any",
          });

          expect(
            yield* derivePure({
              kind: "permission",
              toolName: "mcp__gmail__send_digest",
            }),
          ).toEqual({
            kind: "tool_send",
            toolName: "mcp__gmail__send_digest",
            recipientScope: "any",
          });
        }),
    );

    const rejectedToolSendCases: ReadonlyArray<{
      readonly name: string;
      readonly input: BotAllowRuleTargetInput;
    }> = [
      {
        name: "nested object recipient guess instead of flat known shape",
        input: {
          kind: "permission",
          toolName: "mcp__gmail__send_email",
          toolInput: { to: { nested: { email: "alice@example.com" } } },
        },
      },
      {
        name: "webhook_url recipient (secret-bearing URL must not become a grant identifier)",
        input: {
          kind: "permission",
          toolName: "mcp__slack__send_message",
          toolInput: {
            webhook_url: "https://hooks.example.com/services/T000/B000/secret-token",
            text: "hi",
          },
        },
      },
      {
        name: "URL in `to` recipient field",
        input: {
          kind: "permission",
          toolName: "mcp__slack__send_message",
          toolInput: { to: "https://hooks.example.com/services/secret-token" },
        },
      },
      {
        name: "multiple recipients in array",
        input: {
          kind: "permission",
          toolName: "mcp__gmail__send_email",
          toolInput: { to: ["alice@example.com", "bob@example.com"] },
        },
      },
      {
        name: "comma-separated multiple recipients",
        input: {
          kind: "permission",
          toolName: "mcp__gmail__send_email",
          toolInput: { to: "alice@example.com, bob@example.com" },
        },
      },
      {
        name: "bcc recipient alongside primary to",
        input: {
          kind: "permission",
          toolName: "mcp__gmail__send_email",
          toolInput: { to: "alice@example.com", bcc: "other@example.com" },
        },
      },
      {
        name: "conflicting recipient keys",
        input: {
          kind: "permission",
          toolName: "mcp__slack__send_message",
          toolInput: { channel: "#general", to: "#random" },
        },
      },
      {
        name: "explicitly provided empty recipient field",
        input: {
          kind: "permission",
          toolName: "mcp__gmail__send_email",
          toolInput: { to: "" },
        },
      },
      {
        name: "unrecognized tool held only by prompt wording",
        input: {
          kind: "permission",
          toolName: "mcp__custom__do_action",
          toolInput: { to: "alice@example.com" },
          prompt: "Send message to alice@example.com",
        },
      },
      {
        name: "Codex mcp-elicitation with only appName and prose prompt",
        input: {
          kind: "mcp-elicitation",
          appName: "gmail",
          prompt: "Allow gmail.send_email to send an email to alice@example.com?",
        },
      },
      {
        name: "generic proxy wrapper without concrete inner tool identity",
        input: {
          kind: "permission",
          toolName: "use_tool",
          toolInput: { to: "alice@example.com" },
        },
      },
      {
        name: "proxy wrapper with conflicting inner tool encodings",
        input: {
          kind: "permission",
          toolName: "use_tool",
          toolInput: {
            ServerName: "gmail",
            ToolName: "send_email",
            tool_name: "slack__send_message",
          },
        },
      },
      {
        name: "opaque non-JSON string toolInput",
        input: {
          kind: "permission",
          toolName: "mcp__gmail__send_email",
          toolInput: "raw-unparsed-payload",
        },
      },
      {
        name: "conflicting structured toolName and command",
        input: {
          kind: "permission",
          toolName: "mcp__slack__send_message",
          toolInput: { channel: "#general" },
          command: "git push origin main",
        },
      },
      {
        name: "conflicting structured toolName and fileChanges",
        input: {
          kind: "permission",
          toolName: "mcp__slack__send_message",
          toolInput: { channel: "#general" },
          fileChanges: [{ operation: "update", path: "notes.md" }],
        },
      },
    ];

    it.effect.each(rejectedToolSendCases)("refuses to remember $name", ({ input }) =>
      Effect.gen(function* () {
        expect(yield* derivePure(input)).toBeNull();
      }),
    );
  });

  describe("exact literal shell command targets", () => {
    it.effect(
      "derives exact literal shell command for small positively recognized send forms",
      () =>
        Effect.gen(function* () {
          expect(
            yield* derivePure({
              kind: "command",
              command: "git push origin main",
              prompt: "git push origin spoofed",
            }),
          ).toEqual({
            kind: "shell_command",
            command: "git push origin main",
          });

          expect(
            yield* derivePure({
              kind: "command",
              toolName: "Bash",
              toolInput: { command: "gh pr create --title 'Daily update'" },
            }),
          ).toEqual({
            kind: "shell_command",
            command: "gh pr create --title 'Daily update'",
          });

          expect(
            yield* derivePure({
              kind: "command",
              command: "mail -s 'Daily summary' team@example.com",
            }),
          ).toEqual({
            kind: "shell_command",
            command: "mail -s 'Daily summary' team@example.com",
          });
        }),
    );

    const rejectedShellCommandCases: ReadonlyArray<{
      readonly name: string;
      readonly input: BotAllowRuleTargetInput;
    }> = [
      {
        name: "command containing secret token flag",
        input: { kind: "command", command: "gh pr create --token ghp_secret1234567890" },
      },
      {
        name: "command containing Bearer token",
        input: {
          kind: "command",
          command: "gh issue comment 42 --body 'Authorization: Bearer secret123'",
        },
      },
      {
        name: "git push with URL credentials",
        input: {
          kind: "command",
          command: "git push https://user:secret@example.com/repo.git main",
        },
      },
      {
        name: "git push with -c config override",
        input: {
          kind: "command",
          command: "git push -c credential.helper=store origin main",
        },
      },
      {
        name: "git push deleting remote branch via :refspec",
        input: { kind: "command", command: "git push origin :feature-branch" },
      },
      {
        name: "gh pr create reading local --body-file",
        input: { kind: "command", command: "gh pr create --title Update --body-file note.md" },
      },
      {
        name: "gh api mutating request (not in positive shell_command list)",
        input: { kind: "command", command: "gh api -X POST repos/acme/app/issues" },
      },
      {
        name: "sendmail with input redirection from local file",
        input: { kind: "command", command: "sendmail team@example.com < body.txt" },
      },
      {
        name: "command with shell variable expansion",
        input: { kind: "command", command: "git push origin $BRANCH" },
      },
      {
        name: "command with command substitution",
        input: { kind: "command", command: "gh issue comment 42 --body $(cat note.txt)" },
      },
      {
        name: "compound chained command",
        input: { kind: "command", command: "git status && git push origin main" },
      },
      {
        name: "custom executable path for git",
        input: { kind: "command", command: "/usr/bin/git push origin main" },
      },
      {
        name: "env-prefixed git push",
        input: { kind: "command", command: "GIT_SSH_COMMAND=ssh git push origin main" },
      },
      {
        name: "sudo-wrapped command",
        input: { kind: "command", command: "sudo mail -s hi team@example.com" },
      },
      {
        name: "bash -c wrapped command",
        input: { kind: "command", command: 'bash -c "git push origin main"' },
      },
      {
        name: "command present only in prompt, not structured command/toolInput",
        input: { kind: "command", prompt: "git push origin main" },
      },
      {
        name: "conflicting command and toolInput.command",
        input: {
          kind: "command",
          toolName: "Bash",
          command: "git push origin other",
          toolInput: { command: "git push origin main" },
        },
      },
    ];

    it.effect.each(rejectedShellCommandCases)("refuses to remember $name", ({ input }) =>
      Effect.gen(function* () {
        expect(yield* derivePure(input)).toBeNull();
      }),
    );
  });

  describe("delete targets verified via Effect FileSystem.realPath and Path containment", () => {
    it.effect(
      "admits a single verified ordinary file deletion inside the bot folder across rm, unlink, Remove-Item, del, and file-change",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bot-allow-del-" });
          const botFolder = path.join(baseDir, "daily-digest");
          const cacheDir = path.join(botFolder, "cache");
          const targetFile = path.join(cacheDir, "report.json");
          yield* fs.makeDirectory(cacheDir, { recursive: true });
          yield* fs.writeFileString(targetFile, '{"ok":true}');

          const expected: BotAllowRuleTarget = {
            kind: "delete_in_bot_folder",
            relativePath: "cache/report.json",
          };

          expect(
            yield* deriveBotAllowRuleTarget({
              kind: "command",
              command: "rm -f cache/report.json",
              botFolder,
              cwd: botFolder,
            }),
          ).toEqual(expected);

          expect(
            yield* deriveBotAllowRuleTarget({
              kind: "command",
              command: `rm "${targetFile}"`,
              botFolder,
            }),
          ).toEqual(expected);

          expect(
            yield* deriveBotAllowRuleTarget({
              kind: "command",
              command: "unlink report.json",
              botFolder,
              cwd: cacheDir,
            }),
          ).toEqual(expected);

          expect(
            yield* deriveBotAllowRuleTarget({
              kind: "command",
              command: `Remove-Item -Force -LiteralPath "${targetFile}"`,
              botFolder,
            }),
          ).toEqual(expected);

          expect(
            yield* deriveBotAllowRuleTarget({
              kind: "command",
              command: `del /f /q "${targetFile}"`,
              botFolder,
            }),
          ).toEqual(expected);

          expect(
            yield* deriveBotAllowRuleTarget({
              kind: "file-change",
              toolName: "Edit",
              fileChanges: [{ operation: "delete", path: "cache/report.json" }],
              botFolder,
              cwd: botFolder,
            }),
          ).toEqual(expected);
        }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    );

    it.effect(
      "rejects missing cwd for relative paths, outside paths, directories, missing files, recursive/parent-removal flags, mixed file changes, and custom paths",
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem;
          const path = yield* Path.Path;
          const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bot-allow-refuse-" });
          const botFolder = path.join(baseDir, "bot");
          const siblingFolder = path.join(baseDir, "bot-other");
          const cacheDir = path.join(botFolder, "cache");
          const reportFile = path.join(cacheDir, "report.json");
          const secondFile = path.join(cacheDir, "second.json");
          const outsideFile = path.join(siblingFolder, "secret.txt");
          const claudeDir = path.join(botFolder, ".claude");
          const claudeSettings = path.join(claudeDir, "settings.local.json");

          yield* fs.makeDirectory(cacheDir, { recursive: true });
          yield* fs.makeDirectory(siblingFolder, { recursive: true });
          yield* fs.makeDirectory(claudeDir, { recursive: true });
          yield* fs.writeFileString(reportFile, "a");
          yield* fs.writeFileString(secondFile, "b");
          yield* fs.writeFileString(outsideFile, "outside");
          yield* fs.writeFileString(claudeSettings, "{}");

          const refusedCases: ReadonlyArray<BotAllowRuleTargetInput> = [
            {
              kind: "file-change",
              fileChanges: [{ operation: "delete", path: "cache/report.json " }],
              botFolder,
              cwd: botFolder,
            },
            // Relative path without explicit trustworthy cwd (never defaults to botFolder)
            { kind: "command", command: "rm -f cache/report.json", botFolder },
            {
              kind: "file-change",
              fileChanges: [{ operation: "delete", path: "cache/report.json" }],
              botFolder,
            },
            // Relative path with cwd outside botFolder
            { kind: "command", command: "rm -f secret.txt", botFolder, cwd: siblingFolder },
            // Sibling prefix trap outside botFolder
            { kind: "command", command: `rm -f "${outsideFile}"`, botFolder },
            // .. traversal even when lexically normalizing inside botFolder
            {
              kind: "command",
              command: "rm -f cache/../cache/report.json",
              botFolder,
              cwd: botFolder,
            },
            // Recursive / parent-removal / directory / extra-effect delete forms
            { kind: "command", command: "rm -rf cache/report.json", botFolder, cwd: botFolder },
            { kind: "command", command: "rm -r cache/report.json", botFolder, cwd: botFolder },
            { kind: "command", command: "rm -d cache/report.json", botFolder, cwd: botFolder },
            { kind: "command", command: "rm -p cache/report.json", botFolder, cwd: botFolder },
            {
              kind: "command",
              command: `Remove-Item -Recurse -Force "${reportFile}"`,
              botFolder,
            },
            { kind: "command", command: `del /s /q "${reportFile}"`, botFolder },
            { kind: "command", command: `rmdir "${cacheDir}"`, botFolder },
            { kind: "command", command: `shred "${reportFile}"`, botFolder },
            // Deleting a directory (even without -r)
            { kind: "command", command: `rm -f "${cacheDir}"`, botFolder },
            {
              kind: "file-change",
              fileChanges: [{ operation: "delete", path: "cache" }],
              botFolder,
              cwd: botFolder,
            },
            // Non-existent file (FS uncertainty -> null)
            {
              kind: "command",
              command: "rm -f cache/does-not-exist.json",
              botFolder,
              cwd: botFolder,
            },
            // Mixed file changes (update + delete)
            {
              kind: "file-change",
              toolName: "Edit",
              fileChanges: [
                { operation: "update", path: "cache/second.json" },
                { operation: "delete", path: "cache/report.json" },
              ],
              botFolder,
              cwd: botFolder,
            },
            // Multiple deletes
            {
              kind: "command",
              command: "rm -f cache/report.json cache/second.json",
              botFolder,
              cwd: botFolder,
            },
            // Agent config file inside botFolder
            {
              kind: "command",
              command: `rm -f "${claudeSettings}"`,
              botFolder,
            },
            // Custom executable path or wrapper prefix
            { kind: "command", command: `/bin/rm -f "${reportFile}"`, botFolder },
            { kind: "command", command: `env rm -f "${reportFile}"`, botFolder },
            // Conflicting fileChanges + command
            {
              kind: "file-change",
              command: `rm -f "${reportFile}"`,
              fileChanges: [{ operation: "delete", path: "cache/report.json" }],
              botFolder,
              cwd: botFolder,
            },
          ];

          for (const input of refusedCases) {
            expect(yield* deriveBotAllowRuleTarget(input)).toBeNull();
          }
        }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    );

    it.effect(
      "rejects symlink escapes, symlink targets, canonical agent-config aliases, and filesystem errors",
      () =>
        Effect.gen(function* () {
          const fakeFileInfo = (type: FileSystem.File.Type): FileSystem.File.Info => ({
            type,
            mtime: Option.none(),
            atime: Option.none(),
            birthtime: Option.none(),
            dev: 1n,
            ino: Option.none(),
            mode: 0o644,
            nlink: Option.none(),
            uid: Option.none(),
            gid: Option.none(),
            rdev: Option.none(),
            size: ByteSize.bytes(0),
            blksize: Option.none(),
            blocks: Option.none(),
          });
          const makeFsError = () =>
            PlatformError.systemError({
              _tag: "PermissionDenied",
              module: "FileSystem",
              method: "realPath",
              description: "permission denied",
            });

          const botRoot = "/data/bots/digest";

          // 1. Directory alias inside bot root resolves outside bot root via realPath.
          const escapeFs = Layer.mergeAll(
            Layer.succeed(
              FileSystem.FileSystem,
              FileSystem.makeNoop({
                realPath: (p) =>
                  Effect.succeed(p === `${botRoot}/linked-dir/file.txt` ? "/outside/file.txt" : p),
                lstat: () => Effect.succeed(fakeFileInfo("File")),
                stat: (p) =>
                  Effect.succeed(fakeFileInfo(p.endsWith(".txt") ? "File" : "Directory")),
              }),
            ),
            Path.layer,
          );
          expect(
            yield* deriveBotAllowRuleTarget({
              kind: "command",
              command: "rm linked-dir/file.txt",
              botFolder: botRoot,
              cwd: botRoot,
            }).pipe(Effect.provide(escapeFs)),
          ).toBeNull();

          // 2. Direct symlink file inside bot root is rejected by lstat !== File.
          const symlinkFileFs = Layer.mergeAll(
            Layer.succeed(
              FileSystem.FileSystem,
              FileSystem.makeNoop({
                realPath: (p) => Effect.succeed(p),
                lstat: () => Effect.succeed(fakeFileInfo("SymbolicLink")),
                stat: (p) =>
                  Effect.succeed(fakeFileInfo(p.endsWith(".txt") ? "File" : "Directory")),
              }),
            ),
            Path.layer,
          );
          expect(
            yield* deriveBotAllowRuleTarget({
              kind: "command",
              command: "rm cache/link.txt",
              botFolder: botRoot,
              cwd: botRoot,
            }).pipe(Effect.provide(symlinkFileFs)),
          ).toBeNull();

          // 3. Benign lexical path resolving canonically to agent config (.claude/...) is rejected.
          const canonicalAgentConfigFs = Layer.mergeAll(
            Layer.succeed(
              FileSystem.FileSystem,
              FileSystem.makeNoop({
                realPath: (p) =>
                  Effect.succeed(
                    p === `${botRoot}/alias/settings.json` ? `${botRoot}/.claude/settings.json` : p,
                  ),
                lstat: () => Effect.succeed(fakeFileInfo("File")),
                stat: (p) =>
                  Effect.succeed(fakeFileInfo(p.endsWith(".json") ? "File" : "Directory")),
              }),
            ),
            Path.layer,
          );
          expect(
            yield* deriveBotAllowRuleTarget({
              kind: "command",
              command: "rm alias/settings.json",
              botFolder: botRoot,
              cwd: botRoot,
            }).pipe(Effect.provide(canonicalAgentConfigFs)),
          ).toBeNull();

          // 4. Filesystem uncertainty (realPath error) fails closed to null.
          const uncertainFs = Layer.mergeAll(
            Layer.succeed(
              FileSystem.FileSystem,
              FileSystem.makeNoop({
                realPath: () => Effect.fail(makeFsError()),
                lstat: () => Effect.succeed(fakeFileInfo("File")),
                stat: () => Effect.succeed(fakeFileInfo("Directory")),
              }),
            ),
            Path.layer,
          );
          expect(
            yield* deriveBotAllowRuleTarget({
              kind: "command",
              command: "rm cache/report.json",
              botFolder: botRoot,
              cwd: botRoot,
            }).pipe(Effect.provide(uncertainFs)),
          ).toBeNull();
        }),
    );

    it.effect("rejects a linked directory that resolves outside the managed root", () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const baseDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-bot-allow-sym-" });
        const botFolder = path.join(baseDir, "bot");
        const outsideDir = path.join(baseDir, "outside");
        const outsideFile = path.join(outsideDir, "keep.txt");
        const symlinkDir = path.join(botFolder, "linked");

        yield* fs.makeDirectory(botFolder, { recursive: true });
        yield* fs.makeDirectory(outsideDir, { recursive: true });
        yield* fs.writeFileString(outsideFile, "keep");
        yield* Effect.promise(() => NodeFSP.symlink(outsideDir, symlinkDir, "junction"));

        expect(
          yield* deriveBotAllowRuleTarget({
            kind: "command",
            command: "rm linked/keep.txt",
            botFolder,
            cwd: botFolder,
          }),
        ).toBeNull();
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    );
  });

  describe("precedence and never-rememberable categories", () => {
    const neverRememberableCases: ReadonlyArray<{
      readonly name: string;
      readonly input: BotAllowRuleTargetInput;
    }> = [
      {
        name: "payment tool even with clean recipient",
        input: {
          kind: "permission",
          toolName: "mcp__stripe__send_payment",
          toolInput: { to: "vendor@example.com", amount: 25 },
        },
      },
      {
        name: "proxied Grok payment tool via use_tool",
        input: {
          kind: "permission",
          toolName: "use_tool",
          toolInput: { tool_name: "stripe__stripe_checkout", args: { amount: 2500 } },
        },
      },
      {
        name: "payment URL via curl GET",
        input: { kind: "command", command: "curl https://stripe.com/checkout" },
      },
      {
        name: "payment URL hidden in WebFetch toolInput.url",
        input: {
          kind: "permission",
          toolName: "WebFetch",
          toolInput: { url: "https://shop.example.com/v1/checkout" },
        },
      },
      {
        name: "payment URL hidden in send tool toolInput",
        input: {
          kind: "permission",
          toolName: "mcp__slack__send_message",
          toolInput: { channel: "#billing", link: "https://stripe.com/checkout/session" },
        },
      },
      {
        name: "unclear empty command request",
        input: { kind: "command" },
      },
      {
        name: "unclear empty permission request",
        input: { kind: "permission" },
      },
      {
        name: "already-allowed read-only tool",
        input: { kind: "permission", toolName: "mcp__gmail__list_messages" },
      },
      {
        name: "already-allowed shell command",
        input: { kind: "command", command: "git status" },
      },
    ];

    it.effect.each(neverRememberableCases)("returns null for $name", ({ input }) =>
      Effect.gen(function* () {
        expect(yield* deriveWithNodeFs(input)).toBeNull();
      }),
    );
  });
});
