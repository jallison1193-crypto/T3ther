import { describe, expect, it } from "vite-plus/test";

import { classifyToolActivity, isComputerUseTool, mergeToolActivityData } from "./toolActivity.ts";

describe("toolActivity", () => {
  it("classifies from kind and toolName without sniffing titles", () => {
    expect(classifyToolActivity({ data: { kind: "read" } })).toBe("read");
    expect(classifyToolActivity({ data: { toolName: "Grep" } })).toBe("search");
    expect(classifyToolActivity({ data: { toolName: "Read" } })).toBe("read");
    for (const toolName of ["github.read_file", "mongodb.find", "mcp__github__read_file"]) {
      expect(classifyToolActivity({ data: { toolName } })).toBe("other");
    }
    expect(classifyToolActivity({ title: "Find", data: {} })).toBe("other");
  });

  it("keeps the previous rawInput when a later update is empty and replaces it otherwise", () => {
    expect(
      mergeToolActivityData({ rawInput: { path: "src/a.ts" } }, { rawInput: {}, kind: "read" }),
    ).toEqual({
      rawInput: { path: "src/a.ts" },
      kind: "read",
    });
    expect(
      mergeToolActivityData({ rawInput: { path: "src/a.ts" } }, { rawInput: { startLine: 4 } }),
    ).toEqual({ rawInput: { startLine: 4 } });
  });

  it.each([
    [{ toolName: "mcp__computer-use__screenshot" }, true],
    [{ toolName: "mcp__remote-devices__computer_batch" }, true],
    [{ toolName: "computer" }, true],
    [{ toolName: "cua_repl.js" }, true],
    [{ toolName: "mcp__cua_repl__js" }, true],
    [{ toolName: "computer-use.screenshot" }, true],
    [{ toolName: "computer-use_screenshot" }, true],
    [{ toolName: "computer_use.click" }, true],
    [{ toolName: "remote-devices.computer_screenshot" }, true],
    [{ toolName: "t3-code.plugin_windows-desktop_desktop__Snapshot" }, true],
    [{ toolName: "mcp__t3-code__plugin_windows-desktop_desktop__Click" }, true],
    [{ toolName: "mcp__other__plugin_windows-desktop_desktop__Click" }, false],
    [{ toolName: "t3-code.plugin_other_desktop__Click" }, false],
    [{ toolName: "chrome.click", toolSource: { kind: "computer" } }, true],
    [{ toolName: "mcp__remote-devices__list_devices" }, false],
    [{ toolName: "mcp__github__computer_search" }, false],
    [{ toolName: "computer_vision.describe" }, false],
    [{ toolName: "computer-user.lookup" }, false],
    [{ toolName: "mcp__playwright__browser_click", toolSource: { kind: "browser" } }, false],
    [{ toolName: "Bash" }, false],
    [{ toolName: null }, false],
    [{}, false],
  ])("reads %j as computer use: %s", (activity, expected) => {
    expect(isComputerUseTool(activity)).toBe(expected);
  });
});
