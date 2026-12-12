<p align="center">
  <a href="https://jallison1193-crypto.github.io/T3ther/"><img src=".github/readme/t3ther-clasp.svg" width="64" height="64" alt="T3ther website" /></a>
</p>

<h1 align="center">T3ther</h1>

<p align="center"><strong>Your AI agents, tethered into one team.</strong></p>

<p align="center">Bring the Claude, Codex, Gemini and Grok subscriptions you already pay for. T3ther gives them shared projects and memory, a coordinator that hands out the work, bots that keep going while you're away, and plugins you get just by asking. For code, and for everything else.</p>

<p align="center">
  <a href="https://jallison1193-crypto.github.io/T3ther/">Website</a>
  ·
  <a href="https://github.com/jallison1193-crypto/T3ther/releases">Windows downloads</a>
</p>

<p align="center">
  <img src=".github/readme/t3ther-showcase-transparent.webp" alt="T3ther Projects in dark mode with a new chat in light mode in front." />
</p>

> [!WARNING]
> **Alpha.** One person has tested this, on Windows only. The fork's own features have not been checked on macOS, Linux or iOS. Expect rough edges, and keep backups of anything a bot or agent can touch.

T3ther is an independent fork of [T3 Code](https://github.com/pingdotgg/t3code). It is not affiliated with, endorsed by or maintained by T3 Tools, Inc. Please don't ask the T3 Code team for help with T3ther.

**Testers and contributors wanted.** T3ther is built by one person, so every bug report and pull request helps. I especially need help building the macOS desktop app. See [Help wanted](#help-wanted).

## What T3ther adds

Everything in T3 Code still works: your own agent subscriptions, every provider in one app, worktrees, diffs and remote access. T3ther adds these on top.

### Projects that plan their own work

- **Project instructions** go to every thread in the project, whichever agent runs it.
- **Project memory and knowledge files.** Each project has a shared `MEMORY.md` and a folder of documents that any agent can read and search.
- **A coordinator thread** plans the work, starts threads for each piece and wakes up when they finish.
- **Project home** opens on the coordinator. Threads it starts open beside it, and a **Threads board** groups the rest by state, with a "Since you were away" line for what changed.
- **Suggested threads.** An agent can propose follow-up threads; you start one with a click.
- An optional **projects-first sidebar** with a **Needs you** section for anything waiting on you, across every project.

### Work mode

- Switch to **Work** for writing, research and planning. It hides diffs, terminals and branch controls. Your threads and projects stay the same in both modes.
- A left rail for **Code / Work / Bots / Library**, with a collapsible sidebar.
- **Thread folders** you name yourself, such as "Taxes" or "Client work".
- A **Library** of the pages and files your threads made, for everything or one project at a time. Pin, rename, or ask the source thread for changes.

### Plugins

Ask any agent for a change, such as "make the sidebar denser" or "add a Pomodoro panel", and get a working plugin with an install card and Undo.

- Plugins can add CSS, right panel tabs, slash commands, skills, instructions, keyboard shortcuts, MCP servers and background workers.
- Anything that runs outside the sandbox (MCP servers, hooks, workers) asks for your approval first and asks again when it changes.
- A Claude Code plugin folder works as a T3ther plugin. Hooks and subagents apply to Claude threads only.
- Repo plugins in a project's `.t3/plugins/` stay off until you turn them on.
- Settings > Plugins has a switch that turns all plugins off.

[Plugins guide](./docs/user/plugins.md)

### Bots

A bot is a named agent with a goal, a model, memory and triggers (a schedule or a webhook). It works on your own subscriptions and your own machine.

- **Safety gate.** Sending, deleting, fetching web pages and changing agent settings wait for your approval. Paying is blocked unless you switch a bot to "Ask me each time". You can save an "Always allow" rule for one bot and remove it later.
- **Daily limits** on runs and tokens, 24 runs and 2 million tokens a day by default.
- **Its own browser.** Each bot has a private browser profile. When a site needs a login, the bot asks you to sign in, then carries on by itself.
- **Daily summary** (optional): once a day the bot writes up what it did and what waits on you.
- Bots run on **Claude, Codex and Antigravity**. Other providers are blocked unless you pick the clearly marked "Provider's own approvals (less safe)" option for that bot.
- Turn all bots off in **Settings > Bots**.

[Bots guide](./docs/user/bots.md)

### Computer use on the desktop

- A small **companion window** follows a thread while its agent uses your computer. It stays on top, lets clicks pass through and is hidden from the agent's screenshots on Windows.
- A **take-back notice** shows at the top of the screen while an agent controls the computer. Click **Take back control** or press Esc to stop it.
- An opt-in **Windows Desktop plugin** lets bots see open windows. Each click or keystroke needs your approval.

These are desktop only, and only checked on Windows so far.

### Languages

The interface comes in 10 languages: English, Chinese, French, German, Japanese, Korean, Brazilian Portuguese, Russian, Spanish and Swedish. T3ther's own text was translated and checked with AI, not by native speakers, so corrections are welcome.

## Supported agents

T3ther works with every agent T3 Code supports: Claude Code, Codex, Cursor, Grok Build, OpenCode, Antigravity, Kiro, Pi, Muse Code, fx, and any [ACP](./docs/user/providers-acp.md) agent from the registry. Install the agent and sign in to it first. [Provider setup](./docs/user/install.md#providers) has the steps for each one.

Bots run only on Claude, Codex and Antigravity (see [Bots](#bots)).

## Install

For this alpha there is a Windows installer, or you can run T3ther from source. Here is what works today.

| How                                                                                     | Status                                                                                                                                                                                                                                                                                                                                                                      |
| --------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Server with the web app, from source                                                    | Works. Steps below.                                                                                                                                                                                                                                                                                                                                                         |
| Desktop app for Windows                                                                 | Download `T3ther-<version>-x64.exe` from [Releases](https://github.com/jallison1193-crypto/T3ther/releases). It installs beside T3 Code and keeps its data in `~/.t3ther`. See [Desktop app](#desktop-app-windows).                                                                                                                                                         |
| Desktop app for macOS and Linux                                                         | Not yet. Run the server from source. Can you help build the Mac app? See [Help wanted](#help-wanted).                                                                                                                                                                                                                                                                       |
| `npx t3`, the t3.codes install scripts, Homebrew, winget and the other package managers | These install official T3 Code, not T3ther.                                                                                                                                                                                                                                                                                                                                 |
| app.t3.codes                                                                            | That is official T3 Code's web app. It can connect to a T3ther server, but it won't show T3ther's features.                                                                                                                                                                                                                                                                 |
| Phone                                                                                   | Use the regular T3 Code app for [iOS](https://apps.apple.com/us/app/t3-code-remote-claude-more/id6787819824) or [Android](https://play.google.com/store/apps/details?id=com.t3tools.t3code) and connect it to your T3ther server, at home or through [T3 Connect](#reach-t3ther-from-anywhere-t3-connect). Your threads show up there, but T3ther's own features don't yet. |

### Desktop app (Windows)

1. Download `T3ther-<version>-x64.exe` from [Releases](https://github.com/jallison1193-crypto/T3ther/releases) and run it.
2. The installer isn't signed yet, so Windows SmartScreen warns you. Click **More info**, then **Run anyway**.

On Windows 0.1.13, download the newer installer from Releases and run it over the old version. From 0.1.14 onward, use **Settings > Version > Check for Updates**. The updater only sees releases published as Latest on GitHub. Drafts and pre-releases won't appear.

### Reach T3ther from anywhere (T3 Connect)

T3 Connect is T3 Code's tunnel service, run by T3 Tools. Sign in with a T3 account, and the T3 Code phone app and app.t3.codes can reach your T3ther from outside your home network. No Tailscale or router setup needed.

In the desktop app, open **Settings > Sharing & access**, turn on **T3 Connect** and sign in.

**If T3 Code is installed on the same computer,** the two apps share T3 Code's `t3code://` sign-in links, and Windows sends those links to whichever app you opened last. The in-app sign-in can then finish in T3 Code, or keep asking you to retry. Sign in from your browser instead:

```powershell
& "$HOME\.t3ther\bin\t3.cmd" connect --headless --base-dir "$HOME\.t3ther"
```

Open the link it prints, approve the code, then quit and reopen T3ther.

### Run the server from source

1. Install [Vite+](https://viteplus.dev/guide/). It brings the right Node and pnpm versions.

   ```sh
   curl -fsSL https://vite.plus | bash
   # Windows PowerShell: irm https://vite.plus/ps1 | iex
   ```

2. Clone the `fork/main` branch, install and build.

   ```sh
   # On Windows, add -c core.longpaths=true after "git clone"
   git clone -b fork/main https://github.com/jallison1193-crypto/T3ther.git t3ther
   cd t3ther
   vp i
   vp run build:desktop
   ```

3. Optional: to use [T3 Connect](#reach-t3ther-from-anywhere-t3-connect), create a file named `.env.local` in the `t3ther` folder with T3 Code's public sign-in settings, then run `vp run build:desktop` again:

   ```sh
   T3CODE_CLERK_PUBLISHABLE_KEY=pk_live_Y2xlcmsudDMuY29kZXMk
   T3CODE_CLERK_JWT_TEMPLATE=t3-relay
   T3CODE_CLERK_CLI_OAUTH_CLIENT_ID=hzxSgY2cH10sDU2r
   T3CODE_RELAY_URL=https://relay.t3.codes
   ```

   Once the server is running, sign in with `node apps/server/dist/bin.mjs connect --base-dir ~/.t3ther`.

4. Start it with its own data folder, so it never shares data with an installed T3 Code.

   ```sh
   node apps/server/dist/bin.mjs --base-dir ~/.t3ther
   ```

   It opens the web app in your browser. To use it from your phone or another computer, see [remote access](./docs/user/remote-access.md).

To update, run `git pull`, then `vp i` and `vp run build:desktop` again. Don't use `t3 update`; it installs official T3 Code.

### Telemetry

T3ther sends no usage data by default. T3 Code's telemetry code is still there, and it reports to T3 Code's collector, so it only runs if you set `T3CODE_TELEMETRY_ENABLED=true`. [Telemetry](./docs/user/telemetry.md) has the details.

## Missing and coming later

These are on hold or still being built.

- **Bots on a server of their own.** Bots run on the computer that hosts T3ther. A home on a VPS is on hold.
- **Chat bridges.** Talking to a bot from Telegram, Slack or iMessage is on hold.
- **T3ther features in the phone app.** Phones use the regular T3 Code app, so bots, Work mode, plugins and the Library don't show there yet. That includes finishing a bot's sign-in from your phone; use the web or desktop app for that for now.

## Documentation

- [Bots](./docs/user/bots.md)
- [Plugins](./docs/user/plugins.md)
- [Working with threads](./docs/user/thread-sidebar.md): projects sidebar, Work mode, folders, companion window
- [Settings and projects](./docs/user/project-settings.md): coordinator thread, scheduled tasks
- [Visual replies and the Library](./docs/user/html-renders.md)
- [All docs](./docs/user/README.md). Most pages come from T3 Code and describe features T3ther shares.

## Help wanted

T3ther is a one-person project, and I'd love help testing it and building it.

- **Test it.** Use it on your own projects and report what breaks. Reports from macOS, Linux and iOS help most, since only Windows has been tested.
- **Build the Mac app.** There is no macOS desktop app yet, and I don't have a Mac to build or test one. If you have a Mac and know Electron, this is the biggest help you could give.
- **Fix bugs and add features.** Small pull requests are welcome. For a large one, open an issue first so we can agree on the approach.

When you report a bug, include your OS, the agent you used, and steps to reproduce.

- Report T3ther bugs in this repository's [Issues](https://github.com/jallison1193-crypto/T3ther/issues), not to T3 Code.
- If the same bug happens in official T3 Code, report it [there](https://github.com/pingdotgg/t3code) under their rules.

## Support the project

If T3ther saves you time, you can [buy me a coffee](https://buymeacoffee.com/jallison118) or use the **Sponsor** button at the top of this page.

## Built on T3 Code

T3ther is built on [T3 Code](https://github.com/pingdotgg/t3code) by T3 Tools, Inc. Thanks to the T3 Code team and contributors for the app and for keeping its source open.

## License

The source code is under the [MIT License](./LICENSE), including the original copyright notice of T3 Tools, Inc. The license covers source code only. T3 Tools' names, logos and icons are their trademarks; see [TRADEMARK.md](./TRADEMARK.md). T3ther is not affiliated with T3 Tools, Inc.
