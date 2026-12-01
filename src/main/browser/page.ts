// One browser tab of the panel as the agent drives it: a <webview>'s web contents, controlled
// over the Chrome DevTools Protocol through Electron's webContents.debugger (no debugging
// port, so nothing but this tab is reachable).
import type { WebContents } from "electron";
import { diffLines, joinLines, Refs, snapshotLines, type AXNode, type SnapshotOptions } from "./snapshot";

/** How long one protocol command may take. */
const COMMAND_TIMEOUT = 15_000;
/** The most of the outline an action's result shows. */
const ACTION_SNAPSHOT_CHARS = 12_000;

export interface ConsoleEntry {
  level: string;
  text: string;
}

export interface Request {
  id: string;
  method: string;
  url: string;
  type: string;
  status?: number;
  failed?: string;
}

export interface Dialog {
  type: string;
  message: string;
  defaultPrompt: string;
}

export interface Point {
  x: number;
  y: number;
}

/** Thrown for mistakes the agent can fix; the message says how. */
export class ToolError extends Error {}

export class Page {
  readonly refs = new Refs();
  console: ConsoleEntry[] = [];
  /** How many console entries the agent has seen. */
  consoleRead = 0;
  /** Console errors already reported in an action's result. */
  errorsReported = 0;
  requests: Request[] = [];
  /** A confirm or prompt waiting for browser_dialog; the page is blocked meanwhile. */
  dialog?: Dialog;
  /** Things that happened on their own (an alert accepted), told with the next result. */
  notes: string[] = [];
  /** A file chooser the page opened, waiting for browser_upload. */
  chooser?: (backendNodeId: number) => void;
  /** The outline the agent saw last, to report only what changed. */
  private seen?: { url: string; lines: string[] };
  private attached = false;

  constructor(readonly wc: WebContents) {
    wc.on("did-navigate", () => {
      // A new document: its elements are new.
      this.refs.reset();
      this.seen = undefined;
      this.requests = [];
    });
  }

  get alive(): boolean {
    return !this.wc.isDestroyed();
  }

  async attach(): Promise<void> {
    if (this.attached && this.wc.debugger.isAttached()) return;
    const dbg = this.wc.debugger;
    if (!dbg.isAttached()) dbg.attach("1.3");
    if (!this.attached) {
      dbg.on("message", (_e, method, params) => this.onEvent(method, params));
      dbg.on("detach", () => {
        this.attached = false;
      });
    }
    this.attached = true;
    await Promise.all([
      this.send("Page.enable"),
      this.send("Runtime.enable"),
      this.send("Network.enable", { maxPostDataSize: 0 }),
      this.send("DOM.enable"),
      this.send("Accessibility.enable"),
      // The page acts focused while the user types elsewhere (text input needs focus).
      this.send("Emulation.setFocusEmulationEnabled", { enabled: true }),
    ]);
  }

  /** Sends a protocol command. */
  async send<T = any>(method: string, params?: Record<string, unknown>, timeout = COMMAND_TIMEOUT): Promise<T> {
    if (!this.alive) throw new ToolError("The browser tab was closed.");
    let timer: NodeJS.Timeout | undefined;
    let onDialog: (() => void) | undefined;
    try {
      return (await Promise.race([
        this.wc.debugger.sendCommand(method, params),
        new Promise((_, reject) => {
          timer = setTimeout(() => reject(new ToolError(`The page didn't answer (${method}). It may be busy or hidden.`)), timeout);
        }),
        // A dialog the command opened (a click on "Delete") blocks it until answered: the
        // command counts as done, and the result tells about the dialog.
        new Promise<undefined>((resolve) => {
          if (method.startsWith("Page.handleJavaScriptDialog")) return;
          onDialog = () => resolve(undefined);
          this.dialogWaiters.add(onDialog);
        }),
      ])) as T;
    } finally {
      clearTimeout(timer);
      if (onDialog) this.dialogWaiters.delete(onDialog);
    }
  }

  private dialogWaiters = new Set<() => void>();

  private onEvent(method: string, p: any) {
    switch (method) {
      case "Runtime.consoleAPICalled": {
        const text = (p.args ?? []).map(remoteText).join(" ");
        const at = p.stackTrace?.callFrames?.[0];
        this.log(p.type === "warning" ? "warn" : p.type, text + (at?.url ? ` (${shortSource(at.url)}:${at.lineNumber + 1})` : ""));
        break;
      }
      case "Runtime.exceptionThrown": {
        const d = p.exceptionDetails ?? {};
        this.log("error", d.exception?.description?.split("\n")[0] || d.text || "Uncaught exception");
        break;
      }
      case "Network.requestWillBeSent": {
        if (p.type === "Document" && p.frameId === p.loaderId) this.requests = [];
        this.requests.push({ id: p.requestId, method: p.request?.method ?? "GET", url: p.request?.url ?? "", type: p.type ?? "Other" });
        if (this.requests.length > 400) this.requests.splice(0, this.requests.length - 400);
        break;
      }
      case "Network.responseReceived": {
        const r = this.findRequest(p.requestId);
        if (r) r.status = p.response?.status;
        break;
      }
      case "Network.loadingFailed": {
        const r = this.findRequest(p.requestId);
        if (r && !p.canceled) {
          r.failed = p.errorText || "failed";
          this.log("error", `Failed to load ${shortSource(r.url)}: ${r.failed}`);
        }
        break;
      }
      case "Page.javascriptDialogOpening": {
        const d: Dialog = { type: p.type, message: p.message ?? "", defaultPrompt: p.defaultPrompt ?? "" };
        if (d.type === "alert" || d.type === "beforeunload") {
          // Nothing to decide: accept and say so.
          this.notes.push(`The page showed ${d.type === "alert" ? `an alert: "${d.message}"` : "a leave-page warning"} (accepted).`);
          void this.send("Page.handleJavaScriptDialog", { accept: true }).catch(() => {});
        } else {
          this.dialog = d;
          for (const w of this.dialogWaiters) w();
        }
        break;
      }
      case "Page.javascriptDialogClosed":
        this.dialog = undefined;
        break;
      case "Page.fileChooserOpened":
        if (this.chooser && typeof p.backendNodeId === "number") this.chooser(p.backendNodeId);
        break;
    }
  }

  private findRequest(id: string): Request | undefined {
    for (let i = this.requests.length - 1; i >= 0; i--) if (this.requests[i].id === id) return this.requests[i];
    return undefined;
  }

  private log(level: string, text: string) {
    this.console.push({ level, text: text.length > 400 ? text.slice(0, 399) + "…" : text });
    if (this.console.length > 300) {
      const drop = this.console.length - 300;
      this.console.splice(0, drop);
      this.consoleRead = Math.max(0, this.consoleRead - drop);
      this.errorsReported = Math.max(0, this.errorsReported - drop);
    }
  }

  /** Fails while a dialog blocks the page: nothing else can run until it's answered. */
  ensureNoDialog() {
    if (this.dialog) throw new ToolError(`${dialogText(this.dialog)} Answer it with browser_dialog first.`);
  }

  // ---- reading the page ----

  url(): string {
    return this.wc.getURL();
  }

  title(): string {
    return this.wc.getTitle();
  }

  async lines(opts: Omit<SnapshotOptions, "url"> = {}): Promise<string[]> {
    const { nodes } = await this.send<{ nodes: AXNode[] }>("Accessibility.getFullAXTree");
    return snapshotLines(nodes, this.refs, { ...opts, url: this.url() });
  }

  /** The page's outline, remembered as what the agent saw. */
  async snapshot(opts: Omit<SnapshotOptions, "url"> = {}, maxChars = 40_000): Promise<string> {
    const lines = await this.lines(opts);
    if (opts.root === undefined && !opts.interactive) this.seen = { url: this.url(), lines };
    return `${this.header()}\n${lines.length > 0 ? joinLines(lines, maxChars) : "(the page is empty)"}`;
  }

  header(): string {
    return `Page: ${this.title() || "(no title)"}\nURL: ${this.url()}`;
  }

  /**
   * What an action's result says about the page afterwards: what changed in the outline (or
   * all of it after a navigation), new console errors, and anything that happened on its own.
   */
  async report(): Promise<string> {
    const parts: string[] = [];
    if (this.notes.length > 0) parts.push(this.notes.splice(0).join("\n"));
    if (this.dialog) {
      parts.push(`${dialogText(this.dialog)} Answer it with browser_dialog.`);
      return parts.join("\n\n");
    }
    const lines = await this.lines();
    const seen = this.seen;
    this.seen = { url: this.url(), lines };
    const diff = seen && seen.url === this.url() ? diffLines(seen.lines, lines) : undefined;
    if (diff === "") parts.push(`${this.header()}\nThe page didn't change.`);
    else if (diff !== undefined) parts.push(`${this.header()}\nChanges:\n${diff}`);
    else parts.push(`${this.header()}\n${lines.length > 0 ? joinLines(lines, ACTION_SNAPSHOT_CHARS) : "(the page is empty)"}`);

    const errors = this.console.slice(this.errorsReported).filter((e) => e.level === "error");
    this.errorsReported = this.console.length;
    if (errors.length > 0) {
      const shown = errors.slice(-3).map((e) => `  ${e.text}`);
      parts.push(`New console errors (${errors.length}):\n${shown.join("\n")}${errors.length > 3 ? "\n  … (browser_console has them all)" : ""}`);
    }
    return parts.join("\n\n");
  }

  /** Waits for a navigation the last action may have started, and for the page to settle. */
  async settle(): Promise<void> {
    await sleep(150);
    const start = Date.now();
    while (this.alive && !this.dialog && this.wc.isLoading() && Date.now() - start < 10_000) await sleep(100);
    await sleep(50);
  }

  // ---- elements ----

  node(ref: string): number {
    const id = this.refs.node(ref);
    if (id === undefined) throw new ToolError(`There's no element ${ref} on this page. Take a new snapshot (browser_snapshot) for current refs.`);
    return id;
  }

  /** Runs fn in the page with the element as `this`; returns its JSON result. */
  async call<T = any>(ref: string, fn: string, args: unknown[] = []): Promise<T> {
    const backendNodeId = this.node(ref);
    let objectId: string;
    try {
      const r = await this.send<{ object: { objectId: string } }>("DOM.resolveNode", { backendNodeId, objectGroup: "harness" });
      objectId = r.object.objectId;
    } catch (err) {
      if (err instanceof ToolError) throw err;
      throw new ToolError(`Element ${ref} is no longer on the page. Take a new snapshot (browser_snapshot).`);
    }
    try {
      const r = await this.send<any>("Runtime.callFunctionOn", {
        objectId,
        functionDeclaration: fn,
        arguments: args.map((value) => ({ value })),
        returnByValue: true,
        awaitPromise: true,
      });
      if (r.exceptionDetails) throw new ToolError(exceptionText(r.exceptionDetails));
      return r.result?.value as T;
    } finally {
      void this.send("Runtime.releaseObjectGroup", { objectGroup: "harness" }).catch(() => {});
    }
  }

  /**
   * Scrolls the element into view and returns where to click it. Waits a little for it to be
   * visible and not covered (by an overlay, say); after that, says what's in the way.
   */
  async point(ref: string, force = false): Promise<Point> {
    const deadline = Date.now() + 3000;
    for (;;) {
      const r = await this.call<{ x: number; y: number; hidden?: boolean; cover?: string }>(ref, POINT_FN);
      if (!r.hidden && (!r.cover || force)) return { x: r.x, y: r.y };
      if (Date.now() > deadline) {
        if (r.hidden) throw new ToolError(`Element ${ref} isn't visible (it has no size or is hidden).`);
        throw new ToolError(`Element ${ref} is covered by ${r.cover}, which would get the click. Deal with that first (close it, scroll), or pass force: true.`);
      }
      await sleep(150);
    }
  }

  // ---- input ----

  async mouse(type: string, p: Point, extra: Record<string, unknown> = {}) {
    await this.send("Input.dispatchMouseEvent", { type, x: p.x, y: p.y, ...extra });
  }

  async click(p: Point, button = "left", clickCount = 1, modifiers = 0) {
    await this.mouse("mouseMoved", p, { modifiers });
    for (let i = 1; i <= clickCount; i++) {
      await this.mouse("mousePressed", p, { button, clickCount: i, modifiers });
      await this.mouse("mouseReleased", p, { button, clickCount: i, modifiers });
    }
  }

  /** The viewport's size in CSS pixels, and where the page is scrolled to. */
  async viewport(): Promise<{ width: number; height: number; x: number; y: number; contentWidth: number; contentHeight: number; dpr: number }> {
    const m = await this.send<any>("Page.getLayoutMetrics");
    const v = m.cssVisualViewport ?? m.visualViewport;
    const c = m.cssContentSize ?? m.contentSize;
    const dpr = await this.evaluate<number>("window.devicePixelRatio").catch(() => 1);
    return { width: v.clientWidth, height: v.clientHeight, x: v.pageX, y: v.pageY, contentWidth: c.width, contentHeight: c.height, dpr: dpr || 1 };
  }

  async evaluate<T = any>(expression: string): Promise<T> {
    const r = await this.send<any>("Runtime.evaluate", { expression, returnByValue: true, awaitPromise: true });
    if (r.exceptionDetails) throw new ToolError(exceptionText(r.exceptionDetails));
    return r.result?.value as T;
  }
}

/** Where to click an element (its center), whether it's visible, and what covers it. */
const POINT_FN = `function () {
  const el = this.nodeType === 1 ? this : this.parentElement;
  if (!el) return { x: 0, y: 0, hidden: true };
  el.scrollIntoView({ block: "center", inline: "center", behavior: "instant" });
  const r = el.getBoundingClientRect();
  if (r.width === 0 || r.height === 0) return { x: 0, y: 0, hidden: true };
  const x = r.left + r.width / 2, y = r.top + r.height / 2;
  let hit = document.elementFromPoint(x, y);
  while (hit && hit.shadowRoot) {
    const inner = hit.shadowRoot.elementFromPoint(x, y);
    if (!inner || inner === hit) break;
    hit = inner;
  }
  const within = (a, b) => { for (let n = b; n; n = n.parentNode || n.host) if (n === a) return true; return false; };
  if (!hit || within(el, hit) || within(hit, el)) return { x, y };
  const label = hit.closest("label");
  if (label && (label.control === el || label.contains(el))) return { x, y };
  const name = hit.tagName.toLowerCase() + (hit.id ? "#" + hit.id : "") + (typeof hit.className === "string" && hit.className ? "." + hit.className.trim().split(/\\s+/).slice(0, 2).join(".") : "");
  return { x, y, cover: "<" + name + ">" };
}`;

export function dialogText(d: Dialog): string {
  if (d.type === "prompt") return `The page asks (prompt): "${d.message}"${d.defaultPrompt ? ` [default: ${d.defaultPrompt}]` : ""}.`;
  return `The page asks (${d.type}): "${d.message}".`;
}

function exceptionText(d: any): string {
  return d.exception?.description?.split("\n")[0] || d.text || "The script threw an exception.";
}

function remoteText(a: any): string {
  if (a.type === "string") return a.value;
  if (a.value !== undefined) return JSON.stringify(a.value);
  if (a.unserializableValue) return a.unserializableValue;
  return a.description ?? a.type;
}

function shortSource(url: string): string {
  try {
    const u = new URL(url);
    return u.pathname.split("/").pop() || u.host;
  } catch {
    return url;
  }
}

export function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}
