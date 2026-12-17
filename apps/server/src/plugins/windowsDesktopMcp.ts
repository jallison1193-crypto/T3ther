// oxlint-disable effecttsgo/node-builtin-import -- Bind an approval to the exact JSON arguments and server configuration.
import * as NodeCrypto from "node:crypto";
import { WINDOWS_DESKTOP_SERVER_NAME, WINDOWS_DESKTOP_TOOLS } from "@t3tools/shared/toolActivity";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Predicate from "effect/Predicate";
import * as Schema from "effect/Schema";
import { McpSchema } from "effect/ai";

import { WINDOWS_DESKTOP_APPROVAL_PREFIX } from "../bots/botActionPolicy.ts";
import * as McpClientInput from "../mcp/McpClientInput.ts";

type WindowsDesktopTool = (typeof WINDOWS_DESKTOP_TOOLS)[number];

const loc = { type: "array", items: { type: "integer" }, minItems: 2, maxItems: 2 };
const toggle = { type: "boolean" };
const captureProperties = {
  use_annotation: toggle,
  region: { ...loc, minItems: 4, maxItems: 4 },
};

const tools = {
  Snapshot: {
    description:
      "List open Windows desktop windows and inspect the visible UI tree and coordinates. Set use_vision to include an image.",
    properties: { ...captureProperties, use_vision: toggle, use_ui_tree: toggle },
    required: [],
  },
  Screenshot: {
    description: "Capture an image of the Windows desktop or a screen region.",
    properties: captureProperties,
    required: [],
  },
  Click: {
    description: "Click one Windows desktop coordinate [x, y] after the user approves this call.",
    properties: { loc, button: { type: "string", enum: ["left", "right", "middle"] } },
    required: ["loc"],
  },
  Type: {
    description:
      "Type text at a Windows desktop coordinate [x, y] after the user approves this call. Set clear to replace the field contents.",
    properties: { loc, text: { type: "string", maxLength: 500 }, clear: toggle },
    required: ["loc", "text"],
  },
  Scroll: {
    description: "Scroll at a Windows desktop coordinate [x, y] after the user approves this call.",
    properties: {
      loc,
      type: { type: "string", enum: ["vertical", "horizontal"] },
      direction: { type: "string", enum: ["up", "down", "left", "right"] },
      wheel_times: { type: "integer", minimum: 1, maximum: 10 },
    },
    required: ["loc"],
  },
  ControlStatus: {
    description:
      "Read desktop control status. Set release to return control after the user approves this call.",
    properties: { release: toggle },
    required: [],
  },
} satisfies Record<
  WindowsDesktopTool,
  {
    readonly description: string;
    readonly properties: Record<string, unknown>;
    readonly required: ReadonlyArray<string>;
  }
>;

export function windowsDesktopTool(serverName: string, toolName: string) {
  if (serverName !== WINDOWS_DESKTOP_SERVER_NAME || !Object.hasOwn(tools, toolName)) return null;
  const { description, properties, required } = tools[toolName as WindowsDesktopTool];
  return {
    description,
    inputSchema: { type: "object", properties, required, additionalProperties: false },
  };
}

const error = (message: string) =>
  new McpSchema.CallToolResult({ isError: true, content: [{ type: "text", text: message }] });
const encodeApprovalArgs = Schema.encodeUnknownOption(Schema.fromJsonString(Schema.Unknown));

export const approveWindowsDesktopCall = Effect.fn("PluginMcpProxy.approveWindowsDesktopCall")(
  function* (serverName: string, toolName: string, configKey: string, args: unknown) {
    const tool = windowsDesktopTool(serverName, toolName);
    if (tool === null || !Predicate.isObject(args) || Array.isArray(args)) {
      return error("Invalid Windows Desktop tool call.");
    }
    const entries = Object.entries(args);
    const { properties, required } = tool.inputSchema;
    if (
      entries.some(([key]) => !Object.hasOwn(properties, key)) ||
      required.some((key) => !Object.hasOwn(args, key))
    ) {
      return error("Use only the arguments listed in the Windows Desktop tool schema.");
    }

    if (toolName === "Snapshot" || toolName === "Screenshot") return;
    if (toolName === "ControlStatus") {
      if (args.release === undefined || args.release === false) return;
      if (args.release !== true) return error("Release must be a boolean.");
    } else if (
      !Array.isArray(args.loc) ||
      args.loc.length !== 2 ||
      !args.loc.every(Number.isSafeInteger)
    ) {
      return error("Supply exactly two integer screen coordinates.");
    }

    if (
      toolName === "Type" &&
      (typeof args.text !== "string" ||
        args.text.length > 500 ||
        /[\u0000-\u001f\u007f]/u.test(args.text))
    ) {
      return error("Enter up to 500 characters of single-line text.");
    }
    if (
      toolName === "Scroll" &&
      args.wheel_times !== undefined &&
      (typeof args.wheel_times !== "number" ||
        !Number.isInteger(args.wheel_times) ||
        args.wheel_times < 1 ||
        args.wheel_times > 10)
    ) {
      return error("Scroll by 1 to 10 wheel steps.");
    }

    const encoded = encodeApprovalArgs(
      Object.fromEntries(entries.sort(([left], [right]) => left.localeCompare(right))),
    );
    if (Option.isNone(encoded)) return error("Invalid Windows Desktop arguments.");
    const params = encoded.value;
    const message = `${WINDOWS_DESKTOP_APPROVAL_PREFIX} ${toolName} ${params}\nRequest ${NodeCrypto.randomUUID()}`;
    const runtimeApproval = yield* McpClientInput.askRuntimeApproval(message);
    if (runtimeApproval !== undefined) {
      return runtimeApproval
        ? undefined
        : error("This Windows Desktop action needs one-time approval in T3.");
    }
    const state = NodeCrypto.createHash("sha256")
      .update(`${configKey}\0${toolName}\0${params}`)
      .digest("hex");
    const answer = yield* McpClientInput.askApproval({
      key: "windows-desktop",
      state,
      message,
      requireAppApproval: true,
    });
    if (answer !== "accepted")
      return error("This Windows Desktop action needs one-time approval in T3.");
  },
);
