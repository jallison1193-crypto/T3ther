# T3ther alpha 1

The first public release of T3ther, an independent fork of [T3 Code](https://github.com/pingdotgg/t3code). It is not affiliated with, endorsed by or maintained by T3 Tools, Inc.

**This is an alpha.** One person has tested it, on Windows only. The fork's own features have not been checked on macOS, Linux or iOS. There is a Windows installer; on macOS and Linux you run it from source (see [Install](#install)).

Based on T3 Code 0.1.13, synced with upstream `main` on December 4, 2026.

## What's in it

### Projects that plan their own work

- Project instructions that reach every thread, whichever agent runs it.
- Project memory (`MEMORY.md`) and knowledge files that every agent can read and search.
- A coordinator thread that plans, starts threads for each piece of work and wakes when they finish.
- Project home: the coordinator with threads open beside it, a Threads board grouped by state and a "Since you were away" line.
- Suggested threads an agent proposes and you start with one click.
- An optional projects-first sidebar with a Needs you section across every project.

### Work mode

- A Work mode for non-coding work that hides diffs, terminals and branch controls.
- A left rail for Code / Work / Bots / Library, with a collapsible sidebar.
- Thread folders you name yourself.
- A Library of the pages and files threads made, for everything or one project at a time.

### Plugins

- Ask an agent for a plugin and get an install card with Undo.
- CSS, right panel tabs, slash commands, skills, instructions, keyboard shortcuts, MCP servers and background workers.
- Approval before anything runs outside the sandbox, and again when it changes.
- Claude Code plugin folders load as T3ther plugins. Hooks and subagents reach Claude threads only.
- Repo plugins stay off until you turn them on.

### Bots

- Named agents with a goal, model, memory, schedules and webhooks.
- A safety gate: sending, deleting, fetching web pages and changing agent settings wait for you; paying is blocked by default or asks each time.
- "Always allow" rules per bot, which you can remove.
- Daily run and token limits.
- A private browser per bot, with a sign-in handoff to you; the bot carries on by itself afterwards.
- An optional daily summary.
- Supported on Claude, Codex and Antigravity. Other providers only with the "Provider's own approvals (less safe)" option.

### Computer use (desktop)

- A companion window that follows a thread while its agent uses the computer.
- A take-back notice at the top of the screen: Take back control or Esc stops the agent.
- An opt-in Windows Desktop plugin for bots, with approval for every click and keystroke.

### Languages

- The fork's text is in all 10 interface languages, translated and checked with AI.

## Install

**Windows:** download `T3ther-<version>-x64.exe` below and run it. It installs beside T3 Code and keeps its data in `~/.t3ther`.

- The installer isn't signed yet, so SmartScreen warns you. Click **More info**, then **Run anyway**.
- The app doesn't update itself yet. Install the next release over this one.

**From source** (any OS): run the server. It serves the web app.

```sh
git clone -b fork/main https://github.com/jallison1193-crypto/T3ther.git t3ther
cd t3ther
vp i
vp run build:desktop
node apps/server/dist/bin.mjs --base-dir ~/.t3ther
```

You need [Vite+](https://viteplus.dev/guide/) first. Full steps are in the [README](../../../README.md#install).

- **Desktop app on macOS and Linux:** not in this release.
- **Phone:** use the regular T3 Code app and connect it to your T3ther server. T3ther's own features don't show there yet.
- **Telemetry:** off by default. T3 Code's usage reporting only runs if you set `T3CODE_TELEMETRY_ENABLED=true`, and it then goes to T3 Code's collector.

## Known limits

- Bots run on the computer that hosts T3ther.
- The bot safety gate judges actions by tool name and command text. A script a bot writes can still reach the network without asking.
- Payments are spotted by wording only, so a browser checkout can slip past.
- Plugin workers lock folders but can't block network access yet.
- The companion window and take-back notice have only been checked on Windows.
- Places that mean official T3 Code still say so, such as the phone app, app.t3.codes and T3 Connect.

## Missing and coming later

- Bots on a VPS home of their own (on hold).
- Chat bridges for Telegram, Slack and iMessage (on hold).
- T3ther features in the phone app, including finishing a bot's sign-in from your phone (on hold).

## Thanks

Built on [T3 Code](https://github.com/pingdotgg/t3code) by T3 Tools, Inc. MIT licensed; the original copyright notice is kept.
