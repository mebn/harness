import { randomUUID } from "node:crypto";
import type { Cmd, Env } from "../platform/platform";
import { claudeInput, claudeMode, decodeClaudeLine, harnessMode, parseClaude, type ClaudeLine } from "./claude";
import {
  EventError,
  EventInputTaken,
  EventPermission,
  EventPermissionCancel,
  EventTurnEnd,
  emptyPermission,
  ModeEdits,
  type Conn,
  type Event,
  type Input,
  type OpenRequest,
  type Permission,
  type Settings,
} from "./provider";
import { EventQueue, pending, startAgent, untilAborted, withTimeout, type AgentProcess, type Pending } from "./runner";
import { isObject, str } from "./summarize";

/** ClaudeConn is one Claude Code process holding a conversation. */
export class ClaudeConn implements Conn {
  private ctl = new AbortController();
  private env: Env;
  private queue = new EventQueue<Event>();
  /** True once the process is gone. */
  private done = false;
  private proc: AgentProcess | null = null;

  private settings: Settings;
  /** Ids of messages written to stdin that the CLI hasn't echoed back yet. */
  private inputs = new Set<string>();
  /** The conversation's latest entry: where a rewind to the next message cuts. */
  private lastUuid: string;
  /** Our control requests waiting for their response. */
  private controls = new Map<string, Pending>();
  private closed = false;

  constructor(req: OpenRequest, parent?: AbortSignal) {
    this.env = req.env;
    this.settings = { model: req.model, effort: req.effort, mode: req.mode, fast: req.fast };
    this.lastUuid = req.forkFrom ? (req.resumeAt ?? "") : (req.lastUuid ?? "");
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
      "claude",
      this.ctl,
      (line) => this.handle(line),
      (err) => {
        const closed = this.closed;
        this.closed = true;
        for (const [id, ch] of this.controls) {
          ch.reject(new Error("claude exited"));
          this.controls.delete(id);
        }
        this.ctl.abort();
        if (err !== undefined && !closed) this.queue.push({ kind: EventError, text: err });
        this.done = true;
        this.queue.close();
      },
    );
  }

  events(): AsyncIterable<Event> {
    return this.queue;
  }

  /** emit sends an event; dropped once the process is gone. */
  emit(e: Event): void {
    if (!this.done) this.queue.push(e);
  }

  private write(line: string): void {
    if (this.ctl.signal.aborted || !this.proc) throw new Error("claude is not running");
    this.proc.write(line);
  }

  private writeJSON(v: unknown): void {
    this.write(JSON.stringify(v) + "\n");
  }

  /** Sends a control request and waits for the CLI's response. */
  async control(subtype: string, fields?: Record<string, unknown>, signal?: AbortSignal): Promise<unknown> {
    const id = randomUUID();
    const req: Record<string, unknown> = { subtype, ...(fields ?? {}) };
    if (this.closed) throw new Error("claude is not running");
    const { promise, reply } = pending();
    this.controls.set(id, reply);
    try {
      this.writeJSON({ type: "control_request", request_id: id, request: req });
      return await (signal ? untilAborted(promise, signal) : promise);
    } finally {
      this.controls.delete(id);
    }
  }

  async send(input: Input): Promise<void> {
    const msgIn = { ...input, id: input.id || randomUUID() };
    const msg = await claudeInput(this.env, msgIn);
    this.inputs.add(msgIn.id);
    this.write(msg);
  }

  async apply(s: Settings): Promise<void> {
    const old = this.settings;
    this.settings = { ...s };
    const signal = withTimeout(this.ctl.signal, 10_000);
    const errs: Error[] = [];
    const run = async (subtype: string, fields: Record<string, unknown>) => {
      try {
        await this.control(subtype, fields, signal);
      } catch (err) {
        errs.push(err instanceof Error ? err : new Error(String(err)));
      }
    };
    if (s.model !== old.model) {
      await run("set_model", { model: s.model === "" || s.model === "default" ? null : s.model });
    }
    if (s.mode !== old.mode) {
      await run("set_permission_mode", { mode: claudeMode(s.mode) });
    }
    if (s.effort !== old.effort || s.fast !== old.fast) {
      const settings: Record<string, unknown> = { fastMode: s.fast };
      if (s.effort !== "") settings.effortLevel = s.effort;
      await run("apply_flag_settings", { settings });
    }
    if (errs.length > 0) throw new Error(errs.map((e) => e.message).join("\n"));
  }

  async interrupt(): Promise<void> {
    await this.control("interrupt", undefined, withTimeout(this.ctl.signal, 5_000));
  }

  async respond(requestId: string, result: Record<string, unknown>): Promise<void> {
    this.writeJSON({
      type: "control_response",
      response: { subtype: "success", request_id: requestId, response: result },
    });
  }

  close(): void {
    this.closed = true;
    this.ctl.abort();
  }

  /** handle processes one stdout line. */
  private handle(line: string): void {
    const l = decodeClaudeLine(line);
    if (!l) return;
    switch (l.type) {
      case "control_response":
        this.handleControlResponse(l.response);
        return;
      case "control_request":
        this.handleControlRequest(l.request_id ?? "", l.request);
        return;
      case "control_cancel_request":
        this.emit({ kind: EventPermissionCancel, requestId: l.request_id ?? "" });
        return;
      case "user":
        if (l.isReplay) {
          const uuid = l.uuid ?? "";
          const mine = this.inputs.has(uuid);
          this.inputs.delete(uuid);
          const prev = this.lastUuid;
          if (mine) {
            this.lastUuid = uuid;
            this.emit({ kind: EventInputTaken, inputId: uuid, prevUuid: prev });
          }
          return;
        }
        this.track(l);
        break;
      case "assistant":
        this.track(l);
        break;
      case "system":
        if (l.subtype === "compact_boundary") this.track(l);
        break;
    }
    parseClaude(l, (e) => this.emit(e));
    if (l.type === "result") this.emit({ kind: EventTurnEnd, lastUuid: this.lastUuid });
  }

  /** track records an entry of the main conversation (not a subagent's). */
  private track(l: ClaudeLine): void {
    if (!l.uuid || (l.parent_tool_use_id !== undefined && l.parent_tool_use_id !== null)) return;
    this.lastUuid = l.uuid;
  }

  private handleControlResponse(raw: unknown): void {
    if (!isObject(raw)) return;
    const id = str(raw.request_id);
    const ch = this.controls.get(id);
    this.controls.delete(id);
    if (!ch) return;
    if (raw.subtype === "error") ch.reject(new Error(str(raw.error)));
    else ch.resolve(raw.response);
  }

  /**
   * handleControlRequest answers requests the CLI sends us. Permission prompts and MCP
   * elicitations go to the user; anything else we can't serve is refused so the CLI doesn't wait.
   */
  private handleControlRequest(id: string, raw: unknown): void {
    if (!isObject(raw)) return;
    const r = raw;
    if (r.subtype === "elicitation") {
      const mode = str(r.mode) || "form";
      this.emit({
        kind: EventPermission,
        permission: {
          ...emptyPermission(),
          requestId: id,
          toolName: "MCP input",
          title: str(r.title),
          description: str(r.description),
          elicitation: {
            server: str(r.display_name) || str(r.mcp_server_name),
            message: str(r.message),
            mode,
            url: str(r.url),
            schema: rawJSON(r.requested_schema),
            order: Array.isArray(r.property_order) ? r.property_order.map(str) : null,
          },
        },
      });
      return;
    }
    if (r.subtype !== "can_use_tool") {
      try {
        this.writeJSON({
          type: "control_response",
          response: { subtype: "error", request_id: id, error: "not supported by this client: " + str(r.subtype) },
        });
      } catch {
        // not running
      }
      return;
    }
    const p: Permission = {
      ...emptyPermission(),
      requestId: id,
      toolName: str(r.tool_name),
      toolId: str(r.tool_use_id),
      input: rawJSON(r.input),
      title: str(r.title),
      description: str(r.description),
      reason: stripANSI(str(r.decision_reason)),
      blockedPath: str(r.blocked_path),
      suggestions: r.permission_suggestions ?? undefined,
      agentId: str(r.agent_id),
      feedback: true,
    };
    const label = suggestionLabel(r.permission_suggestions);
    if (label !== "" && r.suppress_always_allow_rule !== true) {
      p.canAlways = true;
      p.alwaysLabel = label;
    }
    this.emit({ kind: EventPermission, permission: p });
  }
}

/** rawJSON is a parsed JSON value written back as JSON ("" when absent, like an empty RawMessage). */
export function rawJSON(v: unknown): string {
  return v === undefined ? "" : JSON.stringify(v);
}

/** suggestionLabel describes the rules "allow always" would add, e.g. "Bash(npm test:*)". */
export function suggestionLabel(raw: unknown): string {
  if (!Array.isArray(raw)) return "";
  const bits: string[] = [];
  for (const s of raw) {
    if (!isObject(s)) continue;
    switch (s.type) {
      case "addRules":
        for (const r of Array.isArray(s.rules) ? s.rules : []) {
          if (!isObject(r)) continue;
          const content = str(r.ruleContent);
          bits.push(content !== "" ? str(r.toolName) + "(" + content + ")" : str(r.toolName));
        }
        break;
      case "setMode":
        if (harnessMode(str(s.mode)) === ModeEdits) bits.push("all edits this session");
        break;
      case "addDirectories":
        for (const d of Array.isArray(s.directories) ? s.directories : []) bits.push("access to " + str(d));
        break;
    }
  }
  return bits.join(", ");
}

/** stripANSI removes terminal escape sequences from text shown in the UI. */
export function stripANSI(s: string): string {
  if (!s.includes("\x1b")) return s;
  let b = "";
  for (let i = 0; i < s.length; i++) {
    if (s[i] === "\x1b" && i + 1 < s.length && s[i + 1] === "[") {
      let j = i + 2;
      while (j < s.length && (s.charCodeAt(j) < 0x40 || s.charCodeAt(j) > 0x7e)) j++;
      i = j;
      continue;
    }
    b += s[i];
  }
  return b;
}
