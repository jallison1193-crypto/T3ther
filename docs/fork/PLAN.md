# Fork plan: Claude-style Projects + Plugins

Base: upstream `pingdotgg/t3code` @ `ecb295516f` (2026-11-17). Research by two Gemini 4 Hydrogen xhigh agents, key paths spot-checked by Opus.

## Current release roadmap

T3ther aims to bring Claude Desktop's project-centered workflow and Codex's coding workspace together. Keep the project, conversation, files, and agent activity in reach while working. Project context, delegation, review, and approvals belong to T3ther so a project can use multiple providers.

### Priorities (Josh, 2026-12-16)

- Make what T3ther already has as good as it can be before opening new areas. Finish the Windows startup and update gate, the upstream sync, coordinator agent recovery, and a usability and polish pass on existing features. Then start the workspace items in section 3.
- Platform order: the Windows desktop app first, then a Linux port. macOS and iOS come later, with outside help; build no macOS or iOS packages now, but keep code cross-platform.
- Mobile web on iPhone is a priority because it is the only way to use T3ther's own features on iOS. The native mobile app stays on hold.

### Where T3ther stands

- Project instructions, memory and knowledge, a coordinator thread, and Work mode form the project foundation. Agents can already publish HTML in chat, and the Library can list published HTML globally or by project. Section 1 merged on 2026-12-16: clickable cards that open HTML beside the conversation (1.1), Library links and versions (1.2), edit, export and review (1.3), and compare, restore and desktop pop-out (1.4). The Library updates live over the connection instead of polling. The Electron pop-out window still needs a visual check.
- Windows alpha 1 shipped as 0.1.13. The 0.1.16 alpha 2 candidate combines the Windows background service fix with removal of inherited Dev and Nightly badges and artwork. Fresh install, upgrade, and reboot with the service enabled remain the Windows release gate.
- The website and README use the Convergent Clasp and placeholder app screenshots. Linux has an x64 AppImage build path, with T3ther package identity and clean-machine checks still ahead. [Website](https://jallison1193-crypto.github.io/T3ther/), [README](../../README.md), [desktop packaging script](../../scripts/build-desktop-artifact.ts).
- Desktop and web already offer a dictation dictionary and cleanup settings. Interrupted recordings are kept for retry, and quiet recordings that silence filtering rejects get a second, louder check (both merged 2026-12-16). Josh reported phone dictation working through his Windows host; a release with these fixes is pending. OpenWhispr's local model catalogue was verified. Local transcription through the bridge still needs an end-to-end test.

### Reliability in parallel

- **Voice recovery.** Merged 2026-12-16 (retry kept audio, quiet-speech recheck). Remaining: on a real install, replay quiet and normal speech, silence, and background noise through buffered and live paths on the desktop mic, and verify that retry preserves the draft and inserts the transcript once.
- **Windows startup and updates.** Run fresh install, upgrade from the public build, and reboot with the Windows service enabled. Verify that the app reconnects to the correct service and keeps existing chats and settings. Check for Updates shows a clear result for every check (merged 2026-12-16); exercise up to date, update available, downloaded, and failed checks on a real install.
- **Coordinator quota and agent recovery.** Reports from a limited coordinator's threads pause and resume correctly, and a usage-limit banner offers retry or a different model (both merged 2026-12-16). Reconcile orphaned agents after interruption, restart, or reconnect. Verify that the coordinator can recover a child result or mark the child interrupted without duplicate launches or completion messages.
- **Mobile web on iPhone.** Four slices merged 2026-12-16: safe areas, the keyboard over the composer, no input zoom, a full-bleed home-screen icon, project screens at phone width, every action reachable by touch, and full-screen page previews; [docs/user/phone-web.md](../user/phone-web.md) explains how to connect. Remaining: verify on a real iPhone over a remote connection (checked so far in headless Chromium only), and the small touch gaps left (discarding a draft, search result rows and the legacy folder header still need hover or right-click).
- **Upstream sync.** Finish the pending sync and keep merges small. Run `vp run check:changed` and exercise project context, delegation, artifact rendering, dictation, and startup on the merged candidate.

### 1. Artifacts beside the conversation

1. **Clickable HTML cards first.** Reuse the chat renderer and existing artifact data. Keep inline HTML working in existing and new threads, and give each published artifact a clear way to open in a pane beside the conversation. On smaller screens and mobile, open the artifact in a full-screen view or a compatible authenticated link. Verify that opening, switching, and closing artifacts preserves the draft and scroll position, including on a remote connection.
2. **Library, links, and versions.** Extend the existing Library with clear ways to find an artifact, reopen it beside chat, and jump to its source. Give each artifact a stable link and each saved version a link that reopens that exact version. Apply project and environment access checks to both. Test a direct link to an older unpinned artifact beyond the first page in a fresh session. It should open without clicking Load more. Verify that a saved version link still opens its original version after republishing and that a different project cannot read it.
3. **Edit, preview, export, and review.** Let a user or authorized agent propose an edit, preview against the saved version, and save it as a new version. Allow export of the selected version and review comments tied to it. Show the user or agent, source thread, and version history, and let the coordinator assign a review across providers. Verify that comments survive reconnect, read-only access cannot mutate an artifact, and competing edits preserve both proposals for review.
4. **Compare, restore, and pop out.** Compare two versions of an artifact side by side and restore an older one as a new version. On desktop, open an artifact in its own window for a second monitor, kept in sync with the pane. Verify that restoring never overwrites history and that closing the window returns the artifact to the pane.

### 2. Dictation for project work

1. **OpenWhispr locally first.** Transcribe the same clips with OpenWhispr and the current local engine and compare accuracy and response time. Verify that the local route works offline after setup and reports bridge or model failures without losing audio. Add optional cloud transcription only behind an explicit choice that shows the destination.
2. **Profiles and editing.** Add project-default profiles with a per-recording override, spoken punctuation and formatting, reusable snippets, and corrections that the user can review and undo. Add voice edits to the existing draft and preserve recordings for recovery when transcription fails. Verify that a project switch applies the right defaults, ordinary phrases survive dictionary corrections, and undo restores the original draft.
3. **Mobile parity.** Carry the chosen profile, dictionary, formatting, and retry controls to native mobile. Prove that the same project can use its intended dictation route and preferences from desktop and phone.

### 3. A workspace that resumes where you left off

- **Workspace tabs and resume.** Keep threads and artifacts open as tabs, remember the layout and active work per project, and make it easy to return to a running agent after restart. Let users arrange, resize, pin, and detach panels. Verify drafts, selected versions, and active runs survive reopen and reconnect.
- **Office file previews.** Show Word documents, spreadsheets, and presentations read-only inside T3ther, next to the existing file previews. Verify large files stay responsive and that remote clients see the same preview.
- **Rich documents, visual feedback, and branching.** Add rich document editing and comments on a selected passage or area of a visual. Give users a way to branch from a conversation or artifact version to try an idea. Verify the source stays reachable and a branch carries the intended project context and permissions.
- **Search, capture, and activity.** Add universal search across accessible projects, threads, and artifacts, quick capture into a chosen project, and a project activity overview that surfaces work ready for review, actions waiting on the user, and failures. Verify results and status updates across two connected clients.
- **Model comparisons and preferences.** Compare the same task across providers inside a project and show the model, effort, and available usage for each result. Let users keep project defaults and personal preferences that follow them across projects, such as writing style, formatting, and recurring corrections, and make project memory easier to review and correct. Verify that switching providers retains the project context and review trail, that preferences persist, and that unavailable usage is shown as unknown.

### Later: voice mode (queued 2026-12-16, after the work above)

A hands-free loop on top of dictation: the user speaks, T3ther sends the turn, reads the reply aloud, and listens again. It works with any provider and on mobile web. Use local speech (Windows voices, browser speech, or a local voice model) and no paid realtime API unless Josh chooses one. Speak a short summary instead of code, diffs, and paths, and let the user interrupt. Start only after dictation recovery and the current roadmap are done.

### Branding and platform work

- Apply the Convergent Clasp to the in-app header, desktop icon, and installer. Capture the branded app with sample projects in light and dark mode and replace the placeholder website and README images.
- After the Windows gate passes, build and test the Linux x64 AppImage with distinct T3ther branding, app identifier, and data directory. On a clean desktop, verify install, launch, starting a thread, browser pairing, and the update path. Verify a Debian install before adding that download. Publish once its checks pass and the release has approval.
- Later, with outside help: macOS packages, then a native mobile Projects workspace for activity, artifact review, and dictation. Keep the existing T3 Code mobile connection compatible.

## Ground rules

- Upstream moves ~200 commits/day. Keep new logic in **new files**; touch hot files (`Orchestrator.ts`, `ClaudeAdapterV2.ts`, `CodexAdapterV2.ts`, `Sidebar.tsx`, `settings.ts`, `orchestrationV2.ts`) with 1-5 line hooks only.
- Additive, optional schema fields only, so older clients and servers still decode.
- No numbered DB migrations in the fork. Upstream owns the next ids, and a recorded fork name at an upstream id stops the server from starting. Use settings overrides, server settings, or an idempotent `CREATE ... IF NOT EXISTS` in the owning service (see `HtmlLibrary.ts`).
- Hit every surface (repo `AGENTS.md`): web, desktop, mobile, MCP tools for agents, contracts, i18n, reverse states.
- Check: `vp run check:changed` plus focused `vp test run <files>`. No repo-wide checks.
- Models (Josh 2026-12-15). Josh chooses the coordinator, which orchestrates work and reviews results. Subagents implement. Choose the best available model for each task across providers, including Claude. Use medium effort for most tasks, high for harder work, and xhigh only when needed. Xhigh is the ceiling.
- Historical model rotation (Josh 2026-11-26). Claude Opus coordinated and reviewed, with Gemini 4 Neon (`gemini-4-neon`, high effort) building through Antigravity. Codex `gpt-6.2-astra` took over coordination at Claude's weekly limit. With Antigravity also limited, `gpt-6.2-sol` was the main builder and `gpt-6.1-terra` took well-scoped tasks. Josh switched coordinators, and coordinators reviewed builder diffs and applied the Gemini review checks in `AGENTS.md`.

## Milestone 1: Project Instructions (no DB migration)

Text delivered to every thread in a project, any provider.

1. Add `projectInstructions` to `ProjectScopedServerSettingKey` (`packages/contracts/src/settings.ts`). Gets project override and `t3.json` resolution for free via `packages/shared/src/projectSettings.ts`.
2. Resolve it in `apps/server/src/orchestration-v2/ProviderTurnStartService.ts`; add optional `projectInstructions` to `ProviderAdapterV2TurnInput` (`packages/provider-core/src/server/ProviderAdapter.ts`).
3. One shared formatter in a new `packages/provider-core/src/server/projectInstructions.ts` (wraps in `<project_instructions>`, size cap).
4. Per-adapter delivery, piggybacking where each adapter already places runtime instructions:
   - Claude: `systemPrompt.append` (session-start only; edits apply to new sessions).
   - Codex: `additionalContext`, chunked under the 4 KB per-entry cap.
   - OpenCode: `session.instructions.entry.put`.
   - Pi: `before_agent_start`.
   - Antigravity: `sessionSystemPromptAppend`.
   - ACP (Grok, Kiro, fx, registry), Cursor, Muse: existing `<t3_code_instructions>` prepend path; skip `/` commands; no double inject after compaction.
5. UI: textarea in `ProjectSettingsPanel.tsx` (web) and mobile project settings; i18n keys.
6. Tests: formatter unit test; one adapter delivery test per delivery style.

## Upstream sync (before M2)

- Daily scheduled job: fetch `origin` (upstream), rebase or merge the fork branches, run `vp run check:changed`, report conflicts and failures. Keeps drift small given upstream churn.

## Milestone 2: Project Memory and Knowledge

- File at `<T3 home>/userdata/projects/<projectId>/MEMORY.md` (shared across worktrees, never dirties git).
- New MCP toolkit `project_memory` (`read`, `append`, `replace_section`) registered in `McpHttpServer.ts`; HTTP/RPC route for UI editing.
- Inject a short pointer plus capped head of memory alongside project instructions.
- Knowledge files: docs, PDFs and notes added to `<T3 home>/userdata/projects/<projectId>/knowledge/`, searchable by any provider through the same toolkit (`knowledge_search`, `knowledge_read`). Not injected wholesale; the instructions point to the tools.

## Milestone 3: Coordinator thread

Built (differs from the first sketch):

- `coordinatorThreadId` and `coordinatorInstructions` live in project settings overrides, not a new DB column. Fork migrations would collide with upstream's numbered ones.
- Thread menu "Make project coordinator" / "Remove as coordinator" (web and mobile) pins the thread and shows a robot badge. Settings → Projects has coordinator instructions and a Clear row.
- Only the coordinator gets a `## Coordinator` block: a built-in lead (plan in memory, launch with `notifyOnFinish`, review results) plus the user's text.
- `t3_thread_launch` takes `notifyOnFinish: true`. `CompletionWakeService` queues one message to the launching thread when the child's run ends. Wakes are single-use and persisted in `<stateDir>/coordinator/completion-wakes.json`, so later messages in the child never cost a coordinator turn.

## Milestone 4: Project home view (Claude desktop Projects model)

Target: Claude desktop's redesigned Projects, where a project is one coordinator conversation that hands work to threads.

- Project home: replace the redirect in `apps/web/src/routes/projects.$projectKey.tsx` with `ProjectHomeView.tsx`. The coordinator conversation is the main view, and a coordinator thread is created on first visit when none is set, so there is no setup step. Mobile equivalent.
- Threads overview grouped by state like Claude: ready for review, waiting on you, working, idle, done.
- Side-by-side threads: clicking a launched thread, subagent or child thread opens it next to the coordinator with a "Threads > title" header, its live transcript and a steer box. It can be closed, minimized and opened full size. Reuse the right panel's `side-chat` surface (`SideChatPane.tsx` already embeds a full `ChatView`). Add a variant without the side-chat "Bring back" and delete actions instead of a new pane.
- Project settings laid out like Claude's dialog:
  - General: name and icon, "what do you want to work on" description, coordinator model, default thread model and effort, archive.
  - Memory: instructions, memory, knowledge files.
  - Environment: repos and folders every thread gets.
  - Reuse M1 and M2 rows and existing project fields; no new storage unless a setting has no home.
- Later in M4 or after: "Suggested threads" (the coordinator proposes work and the user starts it), a Library of files the threads produced, and a "Since you were away" digest of what finished, what waits on the user and what failed.

### Sidebar and color (with M4)

Josh's pain points: hard to organize, looks plain, projects feel buried.

- Projects-first sidebar mode (toggle; classic stays), laid out like Claude desktop's sidebar but in T3's styling:
  - Top nav: New, Search, Projects, Scheduled, plus T3's own pages.
  - One row per project with its color icon; clicking it opens the M4 coordinator view.
  - A project row expands to show only threads that are running or waiting on the user; the rest live in the project overview.
  - A collapsed project row still shows a dot or count when something inside needs the user.
  - A "Needs you" section at the top gathers waiting threads from every project, so the project layout never hides T3's cross-project triage.
  - Pinned section mixes projects and threads. Loose threads go in their own section below.
- Project color: through the project icon only (see Calm default look). No new schema.
- Organize: group threads inside a project by state (needs you, running, done), quick project switcher.
- Design pass done 2026-11-17; Josh approved the mockup. The wordmark reads T3ther (web sidebar, mobile header). The project home header names the view ("Coordinator", "Threads"), not the project, since the sidebar already shows it.
- Sidebar.tsx is a hot file: put the new mode in new `apps/web/src/components/sidebar/` files behind a small switch.

### Calm default look (decided 2026-11-18)

Compared with Linear, ChatGPT and platform guidance: color stays small. A project's color shows only through its project icon, and that icon appears wherever a thread shows outside its project's group (Needs you, Pinned, other threads, chat header). No stripes, tinted rows or colored backgrounds. Strong color is for status only. Users who want more restyle through plugins.

## Milestone 4b: Work mode

Target: Antigravity's Knowledge Work mode, ChatGPT Work and Claude Cowork, without splitting the app. Same agents, threads and projects in both modes.

- Mode: Code (today's T3) or Work. Work hides coding chrome (diffs, terminal, branch and worktree controls, checkpoints) and opens on the projects sidebar and project home. A Work project can be any folder, not only a repo.
- Each thread records the mode it was started in. Threads of both modes live in the same projects and open from either mode.
- Sidebar tabs at the top: **All | Code | Work | Bots** (Bots appears once M6 lands). All is the default. Projects filter by the threads they hold, not by a project-level mode. Anything waiting on the user stays in Needs you on every tab.
- Custom sections: user-named folders ("Taxes", "Client work") that hold threads, saved on the server like thread order so they follow the user across devices.
- Library (artifacts): one place for visual replies (HTML pages) and files threads produced, globally and per project, following the same All/Code/Work filter. Open full screen, jump to the source thread, pin, rename; "change this" continues in the source thread. Prominent in Work mode, one click away in Code mode.
- "Since you were away" digest and Suggested threads (from M4) land here.
- Candidates: personal memory shared across projects and providers; one connectors page (Gmail, Calendar, Drive) set up once for every provider.

## Mobile

On hold since 2026-11-18. Phones use the regular T3 Code app connected to a T3ther server, so server and contract changes stay additive and fork features degrade quietly there. The M4 mobile Threads screen stays but gets no more work.

## Milestone 5+: Plugins

Goal (Josh, 2026-11-17): ask an agent for a change and get a working plugin. "Make the sidebar denser", "add a pomodoro panel", "add a /standup command", "sync project memory to my vault". Plugins change the look, change the UX, and add real features, not only themes.

Decided with Josh (2026-11-23):

- Name: **plugins**, not mods. Claude Code and DeepSeek Harness use the word for the same bundle, so Claude Code compatibility means "a Claude Code plugin is a T3 plugin with fewer parts".
- Format: a folder with `.t3-plugin/plugin.json`, mirroring Claude Code's `.claude-plugin/plugin.json` so one folder can carry both. User plugins in `<T3 home>/userdata/plugins/`; repo plugins in `.t3/plugins/`, off until the user turns them on. Share as folder or git repo. Enable, disable and uninstall are always one click (reverse states); uninstall archives, never deletes.
- Approvals: an agent's first install of a plugin posts a card in the chat listing what it changes, with Install and Cancel. Later edits that add no new power apply at once with Undo. A new power that runs outside the sandbox (hooks, MCP servers, server worker, file or network access) asks again and names what it can touch.
- Research first: before each slice, study how DeepSeek Harness and Claude Code built that piece (read source where open) and put a short prior-art note in the brief.
- Look: reuse T3's theme path. Plugin CSS goes through the same fetch-stripping applier and limits as theme CSS and layers on top of the current theme. No second styling system.
- UX and content: named UI slots render plugin UI in the existing MCP Apps sandbox (`McpAppFrame.tsx` / `McpAppWebView.tsx`). Right panel tab first, then sidebar section and status line.
- Behavior: skills, slash commands, instructions, keybindings, MCP servers (approval-gated, proxied through T3's `/mcp`), hooks (approval-gated).
- Logic that needs files, network or schedules: plugin code in an isolated server worker with a small declared API, timed when it fits best (it gates the vault sync plugin).
- Claude Code plugin compatibility (skills, slash commands, MCP servers, hooks): after the core slices below.
- First real plugin: an agent-built panel as the end-to-end authoring test, then Obsidian vault sync once the worker exists.

Slices, in order:

1. P1 core and look: format, registry service, enable/disable/uninstall, plugin CSS delivered to clients, Settings > Plugins. Done 2026-11-23.
2. P2 authoring: MCP tools to list, read, create and edit plugins, the install card, Undo. Done 2026-11-23.
3. P3 right panel tab slot, then the agent-built panel. Done 2026-11-23 (an agent on Haiku built a working pomodoro tab).
4. P4 server worker, then Obsidian vault sync. Done 2026-11-24 (Node child process under `--permission` with user-picked folders and approval per powers change; an agent on Haiku built a vault sync plugin that wrote one note per project and an index into a test vault). Node 24 and Electron 44 lock folders but cannot block network yet, so Settings says so.
5. P5a skills, slash commands, instructions, repo plugins, Claude Code plugin folders. Done 2026-11-24 (T3 delivers these parts itself for every provider: instructions and a skill list in the project context, slash commands expanded before the prompt; repo plugins in `.t3/plugins/` stay off until turned on and stop applying after any change; an agent on Haiku built a working `/standup`).
6. P5b MCP servers and hooks behind approval, agents. Done 2026-11-24 (T3 runs plugin MCP servers and serves their tools on its own `/mcp`, so every provider gets them; hooks and agents go to Claude through its own settings and `agents` options, other providers say not supported; one approval covers a plugin's MCP and hook config and any change asks again. Plugin folders are not passed to Claude natively, because Claude would then load their skills and MCP servers a second time).
7. P5c keybindings for plugin commands and panels.

- Later: project templates (instructions, memory skeleton, scripts, plugins).

## Milestone 6: Bots

Target: always-on agents like Grok Bot, OpenAI dots and Claude Duet, but on the user's own subscriptions and hardware.

- A bot is a named, long-lived agent: goal, model, memory, triggers (schedule, webhook, message), and a home environment (the laptop or a linked VPS as its "own computer").
- Bots live in their own sidebar tab; their working threads stay inside the bot. Approvals and questions still reach Needs you.
- Daily summary; approval gates for sending, paying and deleting, since bots read untrusted email and web pages.
- Builds on existing pieces: scheduled tasks, webhook automations, coordinator completion wakes, project memory, approvals, phone notifications, linked environments. Chat-app bridges (Telegram, iMessage, Slack) ship as plugins.
- Decided with Josh 2026-11-24:
  - Each bot is backed by a hidden project (scheduled tasks, memory and delegation all key on a project); bots stay out of the Projects list. Each trigger run gets its own thread that reports back to the bot.
  - Usage limits: runs per day and tokens per day by default; a per-bot setting switches to runs per day only or no limits. Hitting a limit pauses schedules and webhooks, never chatting with the bot.
  - Send and delete wait for Josh (Needs you plus a phone alert) and fail closed while he is away. Paying is blocked in M6 and added in a later stage.
  - Bots run on the laptop first; a linked VPS home comes later.
  - Signed-in browser: each bot gets its own browser profile and asks Josh to sign in once when a site needs a login or 2FA; never his everyday browser.
- Slices (Josh 2026-11-24: B1 and B2 are part of finishing T3ther and come after M5; B3 to B5 stay planned and are decided later):
  1. B1 bot core: named bot (goal, model, memory, schedule and webhook triggers), Bots sidebar tab, bot home with its runs. A Settings switch turns Bots off: the Bots tab and every bot surface disappear and bot triggers stop; turning it back on restores them unchanged.
  2. B2 safety: T3 pauses a bot's send and delete tool calls for approval and blocks pay; per-bot usage limits.
  3. B3 daily summary and VPS home. Daily summary done 2026-11-30: off by default, a per-bot time in Settings > Bots; once a day the bot writes up its runs, anything waiting on the owner and usage in a "Daily summary" thread, skipped on quiet days, using tokens but not runs. Bots can also be picked as the target of a new task in Settings > Scheduled tasks (Project / Bot switch). VPS home is on hold.
  4. B4 bot browser profiles with sign-in handoff. Done 2026-11-30 (Astra build, Opus 5.5 review, Sonnet 5.5 fixes, `1ac415d5c9b` on `fork/main`): each bot has a persistent profile on the server browser; `preview_request_sign_in` pauses the bot's browser and hands a sign-in tab to the owner (Take control, Finish sign-in, Cancel sign-in); Clear browser data in Settings > Bots; deleting a bot deletes its profile. Follow-up the same day (Josh): Finish or Cancel sign-in queues a T3 message into the requesting thread, so the bot carries on by itself. UX fixes the same day: a pending sign-in page fills the viewer's panel before Take control, Clear browser data has its own confirm dialog, and the bot page's Run now counts toward the daily run limit. Open: the regular mobile app can't finish a sign-in.
  5. B5 chat bridges (Telegram, Slack, iMessage) as plugins.
  6. Proposed 2026-12-04 (Josh asked; not started, his call): let people choose how they talk to bots. Sol 6.1 research (Dot, Claude Duet, Meta Muse, Grok Bot) points to: a bot owns identity, goal, model, triggers and memory; every bot gets a Main chat automatically and optional side chats, so one bot, many single-chat bots, or a mix all work; runs keep their detail but post a short result to a chosen chat (Main by default), and the daily summary posts once in Main with links. Memory is shared within a bot and only shared across bots on purpose, visible and editable. Add search, date breaks, archive and reopen, and keep "clear this chat" apart from "forget what it learned". Group chats with several bots and @mentions, like Grok Bot. Avoid a sidebar chat per trigger, replies silently landing in the wrong chat, and needing a new bot to get a fresh chat. First slice after the alpha if Josh agrees.
  7. Proposed 2026-12-04 (Josh asked; not started, his call): a visual identity of T3ther's own that stays close to T3 Code for recognition, and possibly letting a plugin or the user's agent restyle or simplify the whole front end (Josh named Hermes as an example). Research how Hermes and others do it before deciding.

## Finishing pass: usability review

Asked for by Josh 2026-11-24, after B2 and before T3ther is called done. Walk every fork feature as a new user would, in the real app, and fix what is hidden or confusing.

- Every optional mode (Bots, Work mode, plugins) has a clear on/off switch in Settings and is easy to find when on.
- Nothing depends on a second hidden setting. The All, Code, Work and Bots tabs show in both sidebars (F2a).
- Known bot gaps found while testing B2: a trigger keeps the model it was created with, so changing the bot's Model on its home page doesn't reach existing triggers; webhook triggers have no Run now (on the bot home or in Settings > Scheduled tasks) and the bot home has no way to start a run by hand; the bot's Default model can resolve to a provider bots can't use.
- Empty states say what to do next; labels use plain words; every action has a way back.
- Each feature works end to end, including restart and a second client.

Walk done 2026-11-25 (Plugins not walked in the app: the sandbox had no plugins). Fixes in two slices:

1. F1 bots (done 2026-11-25): triggers follow the bot's model; Run now on the bot home (opens a prefilled draft); warning when the bot's model is on a provider bots can't use; bot wording in the trigger editor (New trigger, hide Project, Workspace, Destination and Model); webhook URL with Copy on the trigger card; bot pages keep the Bots tab and a Settings gear.
2. F2a sidebar and wording (done 2026-11-25: Bots and Work tabs in both sidebars, Work mode text and indicator, Library, folders, coordinator, "No active threads"); F2b (done 2026-11-25) a Plugins on/off switch, the Plugins empty state, and bot threads showing a fixed bot-safety label instead of "Full access", and bot threads hide git chrome in the details panel. Originally listed as F2 everything else: Bots and Work tabs reachable without the Projects sidebar setting; Work mode explains what it hides and shows that it is on; the Work tab hides projects with no Work threads; a Plugins on/off switch and an up-to-date empty state ("ask any agent"); Library called Library everywhere with an empty state that says what to do; distinct folder icons and an empty folders hint; the coordinator's empty state explains what it is for; the sidebar's "No active threads" points to the project's Threads board.

Left as is: the Threads board's Idle and Done columns (finished runs show as Idle until settled, same as every project).

3. F3 design consistency (asked for 2026-11-25). Upstream's design overhaul (PRs #24865 and #25778, the new design with no toggle since 2026-10-27) is already in the fork; its council never saw fork screens. Screenshot every fork surface with sandbox data next to the matching upstream screen and critique them (Opus plus a Sonnet reviewer for now; Codex and Neon when their quotas return). Keep T3 Code's fonts, icons, radii and tokens; change a fork screen only where it doesn't match the rest of the app. Don't tell reviewers a target score. Council run 2026-11-25 (Opus plus Sonnet, scores 5 to 8 of 10; Plugins and General settings closest to stock, the bot page and project tabs furthest). Fixes in two slices: F3a (done 2026-11-25) navigation, settings and Library (Bots-tab search, a visible way into project home, one "project / view" header, Settings out of the project tabs, a page-local Library filter, stock empty states and rows, a coordinator icon distinct from bots, Work mode and Bots in their own settings section, "Run plugins"); F3b (done 2026-11-25) bot page and status (Run now really runs, unsaved-edit guard, webhook URL behind Copy, Delete in a menu, runs as a list, failed runs under Waiting on you with stock status labels, bot names on Scheduled tasks rows). Josh 2026-11-25: Work mode keeps its name; the Threads board "Since you were away" strip is now one counts line with Mark all seen, and digest cards carry the status dot. Deferred: a stable sidebar footer, the Library page container.

4. F4 Settings > Bots (Josh 2026-11-26; done 2026-11-26, with the Needs you switch merged the same day). A Settings page laid out like Settings > Projects: general bot settings at the top (the Bots on/off switch moved from General, a default model for new bots, default daily limits for new bots instead of the fixed 24 runs and 2M tokens), then the user's bots with status, model, today's usage and pause/resume; picking a bot opens its settings in place. The bot home page and Settings > Bots share one settings component, and the bot home keeps its runs list. Settings search, a command palette entry, all locales and docs. Also asked for the same day: a Settings switch that hides the projects sidebar's Needs you section (waiting threads still show under their projects).
   - Later, not in F4: per-bot notification settings, and a switch for whether waiting bot runs appear in Needs you.
5. B3 bots on more providers (Josh 2026-11-26, needed before a public release): Antigravity and Grok must be supported; other providers only if they pass the same test. Cursor is left out for now (Josh 2026-11-26): its SDK has no approval callback, and a read-only Cursor bot is not useful. A later slice can gate it through the SDK's shell/write/delete executor overrides or Cursor hooks (`beforeShellExecution`, `beforeMCPExecution` can answer ask). Also (Josh 2026-11-26): a per-bot choice to use the provider's own approvals instead of T3's gate, clearly marked less safe, so a bot can run on any provider, Cursor included; T3's gate still checks every call that does reach it, and daily limits still apply. Then a small payments slice (Josh 2026-11-26): a per-bot "Payments: Blocked / Ask me each time" setting, Blocked by default. Ask means every payment waits for approval once (never for the session), the card is labeled as a payment with amount and recipient when T3 can read them, and it shows in Needs you. Payments are spotted by wording only, so browser checkouts can slip past; docs say to give paying bots a clearly named payment tool and a card with its own limit. A T3-owned payment method (Stripe Link or virtual cards) is later work. Bots stay fail-closed: a provider is allowed only when every tool and MCP call in approval-required mode reaches T3's bot gate. Research first how other agent apps gate unattended agents. Then one shared conformance test per adapter (shell command, file delete, MCP send, web fetch must each be held or blocked), run on each provider's cheapest model, and the hard-coded Claude/Codex list in `packages/contracts/src/bot.ts` becomes a per-adapter capability. A provider that lets some calls skip its approval prompt either gets those tools turned off for bot runs or stays unsupported, with the reason shown on the bot page. B3a research and B3b done 2026-11-26 (per-driver `botGate` capability with reason codes, Antigravity and Grok supported, the less-safe Approvals option, and a replayed conformance test per supported driver). Payments slice done 2026-11-26 (per-bot Payments: Blocked / Ask me each time; held payment cards show the amount and recipient read from the tool's own arguments first). B3c done 2026-11-27: `scripts/fork/probe-bot-gate.ts` runs the six live probes (shell delete, file delete, MCP send, web fetch, HTTP send, pay) against an isolated server; Claude Haiku, Grok and Antigravity pass all six. Antigravity fetched a URL through T3's browser preview tools, so browser page tools now ask like web-fetch tools. Codex (gpt-6-luna) passes five; its web-fetch probe is inconclusive because bot runs give Codex no web tool and an offline sandbox, so it made no call and nothing reached the URL. Upstream retired the Grok ACP adapter on 2026-12-04 (#46363) and now runs Grok on the Cursor SDK provider, which has no approval callback, so Grok bots are unsupported again (Josh 2026-12-04: land the sync, then a Grok gate slice through the SDK executor overrides or hooks, proven with the live probe). Next: that Grok gate slice, and Codex computer-use testing of the companion window.

Order to finish T3ther (2026-11-26): end-to-end check (done 2026-11-26: everything worked except Run plugins missing from Settings search, English bot reasons in other languages, and unsaved bot edits lost on leaving the page), one fix round (done 2026-11-26: its findings plus the deferred sidebar footer and Library container), F4 (done 2026-11-26), a short final check (done 2026-11-26), then merge `fork/m5-plugins` into `fork/main` (done 2026-11-26, merge commit 4c15af48211); from now on, new work branches from `fork/main` so the twice-weekly upstream sync reaches it. Codex computer-use testing of the companion window comes last.

## Milestone 7: Computer-use companion window (desktop)

Asked for 2026-11-25. A native version of Josh's T3 Mini prototype (`C:\Users\jalli\dev\t3-mini`, read only): a small always-on-top window that follows a thread while its agent controls the computer, so the user can watch thinking and tool calls, send a message or stop it, without covering the screen the agent is using.

- Desktop only (Electron). Web and mobile can't float a window over other apps; they keep the normal thread view.
- Hidden from screenshots with `BrowserWindow.setContentProtection(true)` (on Windows this excludes the window from capture), so the agent never sees it. The user does.
- Opens on its own when a thread in this environment starts a computer-use tool call, and hides a few seconds after computer use ends. It can also be opened and pinned by hand. Detection reads thread events the client already receives; no polling of the database.
- Always on top by default, with a minimize button.
- Settings > General (desktop only): on/off; position (right side, bottom right, bottom left, left side); size (small: an avatar-sized status bubble that expands on click; medium: a compact feed and composer; large: a full thread view); auto-open and auto-hide switches.
- Content is the existing web app on a compact route (thread timeline, composer, Stop), so every provider works and nothing is duplicated.
- M7a (done 2026-11-25): the window, the compact route, settings, and opening it by hand from the command palette, the thread menu or a keybinding. Not yet run in Electron; Josh tries it by hand. M7b (done 2026-11-25): opens on the thread that starts using the computer, click-through at half opacity while it does (toggle in the command palette), hides about 8 seconds after, remembers a dragged position. Detection reads the running-thread streams the main window already holds; subagents a provider runs inside its own turn are not detected.
- M7c take-back notice (Josh 2026-11-30, done the same day): Windows-MCP's control mode is off, so it no longer swallows the user's mouse and keyboard. Instead the desktop app shows a small notice at the top of the screen during computer use ("Computer use in progress", Take back control, or press Esc); either stops the thread's turn. It never takes focus and is hidden from screenshots. While it shows, Esc goes to the notice, so an Esc the agent presses also stops the turn. Web and headless servers have no notice; they use Stop.
- Prior art: Claude Desktop shrinks its chat into a panel docked at the top right during computer use; the ChatGPT and Codex desktop apps float a small avatar.

## Going public

Asked for 2026-11-18; do it when the fork goes public, and ask Josh before the repo rename or making anything public.

- A polished GitHub page: banner and name, one-line pitch, screenshots or a short GIF, what T3ther adds over T3 Code, every provider supported, the 9 UI languages, install for desktop, web and server, links to docs, contributing, MIT license with T3 Tools' copyright kept, and a "Built on T3 Code" credit (Josh 2026-11-25: no "unofficial" label; every fork is unofficial).
- Josh 2026-11-30: the bots section is done after the daily summary and bot scheduling from Settings > Scheduled tasks; VPS home and chat bridges are on hold. Then move on to getting a version out.
- Label the first release alpha (Josh 2026-11-30 left the choice to Claude): one tester, Windows only, fork features unchecked on macOS, Linux and iOS. The GitHub page and release notes carry a "Missing and coming later" list of features that are on hold or still being built (Josh 2026-11-30: no internal testing items, and Cursor bots are not planned): bots on a VPS home, chat bridges (Telegram, Slack, iMessage), and fork features in the mobile app, including finishing a bot sign-in from the phone (mobile is on hold; phones use the regular T3 Code app). Keep the list current as items ship or go on hold.
- Donations: `.github/FUNDING.yml` shows GitHub's Sponsor button. Use GitHub Sponsors and Buy Me a Coffee; a bio-site link can go under `custom`. Skip Cash App (it shows a personal payment handle and looks less trustworthy to strangers).
- Done 2026-12-05: README, alpha notes and `.github/FUNDING.yml` are on `fork/main`, the default branch. Funding is Buy Me a Coffee only (`jallison118`); add a GitHub Sponsors handle when Josh has one.
- README shots done 2026-12-04 (`.github/readme/t3ther-*.webp`, isolated home, Luna low, dark, 1440 wide): coordinator launching two threads, the Threads board, a Pomodoro plugin panel, a bot run held by the safety gate in Needs you. Local MCP error rows and real paths were hidden in the browser before capture. Skipped: a banner (no own icon art yet), the Work mode sidebar (its tabs show in every shot), the plugin GIF and the companion window (desktop only, not capturable headless). Taken out of the README 2026-12-05 until the UI redesign is decided (Josh); the files stay for later. Retake when the look changes (item 7).
- Before the alpha release (found 2026-11-30; each needs Josh's call):
  - Done 2026-12-02: telemetry is off by default (`AnalyticsService.ts`); it runs only with `T3CODE_TELEMETRY_ENABLED=true`.
  - The app is named T3ther. The original alpha used the inherited look. The Convergent Clasp rollout is tracked in the current release roadmap.
  - Done 2026-12-02: the desktop app has its own name, app ID (`com.t3ther.app`), protocol and data folder (`~/.t3ther`), so it installs beside T3 Code. Its own icon is still open.
  - Done 2026-12-03 (`15e064de0b2`): in-app links no longer send fork users to T3 Code. Was: the boot error's "report a bug" (`bootError.ts`), startup recovery's releases link (`DesktopStartupRecovery.ts`), the Triage feature (files issues on `pingdotgg/t3code`), the download and privacy links (`branding.ts`, `legalLinks.ts`).
  - Done 2026-12-03 (`15e064de0b2`), except CI: CONTRIBUTING, SECURITY and issue templates point at the fork; upstream's issue and PR bots only run on `pingdotgg/t3code`. Fork CI stays off (Blacksmith runners and mirrors); `check:changed` runs locally. Issues and private vulnerability reporting turned on 2026-12-05 (Josh). Was: Issues are off; `CONTRIBUTING.md`, `SECURITY.md`, the issue templates and the PR template point at T3 Code's Discord, Discussions and security email; `ci.yml` needs Blacksmith runners; `issue-vouch`, `pr-vouch`, `pr-limits`, `pr-size` and `stale-needs-more-info` act on fork issues and PRs with no repository guard.
  - Done 2026-12-05: the default branch is `fork/main`, so GitHub shows T3ther's README (Josh); the description is T3ther's.
  - Release tag: a `v*.*.*` tag starts upstream's release workflow (guarded, but it runs). Suggested tag `t3ther-alpha.1`.

## Milestone 8: Tether Rail redesign

Josh picked Direction B, "Tether Rail", on 2026-12-05, using **T3 Code's default theme colors**: no warm tint and no new color tokens. The mockups are in `C:\Users\jalli\dev\t3ther-redesign\2026-12-05\`; use them for layout only, never for their colors.

The 52px icon rail opens Projects, Bots, Library, Plugins, and Scheduled. The Code and Work toggle in the sidebar drives the existing `sidebarModeFilter`.

Rules for every slice: new fork files instead of growing upstream's `Sidebar.tsx`; existing tokens from `apps/web/src/index.css`; no looping animations; web and desktop (macOS traffic lights, Windows controls); narrow web screens show the rail inside the sidebar sheet; translated copy; command palette entries and keybindings for every space.

1. Rail shell: the rail in `AppSidebarLayout`, wired to the mode filter, replacing the tab strip. Settings, plugins and usage icons move to the rail foot. Collapsing the sidebar keeps the rail visible. Done 2026-12-05. The blueprint artwork became optional that day. Removing the inherited artwork and version badges is tracked in the current release roadmap.
2. Inbox: a drawer with every thread and bot run that needs you, across projects. Code and Work drawers get a one-line "N waiting on you" link to it. The Needs you setting keeps working. Done 2026-12-05. Replaced 2026-12-08 (Josh): the Inbox stayed empty because full-access threads rarely block, so it is gone. A Projects space now comes first in the rail: a `/projects` page with one card per project (last activity, working and waiting counts) that opens the project home. The Code and Work toggle and Bots rail icon show a dot when a thread there waits on you. The Waiting on you setting turns the dots off. Saved `space.inbox` keybindings decode as `space.projects`.
3. Bots drawer: bot cards with status, the next run and daily run and token meters. Done 2026-12-05.
4. Library space: opens the global Library; the drawer lists pinned and recent items. Done 2026-12-05.
5. Tethered pane: the thread beside the coordinator gets a "Tethered to coordinator" bar showing notify-on-finish and a way to detach it. Done 2026-12-05.
6. Inset canvas: the main pane as a rounded inset over the shell, using existing surface tokens.
7. Retake the README and website screenshots after the in-app clasp rollout.

On 2026-12-09, Code and Work moved to a toggle at the top of the sidebar. The rail gained Plugins and Scheduled, which open the existing Settings pages. The thread sidebar now lists Pinned, Folders, and Recents. Pinned project rows open the coordinator and expand to show their threads. Rows default to one line, and the Projects page has a Pinned section.

Later, only if Josh wants it: the bot inspector panel on the right.

## Prompt recipes, not features

Model roles per project (who plans, builds, reviews) and cross-provider review need no code: write them in the project instructions and let the coordinator use `delegate_task`. Ship examples in `docs/fork/recipes/` instead of building them in.

## Status

- Toolchain solved: Vite+ `vp` provides Node 26.13.1 and pnpm 12.14.0.
- Fork: `jallison1193-crypto/T3ther` (renamed from `t3code` on 2026-11-30, with T3ther's description), remote `myfork`. Integration branch `fork/main`, synced daily from upstream by `scripts/fork/sync-upstream.ps1`.
- M1, M2 and M3 done.
- M4 core done (2026-11-18): project home opens the coordinator, threads open beside it, Threads board, settings tabs, opt-in projects-first sidebar, mobile Threads screen. Mobile was checked by tests only; no emulator on the laptop yet.
- M4 project icons outside their group done (calm look). Suggested threads, Library and the digest moved into M4b.
- M4b done so far (2026-11-21): mode tag on threads, All/Code/Work sidebar filter, coding chrome hidden in Work, Work opens on project home, cross-server thread folders, HTML Library (global and per project). Added 2026-11-22: Library pin, rename and "Ask for changes" in the source thread; "Since you were away" digest on the project Threads board; MCP tools for folders and the Library (`t3_folder_read`/`_update`, `t3_library_read`/`_update`); a Files view in the Library listing files threads wrote or edited. Added 2026-11-23: Suggested threads (`t3_thread_suggest` shows a card in the chat; Start opens a prefilled draft). M4b is done. M5 plugins decided 2026-11-23; P1 and P2 done the same day (CSS plugins in Settings > Plugins; agents make them with `t3_plugin_write`, install card and Undo); P3 done the same day (plugin right panel tabs with saved state); P4 done 2026-11-24 (plugin server workers and the Obsidian vault sync test); P5a and P5b done 2026-11-24 (skills, slash commands, instructions, repo plugins, Claude Code plugin folders, MCP servers, hooks and agents); P5c done 2026-11-24 (keybindings for plugin commands and panels); M5 is done. M6 B1 done 2026-11-24 (bots as hidden projects with goal, model, schedule and webhook triggers, Bots tab, bot home, pause, and a Settings switch that hides Bots and blocks their triggers). B2 done 2026-11-25 (bots ask before sending, deleting or changing agent settings, never pay, run only on Claude or Codex, and stop at daily run and token limits). The finishing usability pass is next; B3 to B5 decided later.
- Upstream synced to `dd19bce823` on 2026-11-22 (367 commits). The fork's own Library migration 103 collided with upstream's 103 and was replaced by a service-created index.
- Order: M4b Work mode, then M5 plugins, then M6 bots. Mobile on hold.
- Working name: **T3ther** (a fork of T3 Code). Repo renamed to T3ther on 2026-11-30 (Josh); the new README comes when the fork goes public.
