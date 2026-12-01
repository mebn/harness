import type { Snapshot, Window } from "@shared/usage";
import { agentCommand } from "../platform/admin";
import { pathFor, type Env } from "../platform/platform";
import { CopilotSessions, errorText, RpcConn, rpcKey, type RpcMessage } from "./copilotacp";
import {
  EventCompact,
  EventContext,
  EventError,
  EventInputTaken,
  EventPermission,
  EventPermissionCancel,
  EventText,
  EventThinking,
  EventToolEnd,
  EventToolStart,
  EventTurnEnd,
  EventUsage,
  ModeAuto,
  ModeEdits,
  ModeFull,
  ModePlan,
  emptyPermission,
  setConfigDir,
  type Conn,
  type Elicitation,
  type Input,
  type OpenRequest,
  type Settings,
} from "./provider";
import { untilAborted, withTimeout } from "./runner";
import { isObject, maxToolOutput, str, summarizeInput, truncate } from "./summarize";

/** CodexRequest is a request from Codex waiting for the user's answer. */
interface CodexRequest {
  rawId: unknown;
  /** command | file | input | elicitation */
  kind: string;
  questions?: CodexQuestion[];
}

interface CodexQuestion {
  id: string;
  header: string;
  question: string;
  options: { label: string; description: string }[];
}

/** CodexItem is a thread item (ThreadItem in the protocol); fields by type. */
interface CodexItem {
  type?: string;
  id?: string;
  // agentMessage, plan
  text?: string;
  // reasoning
  summary?: string[] | null;
  // commandExecution
  command?: string;
  aggregatedOutput?: string;
  exitCode?: number | null;
  status?: string;
  // fileChange
  changes?: CodexChange[] | null;
  // mcpToolCall, dynamicToolCall
  server?: string;
  tool?: string;
  arguments?: unknown;
  result?: { content?: unknown[] | null } | null;
  error?: { message?: string } | null;
  contentItems?: unknown[] | null;
  success?: boolean | null;
  // webSearch
  query?: string;
  // imageView
  path?: string;

  started?: boolean;
}

interface CodexChange {
  path?: string;
  kind?: {
    /** add | delete | update */
    type?: string;
    move_path?: string;
  } | null;
  diff?: string;
}

interface CodexRateLimits {
  primary?: CodexRateWindow | null;
  secondary?: CodexRateWindow | null;
}

interface CodexRateWindow {
  usedPercent?: number;
  windowDurationMins?: number | null;
  /** Unix seconds. */
  resetsAt?: number | null;
}

/**
 * CodexConn is one `codex app-server` process holding a conversation (a Codex thread). It
 * speaks the app server's JSON-RPC protocol over stdio: turns start with turn/start, run as
 * item notifications, and end with turn/completed; Codex asks before running commands or
 * changing files through requests we answer.
 */
export class CodexConn extends RpcConn implements Conn {
  private env: Env;
  /** Resolves once the thread is open (readyErr says whether that failed). */
  private ready: Promise<void> = Promise.resolve();
  private readyErr: Error | null = null;

  private threadId = "";
  /** The thread's model, as Codex reported it. */
  private model = "";
  private settings: Settings;
  private running = false;
  /** The running turn, once Codex reported it. */
  private turnId = "";
  /** Resolves when the running turn completes. */
  private turnDone: (() => void) | null = null;
  /** The last turn ran in Codex's plan mode. */
  private planMode = false;
  private perms = new Map<string, CodexRequest>();
  /** Tool items started this turn. */
  private items = new Map<string, CodexItem>();
  /** Items whose text arrived as deltas. */
  private streamed = new Set<string>();
  /** The last thing shown was reply text. */
  private lastText = false;
  /** The next text starts a new message. */
  private sep = false;
  private plans = 0;

  constructor(
    req: OpenRequest,
    private ids: CopilotSessions,
    parent?: AbortSignal,
  ) {
    super("codex", true, parent);
    this.env = req.env;
    this.settings = { model: req.model, effort: req.effort, mode: req.mode, fast: req.fast };
  }

  /** beginHandshake opens the thread in the background; turns wait for it. */
  beginHandshake(req: OpenRequest): void {
    this.ready = this.handshake(req).catch((err: unknown) => {
      this.readyErr = err instanceof Error ? err : new Error(String(err));
    });
  }

  /** handshake initializes the app server and starts (or resumes) the thread. */
  private async handshake(req: OpenRequest): Promise<void> {
    const signal = withTimeout(this.ctl.signal, 2 * 60_000);
    // experimentalApi gives turn/start its collaborationMode (plan mode).
    try {
      await this.call(
        "initialize",
        {
          clientInfo: { name: "harness", title: "Harness", version: "1.0.0" },
          capabilities: { experimentalApi: true, requestAttestation: false },
        },
        signal,
      );
    } catch (err) {
      throw new Error(`start codex: ${errorText(err)}`);
    }
    this.notify("initialized", undefined);
    const s = this.settings;
    const params: Record<string, unknown> = {
      cwd: pathFor(req.env, req.dir),
      approvalPolicy: codexApproval(s.mode),
      sandbox: codexSandboxMode(s.mode),
      approvalsReviewer: codexReviewer(s.mode),
    };
    if (s.model !== "") params.model = s.model;
    let raw: unknown;
    const id = this.ids.get(req.sessionId);
    if (req.resume && id !== "") {
      params.threadId = id;
      params.excludeTurns = true;
      try {
        raw = await this.call("thread/resume", params, signal);
      } catch (err) {
        throw new Error(`resume the Codex conversation: ${errorText(err)}`);
      }
    } else {
      try {
        raw = await this.call("thread/start", params, signal);
      } catch (err) {
        throw new Error(`start a Codex conversation: ${errorText(err)}`);
      }
    }
    const threadId = isObject(raw) && isObject(raw.thread) ? str(raw.thread.id) : "";
    if (threadId === "") throw new Error("codex didn't return a thread id");
    this.threadId = threadId;
    this.model = isObject(raw) ? str(raw.model) : "";
    this.ids.set(req.sessionId, threadId);

    // Plan usage, for the usage indicator; Codex sends updates after each turn.
    try {
      const rl = await this.call("account/rateLimits/read", undefined, signal);
      if (isObject(rl)) this.emitUsage(isObject(rl.rateLimits) ? (rl.rateLimits as CodexRateLimits) : {});
    } catch {
      // no usage then
    }
  }

  protected handle(m: RpcMessage): void {
    const hasId = m.id !== undefined;
    if (m.method && hasId) this.handleRequest(m);
    else if (m.method) this.handleNotification(m.method, m.params);
    else if (hasId) this.resolveCall(m);
  }

  private handleNotification(method: string, raw: unknown): void {
    if (!isObject(raw)) return;
    const p = raw;
    const turn = isObject(p.turn) ? p.turn : {};
    const item = (isObject(p.item) ? p.item : {}) as CodexItem;
    switch (method) {
      case "turn/started":
        if (this.running && this.turnId === "") this.turnId = str(turn.id);
        break;
      case "turn/completed": {
        if (turn.status === "failed" && isObject(turn.error)) {
          let msg = str(turn.error.message);
          const d = str(turn.error.additionalDetails);
          if (d !== "") msg += "\n" + d;
          this.emit({ kind: EventError, text: msg });
        }
        if (this.turnDone && (this.turnId === "" || this.turnId === str(turn.id))) {
          this.turnDone();
          this.turnDone = null;
        }
        break;
      }
      case "item/started":
        this.itemStarted(item);
        break;
      case "item/completed":
        this.itemCompleted(item);
        break;
      case "item/agentMessage/delta":
      case "item/plan/delta":
        this.streamed.add(str(p.itemId));
        this.emitText(str(p.delta));
        break;
      case "item/reasoning/summaryTextDelta":
        this.streamed.add(str(p.itemId));
        this.emit({ kind: EventThinking, text: str(p.delta) });
        break;
      case "turn/plan/updated": {
        const todos: unknown[] = [];
        for (const s of Array.isArray(p.plan) ? p.plan : []) {
          if (!isObject(s)) continue;
          const st = str(s.status);
          const status = st === "inProgress" ? "in_progress" : st;
          todos.push({ content: str(s.step), activeForm: str(s.step), status });
        }
        const args = { todos };
        this.plans++;
        const id = `plan-${str(p.turnId)}-${this.plans}`;
        this.lastText = false;
        this.emit({
          kind: EventToolStart,
          toolId: id,
          toolName: "TodoWrite",
          toolInput: summarizeInput(args),
          toolArgs: JSON.stringify(args),
        });
        this.emit({ kind: EventToolEnd, toolId: id });
        break;
      }
      case "thread/tokenUsage/updated": {
        const u = isObject(p.tokenUsage) ? p.tokenUsage : {};
        const last = isObject(u.last) ? u.last : {};
        this.emit({
          kind: EventContext,
          contextTokens: typeof last.totalTokens === "number" ? last.totalTokens : 0,
          contextWindow: typeof u.modelContextWindow === "number" ? u.modelContextWindow : 0,
        });
        break;
      }
      case "account/rateLimits/updated":
        this.emitUsage(isObject(p.rateLimits) ? (p.rateLimits as CodexRateLimits) : {});
        break;
      case "serverRequest/resolved": {
        // Codex settled a request itself (e.g. the turn was interrupted).
        const key = "codex-" + rpcKey(p.requestId);
        const open = this.perms.has(key);
        this.perms.delete(key);
        if (open) this.emit({ kind: EventPermissionCancel, requestId: key });
        break;
      }
    }
  }

  /** emitText shows reply text, starting a new paragraph for a new message. */
  private emitText(s: string): void {
    if (s === "") return;
    if (this.sep) {
      s = "\n\n" + s;
      this.sep = false;
    }
    this.lastText = true;
    this.emit({ kind: EventText, text: s });
  }

  private itemStarted(it: CodexItem): void {
    switch (it.type) {
      case "agentMessage":
      case "plan":
        this.sep = this.sep || this.lastText;
        break;
      case "commandExecution":
      case "fileChange":
      case "mcpToolCall":
      case "dynamicToolCall":
        this.toolStart(it);
        break;
    }
  }

  private itemCompleted(it: CodexItem): void {
    const id = it.id ?? "";
    const streamed = this.streamed.has(id);
    this.streamed.delete(id);
    switch (it.type) {
      case "agentMessage":
      case "plan":
        if (!streamed) this.emitText(it.text ?? "");
        break;
      case "reasoning":
        if (!streamed && it.summary && it.summary.length > 0) {
          this.emit({ kind: EventThinking, text: it.summary.join("\n\n") });
        }
        break;
      case "commandExecution":
      case "fileChange":
      case "mcpToolCall":
      case "dynamicToolCall":
      case "webSearch":
      case "imageView":
        this.toolStart(it); // no-op when it already started
        this.toolEnd(it);
        break;
      case "contextCompaction":
        this.emit({ kind: EventCompact, text: "auto" });
        break;
    }
  }

  /** toolStart shows a tool item starting (file changes as one call per file). */
  private toolStart(it: CodexItem): void {
    const id = it.id ?? "";
    const known = this.items.get(id);
    if (known?.started) return;
    this.items.set(id, { ...it, started: true });
    this.lastText = false;
    for (const v of codexToolViews(it)) {
      this.emit({
        kind: EventToolStart,
        toolId: v.id,
        toolName: v.name,
        toolInput: summarizeInput(v.args),
        toolArgs: JSON.stringify(v.args),
      });
    }
  }

  private toolEnd(it: CodexItem): void {
    this.items.delete(it.id ?? "");
    let failed = it.status === "failed" || it.status === "declined";
    let out = "";
    switch (it.type) {
      case "commandExecution":
        out = it.aggregatedOutput ?? "";
        failed = failed || (typeof it.exitCode === "number" && it.exitCode !== 0);
        break;
      case "mcpToolCall":
        if (it.error) {
          out = it.error.message ?? "";
          failed = true;
        } else if (it.result) {
          out = codexContentText(it.result.content ?? []);
        }
        break;
      case "dynamicToolCall":
        out = codexContentText(it.contentItems ?? []);
        failed = failed || it.success === false;
        break;
    }
    if (it.status === "declined" && out === "") out = "Declined.";
    for (const v of codexToolViews(it)) {
      this.emit({ kind: EventToolEnd, toolId: v.id, toolOutput: truncate(out, maxToolOutput), isError: failed });
    }
  }

  private emitUsage(rl: CodexRateLimits): void {
    const snap: Snapshot = { provider: "codex", windows: [], updatedAt: Date.now() };
    for (const w of [rl.primary, rl.secondary]) {
      if (!w) continue;
      const [id, label] = codexWindowName(typeof w.windowDurationMins === "number" ? w.windowDurationMins : 0);
      const win: Window = {
        id,
        label,
        used: (w.usedPercent ?? 0) / 100,
        resetsAt: typeof w.resetsAt === "number" ? w.resetsAt * 1000 : 0,
        unlimited: false,
        detail: "",
      };
      snap.windows.push(win);
    }
    if (snap.windows.length > 0) this.emit({ kind: EventUsage, usage: snap });
  }

  /**
   * handleRequest turns Codex's requests into permission prompts, questions and MCP forms;
   * anything else is refused.
   */
  private handleRequest(m: RpcMessage): void {
    const key = "codex-" + rpcKey(m.id);
    const params = isObject(m.params) ? m.params : {};
    switch (m.method) {
      case "item/commandExecution/requestApproval":
      case "item/fileChange/requestApproval": {
        const itemId = str(params.itemId);
        const command = str(params.command);
        const file = m.method === "item/fileChange/requestApproval";
        const editsOK = file && this.settings.mode === ModeEdits;
        const it = this.items.get(itemId);
        if (editsOK) {
          this.reply(m.id, { decision: "accept" });
          return;
        }
        let name = "Shell";
        let args: Record<string, unknown> = { command };
        if (file) {
          name = "Edit";
          args = {};
          if (it) {
            const views = codexToolViews(it);
            if (views.length > 0) {
              name = views[0].name;
              args = views[0].args;
            }
          }
        } else if (command === "" && it) {
          args.command = it.command ?? "";
        }
        this.perms.set(key, { rawId: m.id, kind: file ? "file" : "command" });
        this.emit({
          kind: EventPermission,
          permission: {
            ...emptyPermission(),
            requestId: key,
            toolName: name,
            toolId: itemId,
            input: JSON.stringify(args),
            description: str(params.reason),
            canAlways: true,
            alwaysLabel: "for the rest of this conversation",
            suggestions: [{ type: "codex", decision: "acceptForSession" }],
          },
        });
        break;
      }
      case "item/tool/requestUserInput": {
        const questions: CodexQuestion[] = (Array.isArray(params.questions) ? params.questions : [])
          .filter(isObject)
          .map((q) => ({
            id: str(q.id),
            header: str(q.header),
            question: str(q.question),
            options: (Array.isArray(q.options) ? q.options : [])
              .filter(isObject)
              .map((o) => ({ label: str(o.label), description: str(o.description) })),
          }));
        const qs = questions.map((q) => ({
          question: q.question,
          header: q.header,
          options: q.options.map((o) => ({ label: o.label, description: o.description })),
          multiSelect: false,
        }));
        this.perms.set(key, { rawId: m.id, kind: "input", questions });
        this.emit({
          kind: EventPermission,
          permission: {
            ...emptyPermission(),
            requestId: key,
            toolName: "AskUserQuestion",
            toolId: str(params.itemId),
            input: JSON.stringify({ questions: qs }),
          },
        });
        break;
      }
      case "mcpServer/elicitation/request": {
        const el: Elicitation = {
          server: str(params.serverName),
          message: str(params.message),
          mode: "form",
          url: "",
          schema: "",
          order: null,
        };
        if (params.mode === "url") {
          el.mode = "url";
          el.url = str(params.url);
        } else {
          el.schema = params.requestedSchema === undefined ? "" : JSON.stringify(params.requestedSchema);
          el.order = schemaOrder(params.requestedSchema);
        }
        this.perms.set(key, { rawId: m.id, kind: "elicitation" });
        this.emit({
          kind: EventPermission,
          permission: { ...emptyPermission(), requestId: key, toolName: "Elicitation", elicitation: el },
        });
        break;
      }
      case "item/permissions/requestApproval":
        // Extra sandbox permissions: grant none; Codex then asks per command instead.
        this.reply(m.id, { permissions: {}, scope: "turn" });
        break;
      default:
        this.replyError(m.id, { code: -32601, message: "method not supported: " + m.method });
    }
  }

  async send(input: Input): Promise<void> {
    if (this.closed) throw new Error("conversation closed");
    if (this.running) {
      if (this.turnId === "") throw new Error("a turn is starting");
      return this.steer(input, this.threadId, this.turnId);
    }
    this.running = true;
    this.turnId = "";
    const done = new Promise<void>((resolve) => (this.turnDone = resolve));
    this.lastText = false;
    this.sep = false;
    void (async () => {
      try {
        this.emit({ kind: EventInputTaken, inputId: input.id });
        try {
          await untilAborted(this.ready, this.ctl.signal);
        } catch {
          return;
        }
        if (this.readyErr) {
          this.emit({ kind: EventError, text: this.readyErr.message });
          return;
        }
        let raw: unknown;
        try {
          raw = await this.call("turn/start", this.turnParams(input), this.ctl.signal);
        } catch (err) {
          if (!this.ctl.signal.aborted) this.emit({ kind: EventError, text: errorText(err) });
          return;
        }
        const id = isObject(raw) && isObject(raw.turn) ? str(raw.turn.id) : "";
        if (id !== "" && this.turnId === "") this.turnId = id;
        await Promise.race([done, this.gone]);
      } finally {
        this.cancelPermissions();
        this.running = false;
        this.turnId = "";
        this.turnDone = null;
        this.items = new Map();
        this.emit({ kind: EventTurnEnd });
      }
    })();
  }

  /** steer sends a message into the running turn. */
  private async steer(input: Input, threadId: string, turnId: string): Promise<void> {
    await this.call(
      "turn/steer",
      { threadId, expectedTurnId: turnId, clientUserMessageId: input.id, input: this.userInput(input) },
      withTimeout(this.ctl.signal, 30_000),
    );
    this.emit({ kind: EventInputTaken, inputId: input.id });
  }

  /** turnParams starts a turn with the current settings (they apply to later turns too). */
  private turnParams(input: Input): Record<string, unknown> {
    const s = this.settings;
    let model = this.model;
    const wasPlan = this.planMode;
    this.planMode = s.mode === ModePlan;
    const p: Record<string, unknown> = {
      threadId: this.threadId,
      clientUserMessageId: input.id,
      input: this.userInput(input),
      approvalPolicy: codexApproval(s.mode),
      sandboxPolicy: codexSandboxPolicy(s.mode),
      approvalsReviewer: codexReviewer(s.mode),
    };
    if (s.model !== "") {
      p.model = s.model;
      model = s.model;
    }
    if (s.effort !== "") p.effort = s.effort;
    // Plan mode is a collaboration mode; switch back to the default one when leaving it.
    if (s.mode === ModePlan || wasPlan) {
      p.collaborationMode = {
        mode: s.mode === ModePlan ? "plan" : "default",
        settings: { model, reasoning_effort: s.effort !== "" ? s.effort : null, developer_instructions: null },
      };
    }
    return p;
  }

  /** userInput is a message as Codex input: the text, images by path, other files named in the text. */
  private userInput(input: Input): unknown[] {
    let text = input.prompt;
    const images: unknown[] = [];
    const files: string[] = [];
    for (const a of input.attachments ?? []) {
      const p = pathFor(this.env, a.path);
      if (a.isImage) images.push({ type: "localImage", path: p });
      else files.push("- " + p);
    }
    if (files.length > 0) text = (text + "\n\nAttached files:\n" + files.join("\n")).trim();
    return [{ type: "text", text, text_elements: [] }, ...images];
  }

  /** apply records settings for the turns that follow; Codex takes them with each turn/start. */
  async apply(s: Settings): Promise<void> {
    this.settings = { ...s };
  }

  async interrupt(): Promise<void> {
    const tid = this.threadId;
    const turn = this.turnId;
    const running = this.running;
    this.cancelPermissions();
    if (!running || turn === "") return;
    await this.call("turn/interrupt", { threadId: tid, turnId: turn }, withTimeout(this.ctl.signal, 10_000));
  }

  /** cancelPermissions withdraws open requests (the turn is over or stopping). */
  private cancelPermissions(): void {
    const perms = this.perms;
    this.perms = new Map();
    for (const [key, p] of perms) {
      this.reply(p.rawId, codexCancel(p.kind));
      this.emit({ kind: EventPermissionCancel, requestId: key });
    }
  }

  /**
   * respond answers a request. result is shaped like Claude Code's answer:
   * {behavior: "allow"|"deny", updatedInput, updatedPermissions (when "always"), interrupt},
   * or {action, content} for an MCP form.
   */
  async respond(requestId: string, result: Record<string, unknown>): Promise<void> {
    const p = this.perms.get(requestId);
    this.perms.delete(requestId);
    if (!p) throw new Error("this request is no longer open");
    const allow = result.behavior === "allow";
    switch (p.kind) {
      case "elicitation": {
        const action = str(result.action) || "decline";
        this.reply(p.rawId, { action, content: result.content ?? null, _meta: null });
        break;
      }
      case "input": {
        const answers: Record<string, unknown> = {};
        if (allow) {
          const input = isObject(result.updatedInput) ? result.updatedInput : {};
          const given = isObject(input.answers) ? input.answers : {};
          for (const q of p.questions ?? []) {
            const s = str(given[q.question]);
            if (s === "") continue;
            const list = s
              .split(", ")
              .map((part) => part.trim())
              .filter((part) => part !== "");
            answers[q.id] = { answers: list.length > 0 ? list : null };
          }
        }
        this.reply(p.rawId, { answers });
        break;
      }
      default: {
        let decision = "decline";
        if (allow) {
          decision = "updatedPermissions" in result ? "acceptForSession" : "accept";
        } else if (result.interrupt === true) {
          decision = "cancel";
        }
        this.reply(p.rawId, { decision });
      }
    }
    if (result.interrupt === true) await this.interrupt();
  }
}

/** openCodexConn starts `codex app-server` for req and begins opening the thread. */
export async function openCodexConn(req: OpenRequest, ids: CopilotSessions, signal?: AbortSignal): Promise<CodexConn> {
  const c = new CodexConn(req, ids, signal);
  try {
    // Harness's MCP servers join the user's for this process (-c overrides config.toml).
    const overrides = (req.mcpServers ?? []).flatMap((s) => ["-c", `mcp_servers.${s.name}.url=${JSON.stringify(s.url)}`]);
    const cmd = agentCommand(c.signal, req.env, req.dir, !!req.admin, "codex", ...overrides, "app-server");
    setConfigDir(cmd, req, "codex");
    await c.start(cmd);
  } catch (err) {
    c.close();
    throw err;
  }
  c.beginHandshake(req);
  return c;
}

// Permission modes as Codex approval policies and sandboxes. Manual runs read-only, so every
// edit and every command that writes asks; Accept edits lets Codex write in the workspace;
// Auto mode does too, and sends what would ask to Codex's auto-review agent instead of the user.
export function codexApproval(mode: string): string {
  if (mode === ModeFull) return "never";
  return "on-request";
}

/** codexReviewer is who reviews approval requests: Codex's auto-review agent in Auto mode. */
export function codexReviewer(mode: string): string {
  if (mode === ModeAuto) return "auto_review";
  return "user";
}

export function codexSandboxMode(mode: string): string {
  switch (mode) {
    case ModeFull:
      return "danger-full-access";
    case ModeEdits:
    case ModeAuto:
      return "workspace-write";
  }
  return "read-only";
}

export function codexSandboxPolicy(mode: string): Record<string, unknown> {
  switch (mode) {
    case ModeFull:
      return { type: "dangerFullAccess" };
    case ModeEdits:
    case ModeAuto:
      return {
        type: "workspaceWrite",
        writableRoots: [],
        networkAccess: false,
        excludeTmpdirEnvVar: false,
        excludeSlashTmp: false,
      };
  }
  return { type: "readOnly", networkAccess: false };
}

interface CodexToolView {
  id: string;
  name: string;
  args: Record<string, unknown>;
}

/**
 * codexToolViews names a tool item and shapes its input the way the transcript shows
 * Claude's tools: commands as Shell, file changes as Write/Edit.
 */
function codexToolViews(it: CodexItem): CodexToolView[] {
  const id = it.id ?? "";
  const objArgs = (): Record<string, unknown> => (isObject(it.arguments) ? { ...it.arguments } : {});
  switch (it.type) {
    case "commandExecution":
      return [{ id, name: "Shell", args: { command: it.command ?? "" } }];
    case "fileChange":
      return (it.changes ?? []).map((ch, i) => {
        const [name, args] = codexChangeView(ch);
        return { id: i > 0 ? `${id}#${i}` : id, name, args };
      });
    case "mcpToolCall":
      return [{ id, name: "mcp__" + (it.server ?? "") + "__" + (it.tool ?? ""), args: objArgs() }];
    case "dynamicToolCall":
      return [{ id, name: it.tool ?? "", args: objArgs() }];
    case "webSearch":
      return [{ id, name: "WebSearch", args: { query: it.query ?? "" } }];
    case "imageView":
      return [{ id, name: "Read", args: { file_path: it.path ?? "" } }];
  }
  return [];
}

/** codexChangeView is one file change as a Write (new file) or Edit (the diff's old and new lines). */
function codexChangeView(ch: CodexChange): [string, Record<string, unknown>] {
  const p = ch.path ?? "";
  const diff = ch.diff ?? "";
  switch (ch.kind?.type) {
    case "add":
      return ["Write", { file_path: p, content: diff }];
    case "delete":
      return ["Delete", { file_path: p }];
  }
  const [oldText, newText] = splitUnifiedDiff(diff);
  const args: Record<string, unknown> = { file_path: p, old_string: oldText, new_string: newText };
  if (ch.kind?.move_path) args.move_to = ch.kind.move_path;
  return ["Edit", args];
}

/** splitUnifiedDiff turns a unified diff into the text before and after it (context lines in both). */
export function splitUnifiedDiff(diff: string): [string, string] {
  let oldB = "";
  let newB = "";
  // Lines with their newlines kept.
  const lines = diff.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  for (const l of lines) {
    if (
      l === "" ||
      l.startsWith("@@") ||
      l.startsWith("---") ||
      l.startsWith("+++") ||
      l.startsWith("diff ") ||
      l.startsWith("index ") ||
      l.startsWith("\\")
    ) {
      continue;
    }
    switch (l[0]) {
      case "-":
        oldB += l.slice(1);
        break;
      case "+":
        newB += l.slice(1);
        break;
      case " ":
        oldB += l.slice(1);
        newB += l.slice(1);
        break;
      default:
        oldB += l;
        newB += l;
    }
  }
  return [oldB, newB];
}

/** codexContentText joins the text parts of MCP-style content. */
function codexContentText(parts: unknown[]): string {
  let sb = "";
  for (const p of parts) {
    if (isObject(p) && typeof p.text === "string" && p.text !== "") {
      if (sb.length > 0) sb += "\n";
      sb += p.text;
    }
  }
  return sb;
}

/** codexWindowName names a rate-limit window by its length, like Claude's windows. */
export function codexWindowName(mins: number): [string, string] {
  if (mins === 300) return ["five_hour", "5h"];
  if (mins === 7 * 24 * 60) return ["seven_day", "Week"];
  if (mins >= 28 * 24 * 60 && mins <= 31 * 24 * 60) return ["month", "Month"];
  if (mins > 0 && mins % (24 * 60) === 0) {
    const d = `${Math.trunc(mins / (24 * 60))}d`;
    return [d, d];
  }
  if (mins > 0 && mins % 60 === 0) {
    const h = `${Math.trunc(mins / 60)}h`;
    return [h, h];
  }
  return ["limit", "Limit"];
}

/**
 * codexCancel is the answer that withdraws a request of this kind.
 */
function codexCancel(kind: string): Record<string, unknown> {
  switch (kind) {
    case "input":
      return { answers: {} };
    case "elicitation":
      return { action: "cancel", content: null, _meta: null };
  }
  return { decision: "cancel" };
}

/**
 * schemaOrder lists a JSON Schema's top-level properties in the order they appear (as
 * JSON.parse kept them: integer-like names come first, in numeric order).
 */
export function schemaOrder(schema: unknown): string[] | null {
  if (!isObject(schema) || !isObject(schema.properties)) return null;
  const keys = Object.keys(schema.properties);
  return keys.length > 0 ? keys : null;
}
