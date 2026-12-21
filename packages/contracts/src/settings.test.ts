import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";

import { DEFAULT_READ_ALOUD_SETTINGS } from "./readAloud.ts";
import { type CommandId, ProjectId } from "./baseSchemas.ts";
import {
  ProviderDriverKind,
  ProviderInstanceEnvironment,
  ProviderInstanceId,
} from "./providerInstance.ts";
import {
  BOT_PAUSED_REASON,
  BOTS_DISABLED_REASON,
  botTriggerBlockReason,
  isBotPaused,
  isBotProject,
} from "./bot.ts";
import {
  ClientServerSettingsPatch,
  ClientSettingsSchema,
  ClaudeSettings,
  DEFAULT_SERVER_SETTINGS,
  requiredScopesForProjectMutation,
  resolveIdleCompaction,
  resolveProjectProviderInstanceEnabled,
  resolveProviderInstanceEnabled,
  resolveReportedProviderEnabled,
  resolveSidebarModeFilter,
  ServerSettings,
  ServerSettingsPatch,
  withIdleCompaction,
} from "./settings.ts";

const decodeClientSettings = Schema.decodeUnknownSync(ClientSettingsSchema);
const encodeClientSettings = Schema.encodeSync(ClientSettingsSchema);
const decodeServerSettings = Schema.decodeUnknownSync(ServerSettings);
const encodeProviderInstanceEnvironment = Schema.encodeSync(ProviderInstanceEnvironment);
const decodeProviderInstanceEnvironment = Schema.decodeSync(ProviderInstanceEnvironment);
// The environment variable shape builds released before secret references decode.
const decodeStringOnlyEnvironment = Schema.decodeUnknownSync(
  Schema.Array(
    Schema.Struct({ name: Schema.String, value: Schema.String, sensitive: Schema.Boolean }),
  ),
);
const decodeServerSettingsPatch = Schema.decodeUnknownSync(ServerSettingsPatch);
const decodeClientServerSettingsPatch = Schema.decodeUnknownSync(ClientServerSettingsPatch);
const encodeServerSettings = Schema.encodeSync(ServerSettings);
const encodeServerSettingsPatch = Schema.encodeSync(ServerSettingsPatch);
const decodeClaudeSettings = Schema.decodeUnknownSync(ClaudeSettings);

describe("thread sections", () => {
  const id = "2ad737d0-09bd-4d13-8a0a-faa748efade1";

  it("decodes named folders and preserves their IDs and deletion patches", () => {
    expect(decodeServerSettings({}).threadSections).toEqual({});
    const input = { threadSections: { [id]: { name: "  Inbox  " } } };
    const expected = { threadSections: { [id]: { name: "Inbox" } } };
    expect(encodeServerSettings(decodeServerSettings(input))).toMatchObject(expected);
    expect(decodeClientServerSettingsPatch(input)).toEqual(expected);

    const deletion = { threadSections: { [id]: null } };
    expect(encodeServerSettingsPatch(decodeClientServerSettingsPatch(deletion))).toEqual(deletion);
    expect(() => decodeServerSettings(deletion)).toThrow();
  });

  it("round trips scoped members while keeping folder settings patches name-only", () => {
    const members = [{ environmentId: "remote-environment", threadId: "thread-one" }];
    const input = { threadSections: { [id]: { name: "Inbox", members } } };
    expect(encodeServerSettings(decodeServerSettings(input))).toMatchObject(input);
    expect(decodeClientServerSettingsPatch(input)).toEqual({
      threadSections: { [id]: { name: "Inbox" } },
    });
  });

  it.each(["", "  ", "Line\nBreak", "Line\rBreak", "Line\u0085Break", "Line\u2028Break"])(
    "rejects an invalid folder name %j",
    (name) => {
      const input = { threadSections: { [id]: { name } } };
      expect(() => decodeServerSettings(input)).toThrow();
      expect(() => decodeClientServerSettingsPatch(input)).toThrow();
    },
  );
});

describe("html library entries", () => {
  const attachmentId = "thread-one-page.html";

  it("defaults missing entries and preserves overrides and deletion patches", () => {
    expect(decodeServerSettings({}).htmlLibraryEntries).toEqual({});
    const input = {
      htmlLibraryEntries: {
        [attachmentId]: {
          threadId: "thread-one",
          itemId: "item-one",
          title: "  Revenue chart  ",
          pinnedAt: "2026-11-22T00:00:00.000Z",
        },
      },
    };
    const expected = {
      htmlLibraryEntries: {
        [attachmentId]: {
          threadId: "thread-one",
          itemId: "item-one",
          title: "Revenue chart",
          pinnedAt: "2026-11-22T00:00:00.000Z",
        },
      },
    };
    expect(encodeServerSettings(decodeServerSettings(input))).toMatchObject(expected);
    expect(decodeClientServerSettingsPatch(input)).toEqual(expected);

    const deletion = { htmlLibraryEntries: { [attachmentId]: null } };
    expect(encodeServerSettingsPatch(decodeClientServerSettingsPatch(deletion))).toEqual(deletion);
    expect(() => decodeServerSettings(deletion)).toThrow();
  });

  it("defaults plugins to empty and accepts enable and null-delete patches", () => {
    expect(decodeServerSettings({}).plugins).toEqual({});
    const input = { plugins: { "compact-sidebar": { enabled: true } } };
    expect(encodeServerSettings(decodeServerSettings(input))).toMatchObject(input);
    expect(decodeClientServerSettingsPatch(input)).toEqual(input);

    const deletion = { plugins: { "compact-sidebar": null } };
    expect(encodeServerSettingsPatch(decodeClientServerSettingsPatch(deletion))).toEqual(deletion);
    expect(() => decodeServerSettings(deletion)).toThrow();
    expect(() =>
      decodeClientServerSettingsPatch({ plugins: { "Bad Id": { enabled: true } } }),
    ).toThrow();
  });

  it.each(["", "  ", "Line\nBreak", "Line\rBreak", "Line\u2028Break"])(
    "rejects an invalid entry title %j",
    (title) => {
      const input = {
        htmlLibraryEntries: {
          [attachmentId]: { threadId: "thread-one", itemId: "item-one", title },
        },
      };
      expect(() => decodeServerSettings(input)).toThrow();
      expect(() => decodeClientServerSettingsPatch(input)).toThrow();
    },
  );
});

describe("storage cleanup settings", () => {
  it("keeps cleanup disabled for existing installations", () => {
    expect(decodeServerSettings({}).worktreeCleanup).toBeNull();
    expect(decodeServerSettings({}).storageCleanup).toEqual({
      worktreeAfterDays: null,
      worktreeSettledAfterDays: null,
      worktreeOnMerge: false,
      worktreeOnDelete: false,
      worktreeUnchanged: false,
      worktreeKeepWhen: "uncommitted-changes",
      browserArtifactsAfterDays: null,
      logsAfterDays: null,
    });
  });

  it("decodes older custom rules with the default local-file policy", () => {
    const settings = decodeServerSettings({
      worktreeCleanup: {
        mode: "custom",
        rules: {
          worktreeAfterDays: 8,
          worktreeOnMerge: false,
          worktreeOnDelete: false,
          worktreeUnchanged: false,
        },
      },
    });
    expect(settings.worktreeCleanup).toMatchObject({
      rules: { worktreeKeepWhen: "uncommitted-changes" },
    });
    expect(
      decodeServerSettingsPatch({ storageCleanup: { worktreeKeepWhen: "tracked-changes" } }),
    ).toEqual({ storageCleanup: { worktreeKeepWhen: "tracked-changes" } });
    expect(() =>
      decodeServerSettingsPatch({ storageCleanup: { worktreeKeepWhen: "unknown" } }),
    ).toThrow();
  });
});

describe("ServerSettings secret providers", () => {
  it("stores a provider environment secret reference in a layout older builds still decode", () => {
    const providerInstances = (secret: unknown) => ({
      codex: {
        driver: "codex",
        environment: [
          { name: "OPENAI_API_KEY", sensitive: true, value: "", secret },
          { name: "BASE_URL", value: "https://example.test" },
        ],
      },
    });
    const secret = { provider: "personal", reference: "op://Private/OpenAI/credential" };
    const environment = decodeServerSettings({ providerInstances: providerInstances(secret) })
      .providerInstances[ProviderInstanceId.make("codex")]?.environment;
    expect(environment).toEqual([
      { name: "OPENAI_API_KEY", value: secret, sensitive: true },
      { name: "BASE_URL", value: "https://example.test", sensitive: false },
    ]);

    const encoded = encodeProviderInstanceEnvironment(environment ?? []);
    expect(encoded).toEqual([
      { name: "OPENAI_API_KEY", value: "", sensitive: true, secret },
      { name: "BASE_URL", value: "https://example.test", sensitive: false },
    ]);
    expect(decodeProviderInstanceEnvironment(encoded)).toEqual(environment);
    expect(decodeStringOnlyEnvironment(encoded)).toEqual([
      { name: "OPENAI_API_KEY", value: "", sensitive: true },
      { name: "BASE_URL", value: "https://example.test", sensitive: false },
    ]);

    for (const invalid of [
      { provider: "My Vault", reference: "op://a/b/c" },
      { provider: "personal", reference: " " },
      { provider: "personal", reference: "op://Private/OpenAI\n/credential" },
      { provider: "personal", reference: "x".repeat(1025) },
    ]) {
      expect(() =>
        decodeServerSettings({ providerInstances: providerInstances(invalid) }),
      ).toThrow();
    }
  });
});

describe("custom model settings", () => {
  const capabilities = {
    optionDescriptors: [
      {
        id: "effort",
        label: "Reasoning",
        type: "select",
        options: [{ id: "high", label: "High", isDefault: true }],
      },
    ],
  };

  it("accepts legacy bare slugs alongside full entries", () => {
    const decoded = decodeClaudeSettings({
      customModels: ["bare-slug", { slug: "named", name: "Named", capabilities }],
    });
    expect(decoded.customModels).toEqual([
      "bare-slug",
      { slug: "named", name: "Named", capabilities },
    ]);
  });
});

describe("resolveIdleCompaction", () => {
  it("lets a Claude instance override the global default", () => {
    const settings = decodeServerSettings({
      idleCompaction: "off",
      providerInstances: {
        claude_work: { driver: "claudeAgent", config: { idleCompaction: "onReturn" } },
        claude_personal: { driver: "claudeAgent" },
      },
    });
    expect(resolveIdleCompaction(settings, ProviderInstanceId.make("claude_work"))).toBe(
      "onReturn",
    );
    expect(resolveIdleCompaction(settings, ProviderInstanceId.make("claude_personal"))).toBe("off");
    expect(resolveIdleCompaction(settings, ProviderInstanceId.make("claudeAgent"))).toBe("off");
  });

  it("keeps the legacy switch a boolean, as shipped clients decode it", () => {
    const encode = Schema.encodeSync(Schema.toCodecJson(ServerSettings));
    for (const mode of ["onReturn", "beforeCacheExpires", "off"] as const) {
      const encoded = encode(withIdleCompaction(DEFAULT_SERVER_SETTINGS, mode)) as {
        readonly compactIdleThreads: unknown;
        readonly idleCompaction: unknown;
      };
      expect(encoded.compactIdleThreads).toBe(mode === "beforeCacheExpires");
      expect(encoded.idleCompaction).toBe(mode);
    }
  });
});

describe("ClientSettings companion window", () => {
  it("gives settings saved before it the defaults and keeps a chosen placement", () => {
    expect(decodeClientSettings({})).toMatchObject({
      companionWindowEnabled: true,
      companionWindowAlwaysOnTop: true,
      companionWindowPosition: "bottom-right",
      companionWindowSize: "medium",
      companionWindowAutoOpen: true,
      companionWindowAutoHide: true,
      companionWindowClickThrough: true,
    });
    const patch = {
      companionWindowPosition: "left",
      companionWindowSize: "small",
      companionWindowAutoOpen: false,
      companionWindowAutoHide: false,
      companionWindowClickThrough: false,
    };
    expect(decodeClientSettings(patch)).toMatchObject(patch);
  });
});

describe("ClientSettings quit confirmation", () => {
  it.each([
    [true, "hold"],
    [false, "direct"],
  ] as const)("migrates the legacy %s value to %s", (legacyValue, mode) => {
    const settings = decodeClientSettings({ confirmQuit: legacyValue });

    expect(settings.confirmQuit).toBe(mode);
    expect(encodeClientSettings(settings).confirmQuit).toBe(mode);
  });
});

describe("provider enabled defaults", () => {
  it("resolves instance enabled state with explicit false winning", () => {
    const cursor = ProviderDriverKind.make("cursor");
    const codex = ProviderDriverKind.make("codex");
    expect(resolveProviderInstanceEnabled({ driver: cursor, config: {} })).toBe(false);
    expect(resolveProviderInstanceEnabled({ driver: codex, config: {} })).toBe(true);
    expect(
      resolveProviderInstanceEnabled({ driver: ProviderDriverKind.make("ollama"), config: {} }),
    ).toBe(true);
    expect(resolveProviderInstanceEnabled({ driver: cursor, enabled: true, config: {} })).toBe(
      true,
    );
    expect(resolveProviderInstanceEnabled({ driver: codex, enabled: false, config: {} })).toBe(
      false,
    );
    expect(resolveProviderInstanceEnabled({ driver: cursor, config: { enabled: true } })).toBe(
      true,
    );
    expect(
      resolveProviderInstanceEnabled({ driver: cursor, enabled: true, config: { enabled: false } }),
    ).toBe(false);
    expect(
      resolveProviderInstanceEnabled({ driver: codex, enabled: false, config: { enabled: true } }),
    ).toBe(false);
  });
});

describe("ServerSettings.sourceControlWritingStyle", () => {
  it.each([
    { legacy: "", mode: "repo_conventions", customInstructions: "" },
    {
      legacy: "  Prefer concise wording.\nKeep issue references.  ",
      mode: "custom",
      customInstructions: "Prefer concise wording.\nKeep issue references.",
    },
  ])("normalizes legacy writing style $legacy in snapshots only", ({ legacy, ...expected }) => {
    const style = { ...expected, followChangeRequestTemplates: true };
    for (const [input, normalized] of [
      [{ sourceControlWritingStyle: legacy }, { sourceControlWritingStyle: style }],
      [
        { projectSettingsOverrides: { project: { sourceControlWritingStyle: legacy } } },
        { projectSettingsOverrides: { project: { sourceControlWritingStyle: style } } },
      ],
    ] as const) {
      const settings = decodeServerSettings(input);
      expect(settings).toMatchObject(normalized);
      expect(encodeServerSettings(settings)).toMatchObject(normalized);
      expect(() => decodeServerSettingsPatch(input)).toThrow();
    }
  });
});

const decodeDeviceHostSettings = Schema.decodeSync(ServerSettings);

it("validates remote device hosts and rejects ambiguous host ids", () => {
  const host = { id: "mini", label: "Mac mini", target: "user@mini", port: 2222 };
  // Hosts saved before Expo hosts existed have no `kind`; they are SSH hosts.
  expect(decodeDeviceHostSettings({ deviceHosts: [host] }).deviceHosts).toEqual([
    { kind: "ssh", ...host },
  ]);
  expect(() => decodeDeviceHostSettings({ deviceHosts: [host, host] })).toThrow();
  expect(() => decodeDeviceHostSettings({ deviceHosts: [{ ...host, id: "local" }] })).toThrow();
  expect(() =>
    decodeDeviceHostSettings({ deviceHosts: [{ ...host, target: "-oProxyCommand=bad" }] }),
  ).toThrow();
  expect(() => decodeDeviceHostSettings({ deviceHosts: [{ ...host, port: 0 }] })).toThrow();
});

describe("ServerSettings project overrides across versions", () => {
  it("sends back an override key from a newer server when an older client edits the entry", () => {
    const projectId = ProjectId.make("project-a");
    // As an older client reads a newer server's settings, with one key it does not know.
    const entry = decodeServerSettings({
      projectSettingsOverrides: {
        [projectId]: { defaultAutoPull: true, addedByNewerServer: { mode: "kept" } },
      },
    }).projectSettingsOverrides[projectId];

    const sent = encodeServerSettingsPatch({
      projectSettingsOverrides: { [projectId]: { ...entry, defaultAutoPull: false } },
    });

    expect(decodeServerSettingsPatch(sent).projectSettingsOverrides?.[projectId]).toEqual({
      defaultAutoPull: false,
      addedByNewerServer: { mode: "kept" },
    });
  });
});

describe("resolveReportedProviderEnabled", () => {
  const instanceId = ProviderInstanceId.make("grok");
  const projectId = ProjectId.make("project-a");
  const grok = { driver: ProviderDriverKind.make("grok"), enabled: true };
  const settings: ServerSettings = {
    ...DEFAULT_SERVER_SETTINGS,
    providerInstances: { [instanceId]: grok },
  };
  // Older servers omit `availability`.
  const live = {
    instanceId,
    driver: "grok",
    enabled: true,
    installed: true,
    auth: { status: "authenticated" },
  };

  it("keeps a legacy Grok an older server still runs selectable", () => {
    expect(resolveReportedProviderEnabled(settings, null, live)).toBe(true);
    expect(
      resolveReportedProviderEnabled(settings, null, { ...live, auth: { status: "unknown" } }),
    ).toBe(true);
    expect(
      resolveReportedProviderEnabled(settings, null, {
        ...live,
        auth: { status: "unauthenticated" },
      }),
    ).toBe(false);
    expect(
      resolveReportedProviderEnabled(settings, null, {
        ...live,
        installed: false,
        availability: "unavailable",
      }),
    ).toBe(false);
  });

  it("still honors every off switch for a live legacy Grok", () => {
    const off = (instance: ServerSettings["providerInstances"][ProviderInstanceId]) =>
      resolveReportedProviderEnabled(
        { ...settings, providerInstances: { [instanceId]: instance } },
        null,
        live,
      );
    expect(off({ ...grok, enabled: false })).toBe(false);
    expect(off({ driver: grok.driver, config: { enabled: false } })).toBe(false);
    expect(
      resolveReportedProviderEnabled(
        {
          ...settings,
          projectSettingsOverrides: {
            [projectId]: { providerInstances: { [instanceId]: { enabled: false } } },
          },
        },
        projectId,
        live,
      ),
    ).toBe(false);
  });
});

describe("resolveProjectProviderInstanceEnabled", () => {
  const projectId = "project-a" as ProjectId;
  const instanceId = ProviderInstanceId.make("codex_work");

  it("lets a project disable an instance the machine enabled", () => {
    const settings: ServerSettings = {
      ...DEFAULT_SERVER_SETTINGS,
      providerInstances: {
        [instanceId]: { driver: ProviderDriverKind.make("codex"), enabled: true },
      },
      projectSettingsOverrides: {
        [projectId]: { providerInstances: { [instanceId]: { enabled: false } } },
      },
    };
    expect(resolveProjectProviderInstanceEnabled(settings, projectId, instanceId)).toBe(false);
  });
});

describe("requiredScopesForProjectMutation", () => {
  it("adds the settings scope only when a mutation carries scripts", () => {
    const projectId = "project-1" as ProjectId;
    const commandId = "command-1" as CommandId;
    expect(
      requiredScopesForProjectMutation({ type: "project.update", commandId, projectId }),
    ).toEqual(["orchestration:operate"]);
    expect(
      requiredScopesForProjectMutation({
        type: "project.update",
        commandId,
        projectId,
        scripts: [],
      }),
    ).toEqual(["orchestration:operate", "settings:write"]);
  });
});

describe("server model preferences", () => {
  it("distinguishes unmigrated lists from deliberately cleared lists", () => {
    expect(decodeServerSettings({})).toMatchObject({
      favorites: null,
      providerModelPreferences: null,
    });
    const input = { favorites: [], providerModelPreferences: {} };
    expect(encodeServerSettings(decodeServerSettings(input))).toMatchObject(input);
    expect(decodeServerSettingsPatch(input)).toEqual(input);
  });
});

describe("ClientSettings.sidebarLayout", () => {
  it("defaults to threads and accepts projects patches", () => {
    expect(decodeClientSettings({}).sidebarLayout).toBe("threads");
    expect(decodeClientSettings({ sidebarLayout: "projects" }).sidebarLayout).toBe("projects");
  });
});

describe("ClientSettings.sidebarNeedsYouEnabled", () => {
  it("defaults to true and accepts boolean patches", () => {
    expect(decodeClientSettings({}).sidebarNeedsYouEnabled).toBe(true);
    expect(decodeClientSettings({ sidebarNeedsYouEnabled: false }).sidebarNeedsYouEnabled).toBe(
      false,
    );
  });
});

describe("ClientSettings.appMode and sidebarModeFilter", () => {
  it("defaults to code, accepts legacy all and patches, and rejects invalid values", () => {
    const defaults = decodeClientSettings({});
    expect(defaults.appMode).toBe("code");
    expect(defaults.sidebarModeFilter).toBe("code");
    expect(decodeClientSettings({ sidebarModeFilter: "all" }).sidebarModeFilter).toBe("all");
    expect(decodeClientSettings({ appMode: "work", sidebarModeFilter: "code" })).toMatchObject({
      appMode: "work",
      sidebarModeFilter: "code",
    });
    expect(decodeClientSettings({ sidebarModeFilter: "bots" }).sidebarModeFilter).toBe("bots");
    expect(resolveSidebarModeFilter("bots", true)).toBe("bots");
    expect(resolveSidebarModeFilter("bots", false)).toBe("all");
    expect(resolveSidebarModeFilter("work", false)).toBe("work");
    expect(() => decodeClientSettings({ appMode: "invalid" })).toThrow();
    expect(() => decodeClientSettings({ sidebarModeFilter: "invalid" })).toThrow();
  });
});

describe("bot settings and overrides", () => {
  it("defaults botsEnabled to true and decodes bot overrides while keeping old payloads valid", () => {
    const legacy = decodeServerSettings({});
    expect(legacy.botsEnabled).toBe(true);
    expect(legacy.botDefaults).toBeUndefined();
    expect(legacy.projectSettingsOverrides).toEqual({});

    const defaultBotModel = {
      instanceId: ProviderInstanceId.make("claudeAgent"),
      model: "claude-haiku-4-5",
    };
    const defaultBotLimits = {
      mode: "runs_only" as const,
      runsPerDay: 10,
    };
    const projectId = ProjectId.make("bot-project-1");
    const decoded = decodeServerSettings({
      botsEnabled: false,
      botDefaults: {
        modelSelection: defaultBotModel,
        limits: defaultBotLimits,
      },
      projectSettingsOverrides: {
        [projectId]: {
          bot: { paused: true },
          projectInstructions: "Summarize open PRs",
        },
      },
    });
    expect(decoded.botsEnabled).toBe(false);
    expect(decoded.botDefaults).toEqual({
      modelSelection: defaultBotModel,
      limits: defaultBotLimits,
    });
    expect(decoded.projectSettingsOverrides[projectId]?.bot).toEqual({ paused: true });
    expect(isBotProject(decoded, projectId)).toBe(true);
    expect(isBotPaused(decoded, projectId)).toBe(true);
    expect(botTriggerBlockReason(decoded, projectId)).toBe(BOTS_DISABLED_REASON);
    expect(botTriggerBlockReason({ ...decoded, botsEnabled: true }, projectId)).toBe(
      BOT_PAUSED_REASON,
    );
    expect(
      botTriggerBlockReason(
        {
          botsEnabled: true,
          projectSettingsOverrides: { [projectId]: { bot: {} } },
        },
        projectId,
      ),
    ).toBeUndefined();
    expect(botTriggerBlockReason(decoded, ProjectId.make("ordinary-project"))).toBeUndefined();

    expect(decodeClientServerSettingsPatch({ botsEnabled: false })).toEqual({ botsEnabled: false });
    expect(
      decodeClientServerSettingsPatch({
        botDefaults: { modelSelection: defaultBotModel, limits: null },
      }),
    ).toEqual({
      botDefaults: { modelSelection: defaultBotModel, limits: null },
    });
    expect(decodeClientServerSettingsPatch({ botDefaults: null })).toEqual({ botDefaults: null });
    expect(
      decodeClientServerSettingsPatch({
        projectSettingsOverrides: { [projectId]: { bot: { paused: false } } },
      }).projectSettingsOverrides?.[projectId]?.bot,
    ).toEqual({ paused: false });
  });
});

it.each(["chatgpt", "openai"])(
  "disables retired %s read aloud without resetting other preferences",
  (provider) => {
    const settings = decodeClientSettings({
      speechCorrectionWord: "correct",
      readAloud: {
        ...DEFAULT_READ_ALOUD_SETTINGS,
        provider,
        speed: 1.25,
        backgroundPlayback: false,
      },
    });
    expect(settings.readAloud).toEqual({
      ...DEFAULT_READ_ALOUD_SETTINGS,
      provider: "off",
      speed: 1.25,
      backgroundPlayback: false,
    });
    expect(settings.speechCorrectionWord).toBe("correct");
  },
);
