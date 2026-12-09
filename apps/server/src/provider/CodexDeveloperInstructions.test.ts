import * as NodeAssert from "node:assert/strict";
import { describe, it } from "vite-plus/test";

import {
  buildCodexAdditionalContext,
  buildCodexProjectInstructionsAdditionalContext,
  CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES,
} from "./CodexDeveloperInstructions.ts";

describe("buildCodexAdditionalContext", () => {
  describe.each([
    { model: "custom-model", modelName: "Custom 🦊 Model", reasoningEffort: "xhigh" },
  ])("with runtime $model", (runtime) => {
    it.each([{ browser: true, device: true }])(
      "keeps every entry within Codex's per-entry cap with tools %j",
      (availability) => {
        const context = buildCodexAdditionalContext(runtime, availability);

        for (const [key, entry] of Object.entries(context)) {
          // Codex counts ceil(UTF-8 bytes / 4) tokens, excluding keys and wrappers.
          const bytes = Buffer.byteLength(entry.value, "utf8");
          const limit = CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES;
          NodeAssert.ok(
            bytes <= limit,
            `${key}: ${bytes} UTF-8 bytes exceeds Codex's ${limit}-byte per-entry cap by ${bytes - limit} bytes; split the instructions into separate entries to avoid silent truncation`,
          );
        }
      },
    );
  });
});

describe("Codex project instructions context", () => {
  it("chunks formatted instructions under the per-entry byte cap with stable keys", () => {
    NodeAssert.deepEqual(buildCodexProjectInstructionsAdditionalContext(undefined), {});

    const body = "🦊".repeat(1_200); // > 4,000 UTF-8 bytes
    const context = buildCodexProjectInstructionsAdditionalContext(body);
    const entries = Object.entries(context);
    NodeAssert.ok(entries.length >= 2);
    NodeAssert.equal(entries[0]?.[0], "t3_code_project_instructions_01");
    NodeAssert.equal(entries[1]?.[0], "t3_code_project_instructions_02");
    for (const [, entry] of entries) {
      NodeAssert.equal(entry.kind, "application");
      NodeAssert.ok(
        Buffer.byteLength(entry.value, "utf8") <= CODEX_ADDITIONAL_CONTEXT_VALUE_MAX_BYTES,
      );
      NodeAssert.ok(entry.value.isWellFormed());
    }
    NodeAssert.equal(entries.map(([, entry]) => entry.value).join(""), body);
  });
});
