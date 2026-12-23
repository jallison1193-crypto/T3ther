# Visual replies and MCP apps

Agents can render self-contained HTML visuals (charts, diagrams, tables, image collages, mockups) and interactive MCP Apps in a thread on web, desktop, and mobile.

## Visual replies (HTML renders)

Ask an agent for a visual (e.g. "show this as a chart" or "make a collage of these screenshots"). In standard web and desktop chats, it appears as a card above the agent's reply. Select its title to open it in the right-hand file panel, or use the chevron to expand an inline preview, which can be opened full screen. Native mobile continues to show the visual inline. The page adapts to your light/dark theme and runs sandboxed away from your T3 Code session.

- **Find in thread** searches the text saved when a visual is published. It jumps to the matching visual and outlines it. You cannot search visuals published before this version or on a server without the headless browser.
- **Local images**: Embedded when published so they stay intact even if the original files move or are deleted. Only threads with Full access can reference a local image by path; other threads embed it as a `data:` URI.
- **Preview browser**: Before publishing, agents verify their visual with T3 Code's bundled headless Chromium (~120 MB one-time download, shared with [remote browser tabs](./remote-access.md#browser-host-setup)).
- **Network restrictions**: Previews can load public CDN assets but block private/local-network IPs. If Clash/Mihomo fake-IP DNS causes CDN loads to fail, inline the resource, add the host to `fake-ip-filter`, or switch proxy DNS to `redir-host`.

## Find visual replies

On web and desktop, open **Library** from the sidebar to find pages across your environments. Open a project's **Library** tab to see pages from that project. When Work mode is on or you have Work threads, use the **All**, **Code**, or **Work** filter to narrow by the source thread's mode.

Select a page to open it full screen, or use **Open source thread** to return to the conversation. From a page's menu, you can pin it to the top of the library, rename it (leave the name blank to restore the original title), or choose **Ask for changes** (also available in the full-screen preview) to open its source thread with a draft prompt ready to edit. When the library shows **Load more**, it can still find pages further back. A notice lists environments it could not search. Agents can also list, pin, unpin, and rename pages in the library.

Asking an agent to revise a page it already made publishes a new version of that page. Each version still appears in the library on its own. **Copy link** from a page's menu links to that exact version, and it keeps working after a revision. **Copy link to latest** always opens the newest version. When you open an older version, a note says a newer one exists, with a button to open it.

**Download HTML**, in a page's menu or the full-screen preview, saves the version you are looking at as a `.html` file.

To change a page yourself, open it from the library and choose **Edit**. The HTML sits beside a live preview. **Save as new version** keeps the version you started from and adds yours as the newest one, listed as **Edited by you**. The agent that made the page is not told about your edit, so a later revision from it starts from its own copy unless you tell it otherwise. Editing needs permission to operate the environment. In the desktop app, the preview may not load scripts or styles the page pulls from other websites; the saved page does.

Open **Review** in the Library preview to see the version history. Select a version to open its preview and comments. You and your agents can leave a comment, reply, and resolve or reopen a discussion. Read-only access lets you read the discussion. Posting and changing its status require permission to operate the environment.

Switch to **Files** to browse files threads wrote or edited, newest first, across the same mode and project filters. Select a file to view it in its source thread's file viewer (a file outside the workspace opens the thread instead), or use **Open source thread** to jump to the conversation.

## MCP apps

MCP servers supporting the [MCP Apps](https://github.com/modelcontextprotocol/ext-apps) standard render interactive UIs directly below their tool calls (supported on Codex and Claude Code 2.1.301+ on up-to-date T3 servers).

- **Safety**: T3 Code asks before an MCP app runs non-read-only server tools, posts messages to the thread, opens links (mobile), or saves files. Navigating away from its own page stops the app.
- **Session requirement**: Apps remain viewable after a turn ends, but interacting with them requires the thread's agent session to be running.
- **Full screen**: Expand an app full screen and press `Esc` (or the corner button) to return to the thread.
