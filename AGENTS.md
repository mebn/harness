# Rules

- `README.md` holds only the title and how to run the app. Don't add architecture, notes or
  anything else there; documentation for working on the code goes in this file.
- Don't add personal tooling (launch scripts, shortcuts) to the repo.
- Use npm (not Bun, pnpm or yarn).

# Layout

Harness is an Electron app written in TypeScript, built with electron-vite and packaged with
electron-builder.

- `src/main/`: the main process. It owns the database (`node:sqlite`), agent runs, terminals
  (`node-pty`), the tray, the windows and the quick chat's hotkey (`uiohook-napi` for double
  taps, Electron's `globalShortcut` for combinations).
  - `services/`: what the UI calls. A service's methods that start with a capital letter
    (`ChatService.Send`) are callable from the UI; everything else stays in the main process.
    Services send events to every window through the `Emitter` they are given.
  - `provider/`: the agent CLIs (Claude Code, Codex, Copilot) and their protocols.
  - `forge/`: GitHub and GitLab API clients behind `ForgeService` (issues, boards, merge
    requests, todos). Accounts and their tokens (encrypted with `safeStorage`) are stored under
    the `forge.accounts` key; a workspace is matched to an account by its git remote's host.
  - `browser/`: browser use. Agents drive the browser tabs in their group's panel. Each tab's
    `<webview>` registers with `BrowserService` under the group's chat (session); the tools
    (`tools.ts`, modelled on Playwright MCP's) control it over CDP through
    `webContents.debugger` (`page.ts`), so no debugging port is opened and nothing but the
    browser tabs is reachable. Pages are read as an accessibility outline with refs
    (`snapshot.ts`); actions return only what changed. `mcp.ts` serves the tools as an MCP
    server (Streamable HTTP, JSON replies) on 127.0.0.1 with a random path token per session,
    and each provider gets it at start: Claude `--mcp-config` (read-only tools in
    `--allowedTools`), Codex `-c mcp_servers.harness.url=…`, Copilot ACP's `mcpServers` (when
    it takes HTTP servers). Agents in WSL reach it only with WSL's mirrored networking. The
    `browser.enabled` key turns it off.
  - `ipc.ts` serves calls and events, `protocol.ts` serves the built UI and attachments from
    `harness://app/`, `windows.ts` has the main window and the quick chat.
- `src/preload/`: exposes `window.harness` (calls, events, window controls, dialogs).
- `src/shared/`: types (and event names) shared by the main process and the UI. Types only.
- `ui/`: the React UI. `ui/src/lib/backend.ts` is its only way to the main process: typed
  service proxies, `Events`, window controls, links and file dialogs.
- `resources/`: files the main process loads at runtime (the tray icon). `build/`: app icons
  for packaging.

Data lives in `<user config dir>/harness` (`%APPDATA%\harness` on Windows). `HARNESS_DB` (a
database path) moves all of it, Electron's own data included, so separate databases are
separate instances that can run side by side.

# Working from the installed build (Windows)

Harness is developed from inside an installed build in `%LOCALAPPDATA%\Programs\Harness`. It
keeps running in the tray when its window closes. Agents work on this checkout from there, so:

- Never quit, kill or restart the running Harness, and never run `npm run dev` or the
  installer against the default data directory: each ends the agent's own session.
- To try a change, build and start a separate instance with its own data directory:

  ```powershell
  npm run build
  $env:HARNESS_DB = "$env:TEMP\harness-test\harness.db"; npx electron .
  ```

  Stop it afterwards with Quit Harness in its tray icon's menu.

## Updating the installed build

`npm run dist` builds `dist\Harness-Setup-<version>.exe`. The installer closes the running
Harness (stopping its agents) before it installs, so leave running it to the user, once the
agents are done.
