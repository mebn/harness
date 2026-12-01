import fs from "node:fs";
import fsp from "node:fs/promises";
import type { Cmd, Env } from "../platform/platform";
import { agentCommand } from "../platform/admin";
import { pathFor } from "../platform/platform";
import {
  EventContext,
  EventError,
  EventInputTaken,
  EventMode,
  EventPermission,
  EventPermissionCancel,
  EventText,
  EventThinking,
  EventToolEnd,
  EventToolStart,
  EventTurnEnd,
  ModeAsk,
  ModeEdits,
  ModeFull,
  ModePlan,
  setConfigDir,
  UnsupportedError,
  type Conn,
  type Event,
  type Input,
  type OpenRequest,
  type Permission,
  type Settings,
} from "./provider";
import { EventQueue, pending, startAgent, untilAborted, withTimeout, type AgentProcess, type Pending } from "./runner";
import { isObject, maxToolOutput, str, summarizeInput, truncate } from "./summarize";

/** RpcMessage is a JSON-RPC 2.0 message: a request, notification or response. */
export interface RpcMessage {
  jsonrpc?: string;
  /** The id as sent (a number or string); undefined for notifications. */
  id?: unknown;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: RpcError | null;
}

export interface RpcError {
  code: number;
  message: string;
}

/** rpcKey is an id as its JSON text. */
export function rpcKey(id: unknown): string {
  return JSON.stringify(id);
}

/**
 * RpcConn is an agent process speaking JSON-RPC 2.0 over stdio, the plumbing Codex's app
 * server and Copilot's ACP server share: requests we send wait for their responses, events go
 * out in order and end when the process does.
 */
export abstract class RpcConn {
  protected ctl = new AbortController();
  protected queue = new EventQueue<Event>();
  /** True once the process is gone. */
  protected done = false;
  /** Resolves once the process is gone. */
  protected gone: Promise<void>;
  private markGone!: () => void;
  private proc: AgentProcess | null = null;
  private nextId = 0;
  private calls = new Map<string, Pending>();
  protected closed = false;

  /**
   * @param tool names the CLI in errors.
   * @param omitNilParams leaves "params" out of requests and notifications without any
   * (Codex), instead of sending null (Copilot).
   */
  constructor(
    private tool: string,
    private omitNilParams: boolean,
    parent?: AbortSignal,
  ) {
    this.gone = new Promise((resolve) => (this.markGone = resolve));
    if (parent) {
      if (parent.aborted) this.ctl.abort();
      else parent.addEventListener("abort", () => this.ctl.abort(), { once: true });
    }
  }

  /** The conversation's context: aborted once it's closed or the process is gone. */
  get signal(): AbortSignal {
    return this.ctl.signal;
  }

  async start(cmd: Cmd): Promise<void> {
    this.proc = await startAgent(
      cmd,
      this.tool,
      this.ctl,
      (line) => {
        let m: unknown;
        try {
          m = JSON.parse(line);
        } catch {
          return;
        }
        if (isObject(m)) this.handle(m as RpcMessage);
      },
      (err) => {
        const closed = this.closed;
        this.closed = true;
        for (const [id, ch] of this.calls) {
          ch.reject(new Error(`${this.tool} exited`));
          this.calls.delete(id);
        }
        this.ctl.abort();
        if (err !== undefined && !closed) this.queue.push({ kind: EventError, text: err });
        this.done = true;
        this.markGone();
        this.queue.close();
      },
    );
  }

  /** handle processes one stdout message. */
  protected abstract handle(m: RpcMessage): void;

  events(): AsyncIterable<Event> {
    return this.queue;
  }

  /** emit sends an event; dropped once the process is gone. */
  emit(e: Event): void {
    if (!this.done) this.queue.push(e);
  }

  protected writeJSON(v: unknown): void {
    if (this.ctl.signal.aborted || !this.proc) throw new Error(`${this.tool} is not running`);
    this.proc.write(JSON.stringify(v) + "\n");
  }

  /** call sends a request and waits for its response (the result, parsed). */
  protected async call(method: string, params: unknown, signal?: AbortSignal): Promise<unknown> {
    if (this.closed) throw new Error(`${this.tool} is not running`);
    const id = ++this.nextId;
    const key = String(id);
    const { promise, reply } = pending();
    this.calls.set(key, reply);
    try {
      const msg: Record<string, unknown> = { jsonrpc: "2.0", id, method };
      if (params !== undefined || !this.omitNilParams) msg.params = params ?? null;
      this.writeJSON(msg);
      return await (signal ? untilAborted(promise, signal) : promise);
    } finally {
      this.calls.delete(key);
    }
  }

  protected notify(method: string, params: unknown): void {
    const msg: Record<string, unknown> = { jsonrpc: "2.0", method };
    if (params !== undefined || !this.omitNilParams) msg.params = params ?? null;
    this.writeJSON(msg);
  }

  /** reply answers a request; dropped once the process is gone. */
  protected reply(id: unknown, result: unknown): void {
    try {
      this.writeJSON({ jsonrpc: "2.0", id, result });
    } catch {
      // not running
    }
  }

  /** replyError refuses a request; dropped once the process is gone. */
  protected replyError(id: unknown, error: RpcError): void {
    try {
      this.writeJSON({ jsonrpc: "2.0", id, error });
    } catch {
      // not running
    }
  }

  /** resolveCall hands a response to the call waiting for it. */
  protected resolveCall(m: RpcMessage): void {
    const key = rpcKey(m.id);
    const ch = this.calls.get(key);
    this.calls.delete(key);
    if (!ch) return;
    if (m.error) ch.reject(new Error(str(m.error.message)));
    else ch.resolve(m.result);
  }

  async control(): Promise<unknown> {
    throw new UnsupportedError();
  }

  close(): void {
    this.closed = true;
    this.ctl.abort();
  }
}

/** errorText is an error's message (err.Error()). */
export function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

interface AcpOption {
  current: string;
  values: Set<string>;
}

interface AcpPermission {
  rawId: unknown;
  options: AcpPermissionOption[];
}

interface AcpPermissionOption {
  optionId: string;
  /** allow_once | allow_always | reject_once | reject_always */
  kind: string;
  name: string;
}

/** AcpToolCall is a tool call as the agent last described it (updates carry only changes). */
interface AcpToolCall {
  toolCallId: string;
  title?: string;
  kind?: string;
  status?: string;
  rawInput?: unknown;
  content?: AcpToolContent[] | null;
  rawOutput?: unknown;
  started?: boolean;
  ended?: boolean;
}

interface AcpToolContent {
  /** content | diff | terminal */
  type?: string;
  path?: string;
  oldText?: string;
  newText?: string;
  content?: { type?: string; text?: string } | null;
}

// Copilot's session modes, as config option values.
const acpModeAgent = "https://agentclientprotocol.com/protocol/session-modes#agent";
const acpModePlan = "https://agentclientprotocol.com/protocol/session-modes#plan";

/**
 * CopilotConn is one `copilot --acp` process holding a conversation. It speaks the Agent
 * Client Protocol (JSON-RPC 2.0 over stdio), which, unlike prompt mode, lets Copilot ask
 * before using tools.
 */
export class CopilotConn extends RpcConn implements Conn {
  private env: Env;
  /** Resolves once the session is open (readyErr says whether that failed). */
  private ready: Promise<void> = Promise.resolve();
  private isReady = false;
  private readyErr: Error | null = null;

  /** Copilot's id for the conversation. */
  private sessionId = "";
  /** True while session/load replays the history (not shown again). */
  private loading = false;
  private settings: Settings;
  /** Each config option's current value and the values it takes. */
  private options = new Map<string, AcpOption>();
  /** A prompt is in flight. */
  private running = false;
  /** Counts settings being applied: mode updates then are our own doing. */
  private applying = 0;
  private perms = new Map<string, AcpPermission>();
  private tools = new Map<string, AcpToolCall>();

  constructor(
    req: OpenRequest,
    private ids: CopilotSessions,
    parent?: AbortSignal,
  ) {
    super("copilot", false, parent);
    this.env = req.env;
    this.settings = { model: req.model, effort: req.effort, mode: req.mode, fast: req.fast };
  }

  /** beginHandshake opens the session in the background; turns wait for it. */
  beginHandshake(req: OpenRequest): void {
    this.ready = this.handshake(req).then(
      () => {
        this.isReady = true;
      },
      (err: unknown) => {
        this.readyErr = err instanceof Error ? err : new Error(String(err));
        this.isReady = true;
      },
    );
  }

  /** handshake initializes the agent and opens (or resumes) the session with our settings. */
  private async handshake(req: OpenRequest): Promise<void> {
    const signal = withTimeout(this.ctl.signal, 2 * 60_000);
    let init: unknown;
    try {
      init = await this.call(
        "initialize",
        {
          protocolVersion: 1,
          clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
        },
        signal,
      );
    } catch (err) {
      throw new Error(`start copilot: ${errorText(err)}`);
    }
    const cwd = pathFor(req.env, req.dir);
    // Harness's MCP servers, when Copilot takes servers over HTTP.
    const caps = isObject(init) && isObject(init.agentCapabilities) ? init.agentCapabilities : undefined;
    const http = !!caps && isObject(caps.mcpCapabilities) && caps.mcpCapabilities.http === true;
    const mcpServers = http ? (req.mcpServers ?? []).map((s) => ({ type: "http", name: s.name, url: s.url, headers: [] })) : [];
    let raw: unknown;
    if (req.resume) {
      // Sessions from before ACP were created with our id; newer ones have Copilot's own.
      const id = this.ids.get(req.sessionId) || req.sessionId;
      this.sessionId = id;
      this.loading = true;
      try {
        raw = await this.call("session/load", { sessionId: id, cwd, mcpServers }, signal);
      } catch (err) {
        throw new Error(`resume the Copilot conversation: ${errorText(err)}`);
      } finally {
        this.loading = false;
        this.tools = new Map();
      }
    } else {
      try {
        raw = await this.call("session/new", { cwd, mcpServers }, signal);
      } catch (err) {
        throw new Error(`start a Copilot conversation: ${errorText(err)}`);
      }
      const sid = isObject(raw) ? str(raw.sessionId) : "";
      if (sid === "") throw new Error("copilot didn't return a session id");
      this.sessionId = sid;
      this.ids.set(req.sessionId, sid);
    }
    this.recordOptions(raw);
    await this.applySettings(signal, this.settings);
  }

  /** recordOptions keeps the config options a response or update reports. */
  private recordOptions(raw: unknown): void {
    if (!isObject(raw) || !Array.isArray(raw.configOptions)) return;
    for (const o of raw.configOptions) {
      if (!isObject(o)) continue;
      const opt: AcpOption = { current: str(o.currentValue), values: new Set() };
      for (const v of Array.isArray(o.options) ? o.options : []) {
        if (isObject(v)) opt.values.add(str(v.value));
      }
      this.options.set(str(o.id), opt);
    }
  }

  /** applySettings sets the config options the settings map to, where they differ. */
  private async applySettings(signal: AbortSignal, s: Settings): Promise<void> {
    const model = copilotModelIds[s.model] ?? s.model;
    let mode = acpModeAgent;
    let allowAll = "off";
    switch (s.mode) {
      case ModePlan:
        mode = acpModePlan;
        break;
      case ModeFull:
        allowAll = "on";
        break;
    }
    const want: [string, string][] = [["model", model]];
    // "auto" picks the model per request and has no effort setting.
    if (s.effort !== "" && model !== "auto") want.push(["reasoning_effort", s.effort]);
    want.push(["mode", mode], ["allow_all", allowAll]);

    this.applying++;
    const errs: string[] = [];
    try {
      for (const [id, value] of want) {
        const opt = this.options.get(id);
        const skip = value === "" || !opt || opt.current === value;
        const known = !!opt && opt.values.has(value);
        if (skip) continue;
        if (!known) {
          errs.push(`copilot doesn't offer ${id.replaceAll("_", " ")} ${JSON.stringify(value)}`);
          continue;
        }
        try {
          const raw = await this.call(
            "session/set_config_option",
            { sessionId: this.sessionId, configId: id, value },
            signal,
          );
          this.recordOptions(raw);
        } catch (err) {
          errs.push(`set copilot ${id}: ${errorText(err)}`);
        }
      }
    } finally {
      this.applying--;
    }
    if (errs.length > 0) throw new Error(errs.join("\n"));
  }

  protected handle(m: RpcMessage): void {
    const hasId = m.id !== undefined;
    if (m.method && hasId) this.handleRequest(m);
    else if (m.method === "session/update") this.handleUpdate(m.params);
    else if (!m.method && hasId) this.resolveCall(m);
  }

  /**
   * handleRequest answers requests the agent sends us. Permission prompts go to the user; we
   * declared no file system or terminal access, so anything else is refused.
   */
  private handleRequest(m: RpcMessage): void {
    if (m.method !== "session/request_permission") {
      this.replyError(m.id, { code: -32601, message: "method not supported: " + m.method });
      return;
    }
    const p = m.params;
    if (!isObject(p) || (p.options !== undefined && p.options !== null && !Array.isArray(p.options))) {
      this.reply(m.id, { outcome: { outcome: "cancelled" } });
      return;
    }
    const call = decodeToolCall(isObject(p.toolCall) ? p.toolCall : {});
    const perm: AcpPermission = {
      rawId: m.id,
      options: (Array.isArray(p.options) ? p.options : []).filter(isObject).map((o) => ({
        optionId: str(o.optionId),
        kind: str(o.kind),
        name: str(o.name),
      })),
    };
    const tool = this.mergeTool(call);
    const editsOK = this.settings.mode === ModeEdits && tool.kind === "edit";
    if (editsOK) {
      const opt = pick(perm, "allow_once", "allow_always");
      if (opt !== "") {
        this.reply(m.id, selected(opt));
        return;
      }
    }
    const key = "acp-" + rpcKey(m.id);
    this.perms.set(key, perm);
    const [name, args] = toolView(tool);
    const ev: Permission = {
      requestId: key,
      toolName: name,
      toolId: tool.toolCallId,
      input: JSON.stringify(args),
      title: "",
      description: call.title || tool.title || "",
      reason: "",
      blockedPath: "",
      canAlways: false,
      alwaysLabel: "",
      agentId: "",
      feedback: false,
    };
    if (pick(perm, "allow_always") !== "") {
      // respond sees these in updatedPermissions when the user picks "always".
      ev.canAlways = true;
      ev.suggestions = [{ type: "acp", kind: "allow_always" }];
    }
    this.emit({ kind: EventPermission, permission: ev });
  }

  /** mergeTool folds a tool call (or an update to one) into what we know. */
  private mergeTool(u: AcpToolCall): AcpToolCall {
    let t = this.tools.get(u.toolCallId);
    if (!t) {
      t = { toolCallId: u.toolCallId };
      this.tools.set(u.toolCallId, t);
    }
    if (u.title) t.title = u.title;
    if (u.kind) t.kind = u.kind;
    if (u.status) t.status = u.status;
    if (u.rawInput !== undefined && t.rawInput === undefined) t.rawInput = u.rawInput;
    if (u.content && u.content.length > 0) t.content = u.content;
    if (u.rawOutput !== undefined) t.rawOutput = u.rawOutput;
    return t;
  }

  private handleUpdate(raw: unknown): void {
    if (!isObject(raw) || !isObject(raw.update)) return;
    const u = raw.update;
    // content is a text chunk for messages but a list for tool calls: decode it per kind.
    const kind = str(u.sessionUpdate);
    switch (kind) {
      case "config_option_update":
        this.recordOptions(u);
        this.modeFromOptions();
        return;
      case "usage_update":
        this.emit({
          kind: EventContext,
          contextTokens: typeof u.used === "number" ? u.used : 0,
          contextWindow: typeof u.size === "number" ? u.size : 0,
        });
        return;
    }
    if (this.loading) return; // history being replayed
    switch (kind) {
      case "agent_message_chunk":
      case "agent_thought_chunk": {
        const chunk = u.content;
        if (!isObject(chunk) || chunk.type !== "text") return;
        this.emit({ kind: kind === "agent_thought_chunk" ? EventThinking : EventText, text: str(chunk.text) });
        break;
      }
      case "tool_call":
      case "tool_call_update": {
        if (u.content !== undefined && u.content !== null && !Array.isArray(u.content)) return;
        const tc = decodeToolCall(u);
        if (tc.toolCallId === "") return;
        const t = this.mergeTool(tc);
        const start = !t.started;
        const end = !t.ended && (t.status === "completed" || t.status === "failed");
        t.started = true;
        t.ended = t.ended || end;
        const snapshot = { ...t };
        if (start) {
          const [name, args] = toolView(snapshot);
          this.emit({
            kind: EventToolStart,
            toolId: snapshot.toolCallId,
            toolName: name,
            toolInput: snapshot.title || summarizeInput(args),
            toolArgs: JSON.stringify(args),
          });
        }
        if (end) {
          this.emit({
            kind: EventToolEnd,
            toolId: snapshot.toolCallId,
            toolOutput: toolOutput(snapshot),
            isError: snapshot.status === "failed",
          });
        }
        break;
      }
    }
  }

  /** modeFromOptions reports a mode the agent switched to itself (e.g. leaving plan mode). */
  private modeFromOptions(): void {
    if (this.applying > 0 || this.loading) return;
    const mode = this.options.get("mode")?.current ?? "";
    const all = this.options.get("allow_all")?.current ?? "";
    const cur = this.settings.mode;
    let next = cur;
    if (mode === "") {
      // nothing reported
    } else if (mode === acpModePlan) {
      next = ModePlan;
    } else if (all === "on" || mode !== acpModeAgent) {
      // autopilot runs with everything allowed
      next = ModeFull;
    } else if (cur === ModePlan || cur === ModeFull) {
      next = ModeAsk;
    }
    const changed = next !== cur;
    this.settings.mode = next;
    if (changed) this.emit({ kind: EventMode, mode: next });
  }

  async send(input: Input): Promise<void> {
    if (this.closed) throw new Error("conversation closed");
    if (this.running) throw new Error("a turn is already running");
    this.running = true;
    void (async () => {
      try {
        this.emit({ kind: EventInputTaken, inputId: input.id });
        if (!(await this.waitReady())) return;
        if (this.readyErr) {
          this.emit({ kind: EventError, text: this.readyErr.message });
          return;
        }
        let blocks: unknown[];
        try {
          blocks = await this.promptBlocks(input);
        } catch (err) {
          this.emit({ kind: EventError, text: errorText(err) });
          return;
        }
        let raw: unknown;
        try {
          raw = await this.call("session/prompt", { sessionId: this.sessionId, prompt: blocks }, this.ctl.signal);
        } catch (err) {
          if (!this.ctl.signal.aborted) this.emit({ kind: EventError, text: errorText(err) });
          return;
        }
        switch (isObject(raw) ? raw.stopReason : undefined) {
          case "refusal":
            this.emit({ kind: EventError, text: "Copilot refused to continue." });
            break;
          case "max_tokens":
            this.emit({ kind: EventError, text: "Copilot hit its output limit." });
            break;
          case "max_turn_requests":
            this.emit({ kind: EventError, text: "Copilot hit its limit of requests for one turn." });
            break;
        }
      } finally {
        this.cancelPermissions();
        this.running = false;
        this.emit({ kind: EventTurnEnd });
      }
    })();
  }

  /** waitReady waits for the handshake; false when the conversation ended first. */
  private waitReady(): Promise<boolean> {
    return untilAborted(this.ready, this.ctl.signal).then(
      () => true,
      () => false,
    );
  }

  /** promptBlocks is a message as ACP content: the text, images inline, other files as links. */
  private async promptBlocks(input: Input): Promise<unknown[]> {
    const blocks: unknown[] = [{ type: "text", text: input.prompt }];
    for (const a of input.attachments ?? []) {
      if (a.isImage) {
        let data: Buffer;
        try {
          data = await fsp.readFile(a.path);
        } catch (err) {
          throw new Error(`read attachment ${a.name}: ${errorText(err)}`);
        }
        blocks.push({ type: "image", mimeType: a.mimeType, data: data.toString("base64") });
        continue;
      }
      let p = pathFor(this.env, a.path).replaceAll("\\", "/");
      if (!p.startsWith("/")) p = "/" + p;
      const u = new URL("file:///");
      u.pathname = p;
      const link: Record<string, unknown> = { type: "resource_link", uri: u.href, name: a.name };
      if (a.mimeType !== "") link.mimeType = a.mimeType;
      blocks.push(link);
    }
    return blocks;
  }

  async apply(s: Settings): Promise<void> {
    this.settings = { ...s };
    if (!this.isReady) return; // the handshake applies the latest settings
    if (this.readyErr) return;
    await this.applySettings(withTimeout(this.ctl.signal, 30_000), s);
  }

  async interrupt(): Promise<void> {
    const sid = this.sessionId;
    const running = this.running;
    this.cancelPermissions();
    if (!running || sid === "") return;
    this.notify("session/cancel", { sessionId: sid });
  }

  /** cancelPermissions withdraws open permission requests (the turn is over or stopping). */
  private cancelPermissions(): void {
    const perms = this.perms;
    this.perms = new Map();
    for (const [key, p] of perms) {
      this.reply(p.rawId, { outcome: { outcome: "cancelled" } });
      this.emit({ kind: EventPermissionCancel, requestId: key });
    }
  }

  /**
   * respond answers a permission request. result is shaped like Claude Code's answer:
   * {behavior: "allow"|"deny", updatedPermissions (when "always"), interrupt}.
   */
  async respond(requestId: string, result: Record<string, unknown>): Promise<void> {
    const p = this.perms.get(requestId);
    this.perms.delete(requestId);
    if (!p) throw new Error("this request is no longer open");
    let opt: string;
    if (result.behavior === "allow") {
      opt =
        "updatedPermissions" in result ? pick(p, "allow_always", "allow_once") : pick(p, "allow_once", "allow_always");
    } else {
      opt = pick(p, "reject_once", "reject_always");
    }
    if (opt === "") this.reply(p.rawId, { outcome: { outcome: "cancelled" } });
    else this.reply(p.rawId, selected(opt));
    if (result.interrupt === true) await this.interrupt();
  }
}

/** decodeToolCall reads a tool call (or an update to one) from its JSON. */
function decodeToolCall(v: Record<string, unknown>): AcpToolCall {
  return {
    toolCallId: str(v.toolCallId),
    title: str(v.title),
    kind: str(v.kind),
    status: str(v.status),
    rawInput: v.rawInput,
    content: Array.isArray(v.content) ? (v.content.filter(isObject) as AcpToolContent[]) : undefined,
    rawOutput: v.rawOutput,
  };
}

/** pick returns the id of the first option of one of these kinds. */
function pick(p: AcpPermission, ...kinds: string[]): string {
  for (const k of kinds) {
    for (const o of p.options) {
      if (o.kind === k) return o.optionId;
    }
  }
  return "";
}

function selected(optionId: string): Record<string, unknown> {
  return { outcome: { outcome: "selected", optionId } };
}

/** copilotModelIds maps model ids Harness used to list for Copilot to Copilot's own. */
const copilotModelIds: Record<string, string> = {
  "claude-opus-5-5": "claude-opus-5.5",
  "claude-sonnet-5-5": "claude-sonnet-5.5",
};

/**
 * toolView names a tool call and shapes its input the way the transcript shows Claude's
 * tools: shell commands as commands, edits as diffs.
 */
function toolView(t: AcpToolCall): [string, Record<string, unknown>] {
  const args: Record<string, unknown> = isObject(t.rawInput) ? { ...t.rawInput } : {};
  switch (t.kind) {
    case "execute":
      return ["Shell", args];
    case "edit":
    case "delete":
    case "move":
      for (const ct of t.content ?? []) {
        if (ct.type !== "diff") continue;
        if (!ct.oldText) return ["Write", { file_path: ct.path ?? "", content: ct.newText ?? "" }];
        return ["Edit", { file_path: ct.path ?? "", old_string: ct.oldText, new_string: ct.newText ?? "" }];
      }
      return ["Edit", args];
    case "read":
      return ["Read", args];
    case "search":
      return ["Search", args];
    case "fetch":
      return ["WebFetch", args];
    case "think":
      return ["Think", args];
  }
  if (t.title) return [t.title, args];
  return ["Tool", args];
}

/** toolOutput is a finished tool call's result as text. */
function toolOutput(t: AcpToolCall): string {
  if (isObject(t.rawOutput) && typeof t.rawOutput.content === "string" && t.rawOutput.content !== "") {
    return truncate(t.rawOutput.content, maxToolOutput);
  }
  let sb = "";
  for (const ct of t.content ?? []) {
    if (ct.type === "content" && ct.content && ct.content.type === "text") sb += ct.content.text ?? "";
  }
  return truncate(sb, maxToolOutput);
}

/**
 * CopilotSessions maps Harness's provider session ids to Copilot's (or Codex's): ACP picks
 * the id of a new session itself. It's kept in a JSON file so conversations resume after a
 * restart.
 */
export class CopilotSessions {
  private m: Record<string, string> = {};

  /** @param path is the JSON file; "" keeps the map in memory only. */
  constructor(private path: string) {
    if (path !== "") {
      try {
        const v: unknown = JSON.parse(fs.readFileSync(path, "utf8"));
        if (isObject(v)) {
          for (const [k, x] of Object.entries(v)) if (typeof x === "string") this.m[k] = x;
        }
      } catch {
        // no map yet
      }
    }
  }

  get(id: string): string {
    return Object.hasOwn(this.m, id) ? this.m[id] : "";
  }

  set(id: string, copilotId: string): void {
    this.m[id] = copilotId;
    if (this.path === "") return;
    const b = JSON.stringify(this.m, null, 2);
    const tmp = this.path + ".tmp";
    try {
      fs.writeFileSync(tmp, b, { mode: 0o600 });
      fs.renameSync(tmp, this.path);
    } catch {
      // kept in memory
    }
  }
}

/** openCopilotConn starts `copilot --acp` for req and begins opening the session. */
export async function openCopilotConn(req: OpenRequest, ids: CopilotSessions, signal?: AbortSignal): Promise<CopilotConn> {
  const c = new CopilotConn(req, ids, signal);
  try {
    const cmd = agentCommand(c.signal, req.env, req.dir, !!req.admin, "copilot", "--acp");
    setConfigDir(cmd, req, "copilot");
    await c.start(cmd);
  } catch (err) {
    c.close();
    throw err;
  }
  // Opening the session takes a few seconds; turns wait for it.
  c.beginHandshake(req);
  return c;
}
