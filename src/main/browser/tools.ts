// The browser tools an agent gets: what each takes (JSON Schema, as MCP lists them) and what it
// does to the session's browser tab. Modelled on Playwright MCP's, kept small: the agent reads
// the page as an outline with refs (browser_snapshot), acts on refs, and each action's result
// tells only what changed.
import { keyEvents } from "./keys";
import { dialogText, sleep, ToolError, type Page } from "./page";

export type Content = { type: "text"; text: string } | { type: "image"; data: string; mimeType: string };

export interface ToolResult {
  content: Content[];
  isError?: boolean;
}

export interface TabInfo {
  id: string;
  title: string;
  url: string;
  current: boolean;
}

/** The browser tabs a session's agent drives: its group's browser tabs in the panel. */
export interface Tabs {
  /** The tab the agent works in, opening one when the group has none. */
  page(): Promise<Page>;
  list(): TabInfo[];
  open(url: string): Promise<Page>;
  select(id: string): Page;
  close(id: string): void;
}

export interface Tool {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations?: { readOnlyHint?: boolean; destructiveHint?: boolean; openWorldHint?: boolean; title?: string };
  run(tabs: Tabs, args: any): Promise<ToolResult>;
}

const mac = process.platform === "darwin";

const ref = { type: "string", description: "The element's ref from the snapshot, e.g. e12." };

function text(s: string): ToolResult {
  return { content: [{ type: "text", text: s }] };
}

/** An action on the page: runs it, waits for the page to settle and reports what changed. */
async function act(tabs: Tabs, fn: (p: Page) => Promise<string | void>, wantSnapshot = true): Promise<ToolResult> {
  const page = await tabs.page();
  await page.attach();
  page.ensureNoDialog();
  const done = (await fn(page)) || "";
  await page.settle();
  if (!wantSnapshot) return text(done || "Done.");
  const report = await page.report();
  return text(done ? `${done}\n\n${report}` : report);
}

async function ready(tabs: Tabs): Promise<Page> {
  const page = await tabs.page();
  await page.attach();
  page.ensureNoDialog();
  return page;
}

function checkUrl(url: string): string {
  let v = url.trim();
  if (!/^([a-z][a-z0-9+.-]*:\/\/|about:|data:|javascript:|file:)/i.test(v)) {
    v = (/^(localhost|127\.|\[::1\]|\d+\.\d+\.\d+\.\d+)/i.test(v) ? "http://" : "https://") + v;
  }
  if (!/^(https?:|about:blank$)/i.test(v)) throw new ToolError("Only http and https pages can be opened.");
  return v;
}

async function navigate(page: Page, url: string) {
  try {
    await Promise.race([page.wc.loadURL(url), sleep(20_000)]);
  } catch (err) {
    // Aborted loads are redirects or downloads; the page reports where it ended up.
    const msg = err instanceof Error ? err.message : String(err);
    if (!/ERR_ABORTED|\(-3\)/.test(msg)) throw new ToolError(`Couldn't load ${url}: ${msg.replace(/^.*?(ERR_[A-Z_]+).*$/s, "$1")}`);
  }
}

export const TOOLS: Tool[] = [
  {
    name: "browser_navigate",
    description: "Open a URL in the browser tab, or go back, forward or reload.",
    inputSchema: {
      type: "object",
      properties: {
        url: { type: "string", description: "The address to open (localhost:3000 works)." },
        go: { type: "string", enum: ["back", "forward", "reload"], description: "Instead of a url." },
      },
    },
    annotations: { openWorldHint: true },
    run: (tabs, a) =>
      act(tabs, async (p) => {
        if (a.go === "back") {
          if (!p.wc.navigationHistory.canGoBack()) return "There's no page to go back to.";
          p.wc.navigationHistory.goBack();
        } else if (a.go === "forward") {
          if (!p.wc.navigationHistory.canGoForward()) return "There's no page to go forward to.";
          p.wc.navigationHistory.goForward();
        } else if (a.go === "reload") {
          p.wc.reload();
        } else if (typeof a.url === "string" && a.url.trim()) {
          await navigate(p, checkUrl(a.url));
        } else {
          throw new ToolError("Pass url, or go: back, forward or reload.");
        }
      }),
  },
  {
    name: "browser_snapshot",
    description:
      "The page as an accessibility outline. Elements you can act on have refs ([ref=e12]) for the other tools. Prefer this to screenshots. Action results already include what changed, so call this only when you need the whole page again.",
    inputSchema: {
      type: "object",
      properties: {
        ref: { type: "string", description: "Only this element and what's inside it." },
        interactive: { type: "boolean", description: "Only elements with refs (and headings), as a flat list. Smallest." },
      },
    },
    annotations: { readOnlyHint: true },
    run: async (tabs, a) => {
      const page = await ready(tabs);
      const root = typeof a.ref === "string" && a.ref ? page.node(a.ref) : undefined;
      return text(await page.snapshot({ root, interactive: !!a.interactive }));
    },
  },
  {
    name: "browser_find",
    description: "Search the page's outline for text (case-insensitive). Returns the matching lines with their refs. Cheaper than a snapshot of a long page.",
    inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] },
    annotations: { readOnlyHint: true },
    run: async (tabs, a) => {
      const page = await ready(tabs);
      const q = String(a.text ?? "").toLowerCase();
      if (!q) throw new ToolError("Pass the text to look for.");
      const hits = (await page.lines()).filter((l) => l.toLowerCase().includes(q)).map((l) => l.trim());
      if (hits.length === 0) return text(`Nothing on the page matches "${a.text}".`);
      const shown = hits.slice(0, 40);
      return text(`${shown.join("\n")}${hits.length > shown.length ? `\n… ${hits.length - shown.length} more` : ""}`);
    },
  },
  {
    name: "browser_click",
    description: "Click an element.",
    inputSchema: {
      type: "object",
      properties: {
        ref,
        double: { type: "boolean" },
        button: { type: "string", enum: ["left", "right", "middle"] },
        modifiers: { type: "array", items: { type: "string", enum: ["Alt", "Control", "Meta", "Shift"] } },
        force: { type: "boolean", description: "Click even if another element covers it." },
      },
      required: ["ref"],
    },
    run: (tabs, a) =>
      act(tabs, async (p) => {
        const pt = await p.point(String(a.ref), !!a.force);
        const bits = { Alt: 1, Control: 2, Meta: 4, Shift: 8 } as Record<string, number>;
        const modifiers = (Array.isArray(a.modifiers) ? a.modifiers : []).reduce((m: number, k: string) => m | (bits[k] ?? 0), 0);
        await p.click(pt, a.button ?? "left", a.double ? 2 : 1, modifiers);
      }),
  },
  {
    name: "browser_type",
    description: "Replace the text in a field (input, textarea or editable element) with text. submit presses Enter after.",
    inputSchema: {
      type: "object",
      properties: { ref, text: { type: "string" }, submit: { type: "boolean" } },
      required: ["ref", "text"],
    },
    run: (tabs, a) =>
      act(tabs, async (p) => {
        const kind = await p.call<string>(String(a.ref), TYPE_FN, [String(a.text ?? "")]);
        if (kind === "none") throw new ToolError(`Element ${a.ref} isn't a text field.`);
        if (a.submit) for (const e of keyEvents("Enter", mac)) await p.send("Input.dispatchKeyEvent", e);
      }),
  },
  {
    name: "browser_press",
    description: 'Press a key or combination in the focused element, e.g. "Enter", "Escape", "ArrowDown", "Control+a".',
    inputSchema: { type: "object", properties: { key: { type: "string" } }, required: ["key"] },
    run: (tabs, a) =>
      act(tabs, async (p) => {
        let events: Record<string, unknown>[];
        try {
          events = keyEvents(String(a.key ?? ""), mac);
        } catch (err) {
          throw new ToolError(err instanceof Error ? err.message : String(err));
        }
        for (const e of events) await p.send("Input.dispatchKeyEvent", e);
      }),
  },
  {
    name: "browser_hover",
    description: "Move the mouse over an element (to open a menu or tooltip).",
    inputSchema: { type: "object", properties: { ref }, required: ["ref"] },
    run: (tabs, a) =>
      act(tabs, async (p) => {
        await p.mouse("mouseMoved", await p.point(String(a.ref), true));
      }),
  },
  {
    name: "browser_select",
    description: "Choose options in a <select>, by value or label.",
    inputSchema: {
      type: "object",
      properties: { ref, values: { type: "array", items: { type: "string" } } },
      required: ["ref", "values"],
    },
    run: (tabs, a) =>
      act(tabs, async (p) => {
        const values = (Array.isArray(a.values) ? a.values : [a.values]).map(String);
        const r = await p.call<{ error?: string; chosen?: string[] }>(String(a.ref), SELECT_FN, [values]);
        if (r.error) throw new ToolError(r.error);
        return `Selected: ${(r.chosen ?? []).join(", ")}`;
      }),
  },
  {
    name: "browser_scroll",
    description: "Scroll an element into view (ref), or scroll the page (or the element under its center) up or down by screens.",
    inputSchema: {
      type: "object",
      properties: {
        ref,
        direction: { type: "string", enum: ["up", "down"] },
        screens: { type: "number", description: "How far, in screen heights (default 1)." },
      },
    },
    run: (tabs, a) =>
      act(tabs, async (p) => {
        if (typeof a.ref === "string" && a.ref && !a.direction) {
          await p.point(a.ref, true);
          return;
        }
        const v = await p.viewport();
        const at = typeof a.ref === "string" && a.ref ? await p.point(a.ref, true) : { x: v.width / 2, y: v.height / 2 };
        const dy = (a.direction === "up" ? -1 : 1) * v.height * 0.85 * (Number(a.screens) || 1);
        await p.mouse("mouseWheel", at, { deltaX: 0, deltaY: dy });
        await sleep(250);
        const after = await p.viewport();
        return `Scrolled to ${Math.round(after.y)} of ${Math.max(0, Math.round(after.contentHeight - after.height))}px.`;
      }),
  },
  {
    name: "browser_wait_for",
    description: "Wait until text appears or disappears on the page, or for a number of seconds (at most 30).",
    inputSchema: {
      type: "object",
      properties: {
        text: { type: "string" },
        gone: { type: "string", description: "Wait until this text is no longer on the page." },
        seconds: { type: "number" },
      },
    },
    annotations: { readOnlyHint: true },
    run: (tabs, a) =>
      act(tabs, async (p) => {
        const limit = Math.min(30, Number(a.seconds) || (a.text || a.gone ? 10 : 1)) * 1000;
        if (!a.text && !a.gone) {
          await sleep(limit);
          return;
        }
        const start = Date.now();
        const want = a.text ? String(a.text) : undefined;
        const gone = a.gone ? String(a.gone) : undefined;
        for (;;) {
          const body = (await p.evaluate<string>("document.body ? document.body.innerText : ''").catch(() => "")) ?? "";
          if ((!want || body.includes(want)) && (!gone || !body.includes(gone))) return `Waited ${((Date.now() - start) / 1000).toFixed(1)}s.`;
          if (Date.now() - start > limit) throw new ToolError(`Gave up after ${limit / 1000}s: ${want ? `"${want}" didn't appear` : `"${gone}" is still there`}.`);
          await sleep(250);
        }
      }),
  },
  {
    name: "browser_screenshot",
    description: "A JPEG of the visible page, an element (ref) or the whole page. For what things look like; read the page with browser_snapshot.",
    inputSchema: { type: "object", properties: { ref, full_page: { type: "boolean" } } },
    annotations: { readOnlyHint: true },
    run: async (tabs, a) => {
      const page = await ready(tabs);
      const v = await page.viewport();
      let clip: { x: number; y: number; width: number; height: number };
      if (typeof a.ref === "string" && a.ref) {
        const r = await page.call<{ x: number; y: number; width: number; height: number }>(a.ref, RECT_FN);
        if (!r || r.width === 0 || r.height === 0) throw new ToolError(`Element ${a.ref} isn't visible.`);
        const after = await page.viewport();
        clip = { x: r.x + after.x, y: r.y + after.y, width: r.width, height: r.height };
      } else if (a.full_page) {
        clip = { x: 0, y: 0, width: v.contentWidth, height: Math.min(v.contentHeight, 10_000) };
      } else {
        clip = { x: v.x, y: v.y, width: v.width, height: v.height };
      }
      // CSS pixels, at most 1280 wide: sharp enough to read, cheap in tokens.
      const scale = Math.min(1, 1280 / Math.max(1, clip.width)) / v.dpr;
      // Pages without a background of their own would come out black in a JPEG.
      const painted = await page.evaluate<boolean>(WHITE_BACKGROUND).catch(() => false);
      let shot: { data: string };
      try {
        shot = await page.send<{ data: string }>(
          "Page.captureScreenshot",
          { format: "jpeg", quality: 75, clip: { ...clip, scale }, captureBeyondViewport: !!a.full_page, fromSurface: true },
          20_000,
        );
      } finally {
        if (painted) await page.evaluate("document.documentElement.style.removeProperty('background-color')").catch(() => {});
      }
      return {
        content: [
          { type: "image", data: shot.data, mimeType: "image/jpeg" },
          { type: "text", text: page.header() },
        ],
      };
    },
  },
  {
    name: "browser_evaluate",
    description: "Run a JavaScript function in the page and get its JSON result, e.g. \"() => document.title\". With ref, the function gets the element: \"(el) => el.value\".",
    inputSchema: {
      type: "object",
      properties: { function: { type: "string" }, ref },
      required: ["function"],
    },
    run: async (tabs, a) => {
      const page = await ready(tabs);
      const fn = String(a.function ?? "").trim();
      if (!fn) throw new ToolError("Pass the function to run.");
      const value =
        typeof a.ref === "string" && a.ref
          ? await page.call(a.ref, `function () { return (${fn})(this); }`)
          : await page.evaluate(`(${fn})()`);
      let out = value === undefined ? "undefined" : JSON.stringify(value, null, 1);
      if (out.length > 10_000) out = out.slice(0, 10_000) + `… (${out.length} characters in all)`;
      const notes = page.notes.splice(0);
      return text(notes.length > 0 ? `${out}\n\n${notes.join("\n")}` : out);
    },
  },
  {
    name: "browser_console",
    description: "The page's console messages and errors since you last asked (all: true for everything kept).",
    inputSchema: { type: "object", properties: { all: { type: "boolean" }, errors_only: { type: "boolean" } } },
    annotations: { readOnlyHint: true },
    run: async (tabs, a) => {
      const page = await ready(tabs);
      let list = a.all ? page.console : page.console.slice(page.consoleRead);
      page.consoleRead = page.errorsReported = page.console.length;
      if (a.errors_only) list = list.filter((e) => e.level === "error");
      if (list.length === 0) return text("No console messages.");
      const shown = list.slice(-100).map((e) => `[${e.level}] ${e.text}`);
      return text((list.length > 100 ? `… ${list.length - 100} earlier\n` : "") + shown.join("\n"));
    },
  },
  {
    name: "browser_network",
    description: "Requests the current page made: documents, fetch/XHR and failures (all: true adds scripts, styles, images and fonts).",
    inputSchema: { type: "object", properties: { all: { type: "boolean" } } },
    annotations: { readOnlyHint: true },
    run: async (tabs, a) => {
      const page = await ready(tabs);
      const list = page.requests.filter((r) => a.all || r.failed || ["Document", "XHR", "Fetch", "EventSource", "WebSocket"].includes(r.type));
      if (list.length === 0) return text("No requests.");
      const shown = list.slice(-80).map((r) => `${r.method} ${r.failed ? `FAILED (${r.failed})` : (r.status ?? "…")} ${r.url.length > 200 ? r.url.slice(0, 199) + "…" : r.url} [${r.type.toLowerCase()}]`);
      return text((list.length > 80 ? `… ${list.length - 80} earlier\n` : "") + shown.join("\n"));
    },
  },
  {
    name: "browser_upload",
    description: "Choose files for a file input, or for the file picker that clicking ref opens. Paths are absolute.",
    inputSchema: {
      type: "object",
      properties: { ref, paths: { type: "array", items: { type: "string" } } },
      required: ["ref", "paths"],
    },
    run: (tabs, a) =>
      act(tabs, async (p) => {
        const files = (Array.isArray(a.paths) ? a.paths : [a.paths]).map(String);
        const isInput = await p.call<boolean>(String(a.ref), "function () { return this instanceof HTMLInputElement && this.type === 'file'; }");
        let backendNodeId = p.node(String(a.ref));
        if (!isInput) {
          // Catch the picker the click opens.
          await p.send("Page.setInterceptFileChooserDialog", { enabled: true });
          try {
            const opened = new Promise<number>((resolve, reject) => {
              const t = setTimeout(() => reject(new ToolError(`Clicking ${a.ref} didn't open a file picker.`)), 5000);
              p.chooser = (id) => {
                clearTimeout(t);
                resolve(id);
              };
            });
            await p.click(await p.point(String(a.ref)));
            backendNodeId = await opened;
          } finally {
            p.chooser = undefined;
            await p.send("Page.setInterceptFileChooserDialog", { enabled: false }).catch(() => {});
          }
        }
        await p.send("DOM.setFileInputFiles", { files, backendNodeId });
        return `Chose ${files.length} file${files.length === 1 ? "" : "s"}.`;
      }),
  },
  {
    name: "browser_dialog",
    description: "Answer the confirm or prompt dialog the page is showing.",
    inputSchema: {
      type: "object",
      properties: { accept: { type: "boolean" }, text: { type: "string", description: "A prompt's answer." } },
      required: ["accept"],
    },
    run: async (tabs, a) => {
      const page = await tabs.page();
      await page.attach();
      const d = page.dialog;
      if (!d) return text("No dialog is open.");
      await page.send("Page.handleJavaScriptDialog", { accept: !!a.accept, promptText: a.text ?? d.defaultPrompt });
      page.dialog = undefined;
      await page.settle();
      return text(`${a.accept ? "Accepted" : "Dismissed"}: ${dialogText(d)}\n\n${await page.report()}`);
    },
  },
  {
    name: "browser_tabs",
    description: "List, open, switch to or close browser tabs. The others act on the current tab.",
    inputSchema: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["list", "new", "select", "close"] },
        tab: { type: "string", description: "The tab's id, for select and close." },
        url: { type: "string", description: "For new." },
      },
      required: ["action"],
    },
    run: async (tabs, a) => {
      if (a.action === "new") {
        const page = await tabs.open(a.url ? checkUrl(String(a.url)) : "about:blank");
        await page.attach();
        await page.settle();
        return text(await page.snapshot({}, 12_000));
      }
      if (a.action === "select") {
        const page = tabs.select(String(a.tab ?? ""));
        await page.attach();
        return text(await page.snapshot({}, 12_000));
      }
      if (a.action === "close") tabs.close(String(a.tab ?? ""));
      const list = tabs.list();
      if (list.length === 0) return text("No browser tabs are open.");
      return text(list.map((t) => `${t.current ? "* " : "  "}${t.id}: ${t.title || "(no title)"} — ${t.url}`).join("\n"));
    },
  },
];

/**
 * Replaces a text field's text the way typing would: focuses it, selects what's there and
 * inserts the text as one edit (input events fire, so frameworks see it). Fields that won't
 * take an edit get the value set directly, with input and change events.
 */
const TYPE_FN = `function (text) {
  let el = this.nodeType === 1 ? this : this.parentElement;
  const editable = (e) => e instanceof HTMLInputElement || e instanceof HTMLTextAreaElement || e.isContentEditable;
  if (el && !editable(el)) el = el.querySelector("input, textarea, [contenteditable=''], [contenteditable=true]") || el;
  if (!el || !editable(el)) return "none";
  el.scrollIntoView({ block: "center", behavior: "instant" });
  el.focus();
  const field = el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement;
  if (field) {
    try { el.select(); } catch {}
  } else {
    const range = document.createRange();
    range.selectNodeContents(el);
    const sel = getSelection();
    sel.removeAllRanges();
    sel.addRange(range);
  }
  const ok = text ? document.execCommand("insertText", false, text) : document.execCommand("delete");
  const now = field ? el.value : el.textContent;
  if (ok && now === text) return "typed";
  if (field) {
    const proto = el instanceof HTMLInputElement ? HTMLInputElement.prototype : HTMLTextAreaElement.prototype;
    Object.getOwnPropertyDescriptor(proto, "value").set.call(el, text);
  } else {
    el.textContent = text;
  }
  el.dispatchEvent(new InputEvent("input", { bubbles: true, inputType: "insertText", data: text }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
  return "set";
}`;

/** Gives a page with no background of its own a white one (true if it did). */
const WHITE_BACKGROUND = `(() => {
  const clear = (el) => !el || getComputedStyle(el).backgroundColor === "rgba(0, 0, 0, 0)";
  const html = document.documentElement;
  if (!html || !clear(html) || !clear(document.body) || html.style.backgroundColor) return false;
  html.style.setProperty("background-color", "#fff");
  return true;
})()`;

const SELECT_FN = `function (values) {
  const el = this;
  if (!(el instanceof HTMLSelectElement)) return { error: "That element isn't a <select>. Click it to open its options instead." };
  const opts = [...el.options];
  const chosen = [];
  for (const o of opts) o.selected = false;
  for (const v of values) {
    const o = opts.find((o) => o.value === v) || opts.find((o) => o.label === v) || opts.find((o) => o.label.trim().toLowerCase() === v.trim().toLowerCase());
    if (!o) return { error: 'No option "' + v + '". Options: ' + opts.map((o) => o.label).slice(0, 30).join(", ") };
    o.selected = true;
    chosen.push(o.label);
    if (!el.multiple) break;
  }
  el.dispatchEvent(new Event("input", { bubbles: true }));
  el.dispatchEvent(new Event("change", { bubbles: true }));
  return { chosen };
}`;

const RECT_FN = `function () {
  const el = this.nodeType === 1 ? this : this.parentElement;
  el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
  const r = el.getBoundingClientRect();
  return { x: r.left, y: r.top, width: r.width, height: r.height };
}`;

/** Runs a tool, turning mistakes into results the agent reads. */
export async function runTool(tabs: Tabs, name: string, args: unknown): Promise<ToolResult> {
  const tool = TOOLS.find((t) => t.name === name);
  if (!tool) return { content: [{ type: "text", text: `Unknown tool ${name}.` }], isError: true };
  try {
    return await tool.run(tabs, args ?? {});
  } catch (err) {
    const msg = err instanceof ToolError ? err.message : `Failed: ${err instanceof Error ? err.message : String(err)}`;
    return { content: [{ type: "text", text: msg }], isError: true };
  }
}
