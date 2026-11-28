import type { BotAllowRuleTarget } from "@t3tools/contracts";
import { isWindowsDesktopProxyTool } from "@t3tools/shared/toolActivity";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

import { isWithinRoot } from "../workspace/KnownWorkspaces.ts";
import {
  type BotActionRequest,
  DELETE_FILE_OPERATIONS,
  classifyBotAction,
  classifyWords,
  isAgentSettingsPath,
  isPayUrl,
  isShellToolName,
  isWebFetchUrlToolWords,
  tokenizeActionWords,
  WINDOWS_DESKTOP_APPROVAL_PREFIX,
} from "./botActionPolicy.ts";

export interface BotAllowRuleTargetInput extends BotActionRequest {
  readonly toolInput?: unknown;
  /** Absolute path to the bot's own managed folder (e.g. `project.workspaceRoot`). */
  readonly botFolder?: string | null | undefined;
  /** Actual working directory for relative delete paths; never defaulted to `botFolder`. */
  readonly cwd?: string | null | undefined;
}

const MAX_RECIPIENT_LENGTH = 200;
const MAX_SCAN_DEPTH = 4;

const PROXY_TOOL_NAMES = new Set(["use_tool", "call_mcp_tool", "mcp_tool", "invoke_tool"]);
const BARE_COMMAND_PATTERN = /^[A-Za-z][A-Za-z0-9._-]*$/;
const HTTP_METHOD_PATTERN = /^[A-Za-z]{2,16}$/;
const NUMERIC_ARG_PATTERN = /^\d+(?:\.\d+)?$/;
const WINDOWS_NO_ESCAPE_COMMANDS = new Set([
  "del",
  "erase",
  "remove-item",
  "ri",
  "invoke-webrequest",
  "iwr",
  "invoke-restmethod",
  "irm",
]);

const CURL_BOOL_SHORT = new Set(["s", "S", "f", "i", "I", "G", "v"]);
const CURL_BOOL_LONG = new Set([
  "--silent",
  "--show-error",
  "--fail",
  "--fail-with-body",
  "--include",
  "--head",
  "--get",
  "--verbose",
  "--compressed",
]);

const WGET_STDOUT_FLAGS = new Set(["-O-", "--output-document=-", "-qO-", "-SqO-", "-qSO-"]);
const WGET_STDOUT_NEXT_FLAGS = new Set(["-O", "--output-document", "-qO", "-SqO", "-qSO"]);

const DIRECT_RECIPIENT_KEYS = new Set([
  "to",
  "recipient",
  "recipients",
  "cc",
  "bcc",
  "channel",
  "channel_id",
  "channelid",
  "chat_id",
  "chatid",
  "thread_id",
  "threadid",
  "conversation_id",
  "conversationid",
]);
const REPO_OWNER_KEYS = new Set(["owner", "org"]);
const REPO_NAME_KEYS = new Set(["repo", "repository"]);
const REPO_NUMBER_KEYS = new Set([
  "issue_number",
  "issuenumber",
  "pull_number",
  "pullnumber",
  "pr_number",
  "prnumber",
]);
const PATH_CHECK_KEYS = new Set(["path", "file_path", "filepath", "target_path", "targetpath"]);

const EMAIL_PATTERN = /^([^@\s<>,;]+)@([^@\s<>,;]+\.[^@\s<>,;]+)$/;
const DISPLAY_EMAIL_PATTERN = /^[^<>\r\n]*<\s*([^@\s<>,;]+)@([^@\s<>,;]+\.[^@\s<>,;]+)\s*>$/;

const SECRET_FLAG_NAMES = new Set([
  "--token",
  "--password",
  "--passwd",
  "--secret",
  "--api-key",
  "--apikey",
  "--auth",
  "--bearer",
]);
const GIT_PUSH_DISALLOWED_FLAGS = new Set([
  "-c",
  "--config",
  "--exec",
  "--upload-pack",
  "--receive-pack",
  "-o",
  "--push-option",
  "-f",
  "--force",
  "--force-with-lease",
  "--force-if-includes",
  "-d",
  "--delete",
]);
const GH_DISALLOWED_FLAGS = new Set([
  "-f",
  "-h",
  "--field",
  "--raw-field",
  "--input",
  "--body-file",
  "--notes-file",
  "--header",
]);
const MAIL_DISALLOWED_FLAGS = new Set(["-a", "--attach", "--content-filename"]);

const SECRET_TEXT_PATTERN =
  /(?:\b(?:authorization|x-api-key|cookie)\s*:|\b(?:bearer|basic)\s+\S|https?:\/\/[^/\s@]+@|[?&](?:token|key|api_key|apikey|secret|password|auth|access_token)=|\b(?:token|secret|password|passwd|api_key|apikey|access_token|private_key)\s*=|\b(?:ghp|gho|ghu|ghs|github_pat|xoxb|xoxp|xoxa)_[A-Za-z0-9_-]+|\bsk(?:_live|_test|-)[A-Za-z0-9_-]{8,}|\b(?:AIza[0-9A-Za-z_-]{16,}|AKIA[0-9A-Z]{16}))/i;

function hasControlChar(value: string): boolean {
  for (let i = 0; i < value.length; i++) {
    const code = value.charCodeAt(i);
    if (code <= 0x1f || code === 0x7f) return true;
  }
  return false;
}

function isRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function flagNameOf(arg: string, sep = "="): string {
  const idx = arg.indexOf(sep);
  return (idx === -1 ? arg : arg.slice(0, idx)).toLowerCase();
}

function readFlagValue(
  args: ReadonlyArray<string>,
  index: number,
  sep: "=" | ":",
): { readonly name: string; readonly value: string | undefined; readonly consumedNext: boolean } {
  const arg = args[index]!;
  const idx = arg.indexOf(sep);
  if (idx !== -1) {
    return { name: arg.slice(0, idx), value: arg.slice(idx + 1), consumedNext: false };
  }
  return { name: arg, value: args[index + 1], consumedNext: true };
}

function parseStructuredToolInput(toolInput: unknown): {
  readonly record: Readonly<Record<string, unknown>> | undefined;
  readonly opaque: boolean;
} {
  if (toolInput === undefined || toolInput === null) return { record: undefined, opaque: false };
  if (isRecord(toolInput)) return { record: toolInput, opaque: false };
  if (typeof toolInput === "string") {
    const trimmed = toolInput.trim();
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

function hasUnsafeToolInputValue(value: unknown, depth = 0, parentKey = ""): boolean {
  if (depth > MAX_SCAN_DEPTH) return true;
  if (value === null || value === undefined) return false;
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (trimmed.length === 0) return false;
    if (/^https?:\/\//i.test(trimmed) && isPayUrl(trimmed)) return true;
    return PATH_CHECK_KEYS.has(parentKey.toLowerCase()) && isAgentSettingsPath(trimmed);
  }
  if (Array.isArray(value)) {
    return value.some((item) => hasUnsafeToolInputValue(item, depth + 1, parentKey));
  }
  if (isRecord(value)) {
    return Object.entries(value).some(([key, entry]) =>
      hasUnsafeToolInputValue(entry, depth + 1, key),
    );
  }
  return false;
}

function parseHttpDomain(raw: string): string | null {
  const trimmed = raw.trim();
  if (!/^https?:\/\//i.test(trimmed)) return null;
  if (/[\s$`{}<>]/.test(trimmed) || hasControlChar(trimmed) || isPayUrl(trimmed)) return null;
  try {
    const parsed = new URL(trimmed);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    if (parsed.username.length > 0 || parsed.password.length > 0) return null;
    // Reject curl URL globbing brackets in path/query/hash while keeping IPv6 host literals.
    if (/[[\]]/.test(`${parsed.pathname}${parsed.search}${parsed.hash}`)) return null;
    const hostname = parsed.hostname.toLowerCase().replace(/\.$/, "");
    return hostname.length > 0 && !/[\s{}]/.test(hostname) ? hostname : null;
  } catch {
    return null;
  }
}

interface ParsedSimpleCommand {
  readonly bin: string;
  readonly args: ReadonlyArray<string>;
}

/**
 * Parse a single, unprefixed shell command with no shell operators, redirections,
 * variable/command substitutions, environment assignments, or custom executable paths.
 */
function parseSimpleShellCommand(command: string): ParsedSimpleCommand | null {
  const trimmed = command.trim();
  // Provider requests do not consistently identify the shell that will interpret the command.
  if (!trimmed || hasControlChar(trimmed) || /[;&|<>()$`^!]|%[^%\s]+%/.test(trimmed)) return null;

  const rawBin = /^(\S+)/.exec(trimmed)?.[1];
  if (rawBin === undefined || !BARE_COMMAND_PATTERN.test(rawBin)) return null;
  const binLower = rawBin.toLowerCase();
  const baseBin = binLower.endsWith(".exe") ? binLower.slice(0, -4) : binLower;
  const isWindowsNoEscape = WINDOWS_NO_ESCAPE_COMMANDS.has(baseBin);

  const tokens: string[] = [];
  let current = "";
  let quote: "'" | '"' | null = null;
  let hasToken = false;

  for (let i = 0; i < trimmed.length; i++) {
    const ch = trimmed[i]!;
    if (!isWindowsNoEscape && quote === null && ch === "\\") {
      return null;
    }
    if (quote !== null) {
      if (ch === quote) {
        quote = null;
        continue;
      }
      if (ch === "\\" && /["'\\]/.test(trimmed[i + 1] ?? "")) return null;
      current += ch;
      hasToken = true;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      hasToken = true;
      continue;
    }
    if (ch === "{" || ch === "}" || ch === "*") return null;
    if (!hasToken && (ch === "#" || ch === "~")) return null;
    if (/\s/.test(ch)) {
      if (hasToken) {
        tokens.push(current);
        current = "";
        hasToken = false;
      }
      continue;
    }
    current += ch;
    hasToken = true;
  }

  if (quote !== null) return null;
  if (hasToken) tokens.push(current);
  return tokens.length > 0 ? { bin: baseBin, args: tokens.slice(1) } : null;
}

const isHostHeader = (value: string | undefined) =>
  value !== undefined && /^\s*host\s*:/i.test(value);

const isValidHeader = (value: string | undefined) =>
  value !== undefined && value.length > 0 && !value.startsWith("@") && !isHostHeader(value);

function extractCurlDomain(args: ReadonlyArray<string>): string | null {
  let domain: string | null = null;
  let urlCount = 0;
  let endOfFlags = false;

  const recordUrl = (raw: string | undefined): boolean => {
    if (raw === undefined) return false;
    const parsed = parseHttpDomain(raw);
    if (parsed === null) return false;
    urlCount += 1;
    domain = parsed;
    return urlCount === 1;
  };

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (!endOfFlags && arg === "--") {
      endOfFlags = true;
      continue;
    }
    if (!endOfFlags && arg.startsWith("--")) {
      if (CURL_BOOL_LONG.has(arg)) continue;
      const { name, value, consumedNext } = readFlagValue(args, i, "=");
      if (name === "--url") {
        if (!recordUrl(value)) return null;
      } else if (name === "--request") {
        if (value === undefined || !HTTP_METHOD_PATTERN.test(value)) return null;
      } else if (name === "--header") {
        if (!isValidHeader(value)) return null;
      } else if (name === "--data" || name === "--json") {
        if (value === undefined || value.startsWith("@") || value === "-") return null;
      } else if (name === "--data-raw" || name === "--user-agent") {
        if (value === undefined) return null;
      } else if (name === "--max-time" || name === "--connect-timeout") {
        if (value === undefined || !NUMERIC_ARG_PATTERN.test(value)) return null;
      } else {
        return null;
      }
      if (consumedNext) i += 1;
      continue;
    }
    if (!endOfFlags && arg.startsWith("-") && arg.length > 1) {
      const cluster = arg.slice(1);
      for (let c = 0; c < cluster.length; c++) {
        const flag = cluster[c]!;
        if (CURL_BOOL_SHORT.has(flag)) continue;
        const inline = cluster.slice(c + 1);
        const value = inline.length > 0 ? inline : args[i + 1];
        if (flag === "X") {
          if (value === undefined || !HTTP_METHOD_PATTERN.test(value)) return null;
        } else if (flag === "H") {
          if (!isValidHeader(value)) return null;
        } else if (flag === "d") {
          if (value === undefined || value.startsWith("@") || value === "-") return null;
        } else if (flag === "A") {
          if (value === undefined) return null;
        } else if (flag === "m") {
          if (value === undefined || !NUMERIC_ARG_PATTERN.test(value)) return null;
        } else {
          return null;
        }
        if (inline.length === 0) i += 1;
        break;
      }
      continue;
    }
    if (!recordUrl(arg)) return null;
  }

  return urlCount === 1 ? domain : null;
}

function extractWgetDomain(args: ReadonlyArray<string>): string | null {
  let domain: string | null = null;
  let urlCount = 0;
  let noFileOutput = false;
  let endOfFlags = false;

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (!endOfFlags && arg === "--") {
      endOfFlags = true;
      continue;
    }
    if (!endOfFlags && arg.startsWith("-")) {
      if (arg === "-q" || arg === "--quiet" || arg === "-S" || arg === "--server-response") {
        continue;
      }
      if (arg === "--spider" || WGET_STDOUT_FLAGS.has(arg)) {
        noFileOutput = true;
        continue;
      }
      if (WGET_STDOUT_NEXT_FLAGS.has(arg)) {
        if (args[i + 1] !== "-") return null;
        noFileOutput = true;
        i += 1;
        continue;
      }
      const { name, value, consumedNext } = readFlagValue(args, i, "=");
      if (name === "--header") {
        if (value === undefined || isHostHeader(value)) return null;
      } else if (name === "--method") {
        if (value === undefined || !HTTP_METHOD_PATTERN.test(value)) return null;
      } else if (
        name === "--post-data" ||
        name === "--body-data" ||
        name === "-U" ||
        name === "--user-agent"
      ) {
        if (value === undefined) return null;
      } else if (name === "-T" || name === "--timeout") {
        if (value === undefined || !NUMERIC_ARG_PATTERN.test(value)) return null;
      } else {
        return null;
      }
      if (consumedNext) i += 1;
      continue;
    }

    const parsed = parseHttpDomain(arg);
    if (parsed === null) return null;
    urlCount += 1;
    domain = parsed;
    if (urlCount > 1) return null;
  }

  return noFileOutput && urlCount === 1 ? domain : null;
}

function extractPowerShellWebDomain(args: ReadonlyArray<string>): string | null {
  let domain: string | null = null;
  let urlCount = 0;

  const recordUrl = (raw: string | undefined): boolean => {
    if (raw === undefined) return false;
    const parsed = parseHttpDomain(raw);
    if (parsed === null) return false;
    urlCount += 1;
    domain = parsed;
    return urlCount === 1;
  };

  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg.startsWith("-")) {
      const { name, value, consumedNext } = readFlagValue(args, i, ":");
      const param = name.toLowerCase();
      if (param === "-usebasicparsing" && consumedNext) continue;
      if (param === "-uri") {
        if (!recordUrl(value)) return null;
      } else if (param === "-method") {
        if (value === undefined || !HTTP_METHOD_PATTERN.test(value)) return null;
      } else if (param === "-timeoutsec") {
        if (value === undefined || !NUMERIC_ARG_PATTERN.test(value)) return null;
      } else if (param === "-body" || param === "-contenttype" || param === "-useragent") {
        if (value === undefined) return null;
      } else {
        return null;
      }
      if (consumedNext) i += 1;
      continue;
    }

    if (!recordUrl(arg)) return null;
  }

  return urlCount === 1 ? domain : null;
}

function extractSingleDeleteFileArg(parsed: ParsedSimpleCommand): string | null {
  const targets: string[] = [];

  if (parsed.bin === "rm" || parsed.bin === "unlink") {
    let endOfFlags = false;
    for (const arg of parsed.args) {
      if (!endOfFlags && arg === "--") {
        endOfFlags = true;
        continue;
      }
      if (!endOfFlags && arg.startsWith("-")) {
        if (parsed.bin === "rm" && (arg === "-f" || arg === "--force")) continue;
        return null;
      }
      targets.push(arg);
    }
  } else if (parsed.bin === "del" || parsed.bin === "erase") {
    for (const arg of parsed.args) {
      const lower = arg.toLowerCase();
      if (lower === "/f" || lower === "/q") continue;
      if (lower.startsWith("/")) return null;
      targets.push(arg);
    }
  } else if (parsed.bin === "remove-item" || parsed.bin === "ri") {
    for (let i = 0; i < parsed.args.length; i++) {
      const arg = parsed.args[i]!;
      if (arg.startsWith("-")) {
        const { name, value, consumedNext } = readFlagValue(parsed.args, i, ":");
        const param = name.toLowerCase();
        if (param === "-force" && consumedNext) continue;
        if (param === "-path" || param === "-literalpath") {
          if (value === undefined) return null;
          targets.push(value);
          if (consumedNext) i += 1;
          continue;
        }
        return null;
      }
      targets.push(arg);
    }
  } else {
    return null;
  }

  return targets.length === 1 ? (targets[0] ?? null) : null;
}

function strictRelativeWithinRoot(path: Path.Path, root: string, candidate: string): string | null {
  if (!isWithinRoot(path, candidate, root)) return null;
  const relative = path.relative(root, candidate);
  if (relative === "" || relative === ".") return null;
  const normalized = relative.replaceAll(path.sep, "/");
  return normalized.length > 0 &&
    normalized !== "." &&
    normalized !== ".." &&
    !normalized.startsWith("../")
    ? normalized
    : null;
}

const verifyOrdinaryFileDeleteInBotFolder = Effect.fn(
  "botAllowRuleTarget.verifyOrdinaryFileDeleteInBotFolder",
)(function* (input: {
  readonly rawTarget: string;
  readonly botFolder: string | null | undefined;
  readonly cwd: string | null | undefined;
}) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const safeRealPath = (p: string) => fileSystem.realPath(p).pipe(Effect.orElseSucceed(() => null));
  const safeStat = (p: string) => fileSystem.stat(p).pipe(Effect.orElseSucceed(() => null));
  const safeLstat = (p: string) => fileSystem.lstat(p).pipe(Effect.orElseSucceed(() => null));

  const botFolder = input.botFolder;
  if (!botFolder || !path.isAbsolute(botFolder) || hasControlChar(botFolder)) return null;

  const rawTarget = input.rawTarget;
  if (
    rawTarget.trim().length === 0 ||
    rawTarget !== rawTarget.trim() ||
    hasControlChar(rawTarget) ||
    /[*?[\]{}$%`]/.test(rawTarget) ||
    rawTarget.startsWith("~") ||
    rawTarget.startsWith("\\\\?\\") ||
    rawTarget.startsWith("\\\\.\\") ||
    /^[A-Za-z]:(?![\\/])/.test(rawTarget) ||
    (/^[A-Za-z]:[\\/]/.test(botFolder) && /^[\\/](?![\\/])/.test(rawTarget)) ||
    rawTarget.split(/[\\/]+/).some((segment) => segment === "..") ||
    isAgentSettingsPath(rawTarget)
  ) {
    return null;
  }

  const lexicalRoot = path.resolve(botFolder);

  let lexicalTarget: string;
  if (path.isAbsolute(rawTarget)) {
    lexicalTarget = path.resolve(rawTarget);
  } else {
    const rawCwd = input.cwd;
    if (!rawCwd || !path.isAbsolute(rawCwd) || hasControlChar(rawCwd)) return null;
    const lexicalCwd = path.resolve(rawCwd);
    const canonicalCwd = yield* safeRealPath(lexicalCwd);
    const cwdInfo = canonicalCwd === null ? null : yield* safeStat(canonicalCwd);
    if (cwdInfo === null || cwdInfo.type !== "Directory") return null;
    lexicalTarget = path.resolve(lexicalCwd, rawTarget);
  }

  const lexicalRelative = strictRelativeWithinRoot(path, lexicalRoot, lexicalTarget);
  if (
    lexicalRelative === null ||
    isAgentSettingsPath(lexicalRelative) ||
    isAgentSettingsPath(lexicalTarget)
  ) {
    return null;
  }

  const canonicalRoot = yield* safeRealPath(lexicalRoot);
  const rootInfo = canonicalRoot === null ? null : yield* safeStat(canonicalRoot);
  if (canonicalRoot === null || rootInfo === null || rootInfo.type !== "Directory") return null;

  const targetLstat = yield* safeLstat(lexicalTarget);
  if (targetLstat === null || targetLstat.type !== "File") return null;

  const canonicalTarget = yield* safeRealPath(lexicalTarget);
  const targetStat = canonicalTarget === null ? null : yield* safeStat(canonicalTarget);
  if (canonicalTarget === null || targetStat === null || targetStat.type !== "File") return null;

  const canonicalRelative = strictRelativeWithinRoot(path, canonicalRoot, canonicalTarget);
  if (
    canonicalRelative === null ||
    isAgentSettingsPath(canonicalRelative) ||
    isAgentSettingsPath(canonicalTarget)
  ) {
    return null;
  }

  return canonicalRelative;
});

function isAllowedLiteralShellSend(parsed: ParsedSimpleCommand, command: string): boolean {
  if (SECRET_TEXT_PATTERN.test(command)) return false;
  if (parsed.args.some((arg) => SECRET_FLAG_NAMES.has(flagNameOf(arg)))) return false;

  if (parsed.bin === "git") {
    if (parsed.args[0]?.toLowerCase() !== "push") return false;
    return parsed.args
      .slice(1)
      .every((arg) => !GIT_PUSH_DISALLOWED_FLAGS.has(flagNameOf(arg)) && !arg.startsWith(":"));
  }

  if (parsed.bin === "gh") {
    const group = parsed.args[0]?.toLowerCase();
    const action = parsed.args[1]?.toLowerCase();
    const recognized =
      (group === "pr" &&
        (action === "create" ||
          action === "comment" ||
          action === "review" ||
          action === "merge" ||
          action === "close")) ||
      (group === "issue" && (action === "create" || action === "comment" || action === "close")) ||
      (group === "release" && action === "create");
    return (
      recognized && parsed.args.slice(2).every((arg) => !GH_DISALLOWED_FLAGS.has(flagNameOf(arg)))
    );
  }

  if (parsed.bin === "mail" || parsed.bin === "mailx") {
    return (
      parsed.args.length > 0 &&
      parsed.args.every((arg) => !MAIL_DISALLOWED_FLAGS.has(flagNameOf(arg)))
    );
  }

  return false;
}

const deriveShellTarget = Effect.fn("botAllowRuleTarget.deriveShellTarget")(function* (
  command: string,
  category: "send" | "delete",
  input: BotAllowRuleTargetInput,
) {
  const parsed = parseSimpleShellCommand(command);
  if (parsed === null) return null;

  if (
    parsed.bin === "curl" ||
    parsed.bin === "wget" ||
    parsed.bin === "invoke-webrequest" ||
    parsed.bin === "iwr" ||
    parsed.bin === "invoke-restmethod" ||
    parsed.bin === "irm"
  ) {
    if (category !== "send") return null;
    const domain =
      parsed.bin === "curl"
        ? extractCurlDomain(parsed.args)
        : parsed.bin === "wget"
          ? extractWgetDomain(parsed.args)
          : extractPowerShellWebDomain(parsed.args);
    return domain === null ? null : ({ kind: "domain", domain } satisfies BotAllowRuleTarget);
  }

  if (category === "delete") {
    const rawTarget = extractSingleDeleteFileArg(parsed);
    if (rawTarget === null) return null;
    const relativePath = yield* verifyOrdinaryFileDeleteInBotFolder({
      rawTarget,
      botFolder: input.botFolder,
      cwd: input.cwd,
    });
    return relativePath === null
      ? null
      : ({ kind: "delete_in_bot_folder", relativePath } satisfies BotAllowRuleTarget);
  }

  return isAllowedLiteralShellSend(parsed, command)
    ? ({ kind: "shell_command", command } satisfies BotAllowRuleTarget)
    : null;
});

function resolveConcreteToolCall(
  rawToolName: string,
  toolInput: unknown,
): { readonly toolName: string; readonly toolInput: unknown } | null {
  const trimmed = rawToolName.trim();
  if (trimmed.length === 0) return null;
  if (!PROXY_TOOL_NAMES.has(trimmed.toLowerCase())) return { toolName: trimmed, toolInput };

  const record = parseStructuredToolInput(toolInput).record;
  if (record === undefined) return null;

  const serverName = typeof record.ServerName === "string" ? record.ServerName.trim() : "";
  const innerToolName = typeof record.ToolName === "string" ? record.ToolName.trim() : "";
  const grokToolName = typeof record.tool_name === "string" ? record.tool_name.trim() : "";
  if ((serverName.length > 0 || innerToolName.length > 0) && grokToolName.length > 0) return null;

  if (serverName.length > 0 && innerToolName.length > 0) {
    return { toolName: `mcp__${serverName}__${innerToolName}`, toolInput: record.Arguments };
  }
  if (grokToolName.length > 0) {
    if (record.args !== undefined && record.arguments !== undefined) return null;
    return { toolName: grokToolName, toolInput: record.args ?? record.arguments };
  }
  return null;
}

function resolveStructuredCommand(
  input: BotAllowRuleTargetInput,
  toolInputRecord: Readonly<Record<string, unknown>> | undefined,
  hasNonShellTool: boolean,
): { readonly command: string | null; readonly conflict: boolean } {
  const direct = input.command?.trim() ?? "";
  if (hasNonShellTool) return { command: null, conflict: direct.length > 0 };

  let fromInput = "";
  if (toolInputRecord !== undefined) {
    const candidates: string[] = [];
    for (const raw of [toolInputRecord.command, toolInputRecord.cmd, toolInputRecord.CommandLine]) {
      if (raw === undefined || raw === null) continue;
      if (typeof raw !== "string") return { command: null, conflict: true };
      const trimmed = raw.trim();
      if (trimmed.length > 0) candidates.push(trimmed);
    }
    if (new Set(candidates).size > 1) return { command: null, conflict: true };
    fromInput = candidates[0] ?? "";
  }

  if (direct.length > 0 && fromInput.length > 0 && direct !== fromInput) {
    return { command: null, conflict: true };
  }
  const resolved = direct.length > 0 ? direct : fromInput;
  return { command: resolved.length > 0 ? resolved : null, conflict: false };
}

function extractToolInputDomain(
  toolInputRecord: Readonly<Record<string, unknown>> | undefined,
): string | null {
  if (toolInputRecord === undefined) return null;
  let domain: string | null = null;
  let foundUrl = false;

  for (const [key, value] of Object.entries(toolInputRecord)) {
    const lower = key.toLowerCase();
    if (lower === "urls" || lower === "uris") return null;
    if (lower !== "url" && lower !== "uri") continue;
    if (typeof value !== "string") return null;
    const parsed = parseHttpDomain(value);
    if (parsed === null || (foundUrl && domain !== parsed)) return null;
    domain = parsed;
    foundUrl = true;
  }

  return foundUrl ? domain : null;
}

function normalizeRecipientScalar(raw: string): string | null {
  const trimmed = raw.trim();
  if (
    trimmed.length === 0 ||
    trimmed.length > MAX_RECIPIENT_LENGTH ||
    hasControlChar(trimmed) ||
    trimmed.includes("://") ||
    SECRET_TEXT_PATTERN.test(trimmed)
  ) {
    return null;
  }

  const parts = trimmed
    .split(/[,;]/)
    .map((part) => part.trim())
    .filter((part) => part.length > 0);
  if (parts.length !== 1) return null;

  const single = parts[0]!;
  const emailMatch = DISPLAY_EMAIL_PATTERN.exec(single) ?? EMAIL_PATTERN.exec(single);
  if (emailMatch?.[1] !== undefined && emailMatch[2] !== undefined) {
    return `${emailMatch[1]}@${emailMatch[2].toLowerCase()}`;
  }
  return single;
}

function extractFlatRecipients(value: unknown): ReadonlyArray<string> | null {
  if (typeof value === "string") {
    const normalized = normalizeRecipientScalar(value);
    return normalized === null ? null : [normalized];
  }
  if (typeof value === "number" && Number.isInteger(value)) return [String(value)];
  if (!Array.isArray(value) || value.length === 0) return null;

  const collected: string[] = [];
  for (const item of value) {
    if (typeof item === "string") {
      const normalized = normalizeRecipientScalar(item);
      if (normalized === null) return null;
      collected.push(normalized);
    } else if (typeof item === "number" && Number.isInteger(item)) {
      collected.push(String(item));
    } else {
      return null;
    }
  }
  return collected;
}

function parseRepoSlugPart(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (
    trimmed.length === 0 ||
    /\s/.test(trimmed) ||
    trimmed.includes("://") ||
    hasControlChar(trimmed)
  ) {
    return null;
  }
  return trimmed;
}

function extractToolSendRecipient(
  toolInputRecord: Readonly<Record<string, unknown>> | undefined,
): { readonly kind: "exact"; readonly recipient: string } | { readonly kind: "any" } | null {
  if (toolInputRecord === undefined) return { kind: "any" };

  const recipients = new Set<string>();
  let sawRecipientKey = false;
  let ownerValue: string | undefined;
  let repoValue: string | undefined;
  let numberValue: string | undefined;

  for (const [key, value] of Object.entries(toolInputRecord)) {
    const lower = key.toLowerCase();
    if (lower === "webhook" || lower === "webhook_url" || lower === "webhookurl") {
      if (value !== undefined && value !== null) return null;
      continue;
    }
    if (value === undefined || value === null) continue;

    if (DIRECT_RECIPIENT_KEYS.has(lower)) {
      const isOptionalCopy = lower === "cc" || lower === "bcc";
      if (
        isOptionalCopy &&
        ((typeof value === "string" && value.trim().length === 0) ||
          (Array.isArray(value) && value.length === 0))
      ) {
        continue;
      }
      sawRecipientKey = true;
      const extracted = extractFlatRecipients(value);
      if (extracted === null || extracted.length === 0) return null;
      for (const item of extracted) recipients.add(item);
    } else if (REPO_OWNER_KEYS.has(lower)) {
      sawRecipientKey = true;
      const parsed = parseRepoSlugPart(value);
      if (parsed === null || (ownerValue !== undefined && ownerValue !== parsed)) return null;
      ownerValue = parsed;
    } else if (REPO_NAME_KEYS.has(lower)) {
      sawRecipientKey = true;
      const parsed = parseRepoSlugPart(value);
      if (parsed === null || (repoValue !== undefined && repoValue !== parsed)) return null;
      repoValue = parsed;
    } else if (REPO_NUMBER_KEYS.has(lower)) {
      sawRecipientKey = true;
      const parsed =
        typeof value === "number" && Number.isInteger(value) && value > 0
          ? String(value)
          : typeof value === "string" && /^\d+$/.test(value.trim())
            ? value.trim()
            : null;
      if (parsed === null || (numberValue !== undefined && numberValue !== parsed)) return null;
      numberValue = parsed;
    }
  }

  if (ownerValue !== undefined || repoValue !== undefined || numberValue !== undefined) {
    if (ownerValue !== undefined && repoValue === undefined) return null;
    const baseRepo =
      repoValue !== undefined
        ? ownerValue !== undefined && !repoValue.includes("/")
          ? `${ownerValue}/${repoValue}`
          : repoValue
        : undefined;
    recipients.add(
      baseRepo !== undefined && numberValue !== undefined
        ? `${baseRepo}#${numberValue}`
        : baseRepo !== undefined
          ? baseRepo
          : `#${numberValue}`,
    );
  }

  if (!sawRecipientKey) return { kind: "any" };
  if (recipients.size !== 1) return null;
  const recipient = [...recipients][0];
  return recipient === undefined ? null : { kind: "exact", recipient };
}

/**
 * Derive a narrow allow-rule target from structured approval data using small
 * positively recognized forms and live `FileSystem.realPath` delete verification.
 */
export const deriveBotAllowRuleTarget: (
  input: BotAllowRuleTargetInput,
) => Effect.Effect<BotAllowRuleTarget | null, never, FileSystem.FileSystem | Path.Path> = Effect.fn(
  "botAllowRuleTarget.derive",
)(function* (input) {
  if (input.kind === "mcp-elicitation" && input.prompt?.startsWith(WINDOWS_DESKTOP_APPROVAL_PREFIX))
    return null;
  const parsedRawToolInput = parseStructuredToolInput(input.toolInput);
  if (hasUnsafeToolInputValue(parsedRawToolInput.record ?? input.toolInput)) return null;

  const hasNonShellTool =
    typeof input.toolName === "string" &&
    input.toolName.trim().length > 0 &&
    !isShellToolName(input.toolName);

  const resolvedTool = hasNonShellTool
    ? resolveConcreteToolCall(input.toolName!, input.toolInput)
    : null;
  if (hasNonShellTool && resolvedTool === null) return null;

  const effectiveToolName = resolvedTool?.toolName ?? input.toolName;
  if (isWindowsDesktopProxyTool(effectiveToolName)) return null;
  const effectiveToolInput = resolvedTool !== null ? resolvedTool.toolInput : input.toolInput;
  const parsedEffectiveToolInput =
    resolvedTool !== null ? parseStructuredToolInput(effectiveToolInput) : parsedRawToolInput;
  if (hasUnsafeToolInputValue(parsedEffectiveToolInput.record ?? effectiveToolInput)) return null;

  const commandResolution = resolveStructuredCommand(
    input,
    parsedEffectiveToolInput.record,
    hasNonShellTool,
  );
  if (commandResolution.conflict) return null;
  const structuredCommand = commandResolution.command;

  const hasFileChanges = (input.fileChanges?.length ?? 0) > 0;
  if (hasFileChanges && structuredCommand !== null) return null;
  if (input.kind === "file-change" && structuredCommand !== null) return null;
  if (input.kind === "file-read" && (hasFileChanges || structuredCommand !== null)) return null;

  const classification = classifyBotAction({
    kind: input.kind,
    toolName: effectiveToolName,
    command: structuredCommand ?? input.command,
    prompt: input.prompt,
    appName: input.appName,
    fileChanges: input.fileChanges,
  });

  if (
    classification.decision !== "ask" ||
    (classification.category !== "delete" && classification.category !== "send")
  ) {
    return null;
  }

  if (input.kind === "file-change" || hasFileChanges) {
    if (classification.category !== "delete") return null;
    if (resolvedTool !== null) {
      const toolWords = tokenizeActionWords(resolvedTool.toolName);
      const toolClass = classifyWords(toolWords);
      if (
        toolClass.decision === "block" ||
        isWebFetchUrlToolWords(toolWords) ||
        (toolClass.decision === "ask" && toolClass.category === "send")
      ) {
        return null;
      }
    }
    const fileChanges = input.fileChanges;
    if (!fileChanges || fileChanges.length !== 1) return null;
    const singleChange = fileChanges[0]!;
    if (!DELETE_FILE_OPERATIONS.has(singleChange.operation.trim().toLowerCase())) return null;
    const relativePath = yield* verifyOrdinaryFileDeleteInBotFolder({
      rawTarget: singleChange.path,
      botFolder: input.botFolder,
      cwd: input.cwd,
    });
    return relativePath === null
      ? null
      : ({ kind: "delete_in_bot_folder", relativePath } satisfies BotAllowRuleTarget);
  }

  if (input.kind === "file-read") {
    if (resolvedTool === null || classification.category !== "send") return null;
    if (!isWebFetchUrlToolWords(tokenizeActionWords(resolvedTool.toolName))) return null;
    const domain = extractToolInputDomain(parsedEffectiveToolInput.record);
    return domain === null ? null : ({ kind: "domain", domain } satisfies BotAllowRuleTarget);
  }

  if (resolvedTool === null && structuredCommand !== null) {
    return yield* deriveShellTarget(structuredCommand, classification.category, input);
  }

  if (resolvedTool === null) return null;

  const toolWords = tokenizeActionWords(resolvedTool.toolName);
  const toolClassification = classifyWords(toolWords);
  if (toolClassification.decision === "block") return null;

  if (isWebFetchUrlToolWords(toolWords)) {
    if (classification.category !== "send" || parsedEffectiveToolInput.opaque) return null;
    const domain = extractToolInputDomain(parsedEffectiveToolInput.record);
    return domain === null ? null : ({ kind: "domain", domain } satisfies BotAllowRuleTarget);
  }

  if (
    classification.category !== "send" ||
    toolClassification.decision !== "ask" ||
    toolClassification.category !== "send" ||
    parsedEffectiveToolInput.opaque
  ) {
    return null;
  }

  const recipient = extractToolSendRecipient(parsedEffectiveToolInput.record);
  if (recipient === null) return null;

  return recipient.kind === "exact"
    ? ({
        kind: "tool_send",
        toolName: resolvedTool.toolName,
        recipientScope: "exact",
        recipient: recipient.recipient,
      } satisfies BotAllowRuleTarget)
    : ({
        kind: "tool_send",
        toolName: resolvedTool.toolName,
        recipientScope: "any",
      } satisfies BotAllowRuleTarget);
});
