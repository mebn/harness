// Browser use: agents drive the browser tabs in their group's panel. The UI registers each
// browser tab's <webview> under its group's session; the agent CLIs reach the tabs through
// Harness's MCP server (browser/mcp.ts), which hands each session its own address.
import { webContents } from "electron";
import { McpServer } from "../browser/mcp";
import { Page, ToolError } from "../browser/page";
import { runTool, TOOLS, type TabInfo, type Tabs, type ToolResult } from "../browser/tools";
import type { McpServerConfig } from "../provider";
import type { Store } from "../store/store";
import {
  EventBrowserActivity, EventBrowserClose, EventBrowserOpen, EventBrowserShow,
  type BrowserActivity, type BrowserOpen, type BrowserTabRef, type Emitter,
} from "./events";

const ENABLED_KEY = "browser.enabled";
/** How long to wait for the UI to show a browser tab the agent asked for. */
const OPEN_TIMEOUT = 15_000;

const INSTRUCTIONS = `Harness's browser tools drive a browser tab in the panel next to this chat; the user sees what you do there. Logins the user made in that browser are shared.
Read the page with browser_snapshot: an accessibility outline where elements you can act on have refs like [ref=e12]. Act with those refs (browser_click, browser_type, browser_select…). Each action's result already says what changed on the page, so don't take a new snapshot after every step. On long pages use browser_find or browser_snapshot with interactive: true. Use browser_screenshot only to check how something looks.`;

interface Entry {
  sessionId: string;
  tabId: string;
  page: Page;
}

type Waiter = (e: Entry) => void;

export class BrowserService {
  private entries = new Map<string, Entry>();
  /** sessionId -> the tab the agent works in */
  private current = new Map<string, string>();
  private waiters = new Map<string, Set<Waiter>>();
  private mcp: McpServer;

  constructor(
    private store: Store,
    private emit: Emitter,
  ) {
    this.mcp = new McpServer({
      instructions: INSTRUCTIONS,
      tools: () => TOOLS,
      call: (sessionId, name, args) => this.call(sessionId, name, args),
    });
  }

  /** Whether agents get the browser tools (from their next start). */
  Enabled(): boolean {
    return this.store.getJSON<boolean>(ENABLED_KEY) ?? true;
  }

  SetEnabled(on: boolean): void {
    this.store.setJSON(ENABLED_KEY, on);
  }

  /** A browser tab's page is up (or loaded again): tabId's <webview> is web contents wcId. */
  Register(sessionId: string, tabId: string, wcId: number): void {
    const wc = webContents.fromId(wcId);
    if (!wc || wc.isDestroyed() || wc.getType() !== "webview") throw new Error("not a browser tab");
    const known = this.entries.get(tabId);
    if (known && known.page.wc === wc && known.sessionId === sessionId) return;
    const entry: Entry = { sessionId, tabId, page: known?.page.wc === wc ? known.page : new Page(wc) };
    this.entries.set(tabId, entry);
    wc.once("destroyed", () => {
      if (this.entries.get(tabId) === entry) this.entries.delete(tabId);
    });
    for (const w of this.waiters.get(sessionId) ?? []) w(entry);
  }

  /** A browser tab closed or its page went away. */
  Unregister(tabId: string): void {
    this.entries.delete(tabId);
  }

  /** The MCP servers a session's agent starts with. */
  async servers(sessionId: string): Promise<McpServerConfig[]> {
    if (!this.Enabled()) return [];
    return [
      {
        name: "harness",
        url: await this.mcp.url(sessionId),
        readOnlyTools: TOOLS.filter((t) => t.annotations?.readOnlyHint).map((t) => t.name),
      },
    ];
  }

  shutdown() {
    this.mcp.close();
  }

  private async call(sessionId: string, name: string, args: unknown): Promise<ToolResult> {
    const tabs = this.tabs(sessionId, name);
    return runTool(tabs, name, args);
  }

  private sessionEntries(sessionId: string): Entry[] {
    return [...this.entries.values()].filter((e) => e.sessionId === sessionId && e.page.alive);
  }

  /** A session's tabs as the tools see them; tool names the call, for the tab's activity. */
  private tabs(sessionId: string, tool: string): Tabs {
    const use = (e: Entry): Page => {
      this.current.set(sessionId, e.tabId);
      this.emit(EventBrowserActivity, { tabId: e.tabId, tool } satisfies BrowserActivity);
      return e.page;
    };
    return {
      page: async () => {
        const mine = this.sessionEntries(sessionId);
        const cur = mine.find((e) => e.tabId === this.current.get(sessionId)) ?? mine[mine.length - 1];
        if (cur) return use(cur);
        // None is showing: the UI shows the group's browser tab, or opens one.
        const e = await this.request(sessionId, { sessionId, url: "about:blank", fresh: false });
        return use(e);
      },
      list: (): TabInfo[] => {
        const cur = this.current.get(sessionId);
        return this.sessionEntries(sessionId).map((e) => ({ id: e.tabId, title: e.page.title(), url: e.page.url(), current: e.tabId === cur }));
      },
      open: async (url) => use(await this.request(sessionId, { sessionId, url, fresh: true })),
      select: (id) => {
        const e = this.entries.get(id);
        if (!e || e.sessionId !== sessionId || !e.page.alive) throw new ToolError(`There's no tab ${id}. browser_tabs with action list shows them.`);
        this.emit(EventBrowserShow, { sessionId, tabId: id } satisfies BrowserTabRef);
        return use(e);
      },
      close: (id) => {
        const e = this.entries.get(id);
        if (!e || e.sessionId !== sessionId) throw new ToolError(`There's no tab ${id}.`);
        this.entries.delete(id);
        if (this.current.get(sessionId) === id) this.current.delete(sessionId);
        this.emit(EventBrowserClose, { sessionId, tabId: id } satisfies BrowserTabRef);
      },
    };
  }

  /** Asks the UI for a browser tab and waits until its page registers. */
  private request(sessionId: string, open: BrowserOpen): Promise<Entry> {
    const before = new Set(this.sessionEntries(sessionId).map((e) => e.tabId));
    return new Promise<Entry>((resolve, reject) => {
      let set = this.waiters.get(sessionId);
      if (!set) this.waiters.set(sessionId, (set = new Set()));
      const done = () => {
        clearTimeout(timer);
        set.delete(waiter);
      };
      const waiter: Waiter = (e) => {
        if (open.fresh && before.has(e.tabId)) return;
        done();
        resolve(e);
      };
      const timer = setTimeout(() => {
        done();
        reject(new ToolError("Couldn't open a browser tab. Harness's window may be closed; ask the user to open it."));
      }, OPEN_TIMEOUT);
      set.add(waiter);
      this.emit(EventBrowserOpen, open);
    });
  }
}
