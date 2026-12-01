import fs from "node:fs/promises";
import { randomUUID } from "node:crypto";
import type { Snapshot, Window } from "@shared/usage";
import { agentCommand } from "../platform/admin";
import { hasWSL, lookPath, pathFor, setEnv, type Env } from "../platform/platform";
import { ClaudeConn } from "./claudeconn";
import {
  allModes,
  EventCommands,
  EventCompact,
  EventContext,
  EventError,
  EventFast,
  EventMode,
  EventTaskDone,
  EventTasks,
  EventText,
  EventThinking,
  EventToolEnd,
  EventToolStart,
  EventUsage,
  isAgentTool,
  ModeAsk,
  ModeAuto,
  ModeEdits,
  ModeFull,
  ModePlan,
  setConfigDir,
  type AgentStats,
  type Command,
  type Conn,
  type Event,
  type Image,
  type Info,
  type Input,
  type OpenRequest,
  type Provider,
  type Task,
} from "./provider";
import { flattenContent, isObject, str, summarizeInput } from "./summarize";

const claudeModes = allModes;

/**
 * Claude drives the Claude Code CLI over its stream-json protocol, the one the Agent SDK
 * uses: one process per conversation, with permission prompts and control requests on
 * stdin/stdout. No system prompt or instructions are injected: Claude Code uses its own config.
 */
export class Claude implements Provider {
  info(): Info {
    return {
      id: "claude",
      tool: "claude",
      name: "Claude Code",
      account: "",
      accountNo: 0,
      available: lookPath("claude") !== undefined || hasWSL(),
      models: [
        { id: "default", label: "Default" },
        { id: "claude-fable-5-2", label: "Fable 5.2" },
        { id: "claude-opus-5-5", label: "Opus 5.5" },
        { id: "claude-sonnet-5-5", label: "Sonnet 5.5" },
        { id: "claude-haiku-5-5", label: "Haiku 5.5" },
      ],
      efforts: [
        { id: "low", label: "Low" },
        { id: "medium", label: "Medium" },
        { id: "high", label: "High" },
        { id: "xhigh", label: "Extra high" },
        { id: "max", label: "Max" },
      ],
      modes: claudeModes,
      defaultModel: "default",
      defaultEffort: "high",
      steer: true,
      fast: true,
      interactive: true,
    };
  }

  async open(req: OpenRequest, signal?: AbortSignal): Promise<Conn> {
    const args = [
      "-p",
      "--output-format",
      "stream-json",
      "--input-format",
      "stream-json",
      "--verbose",
      "--include-partial-messages",
      "--replay-user-messages",
      // Permission prompts come to us as control requests on stdout.
      "--permission-prompt-tool",
      "stdio",
      // Lets the session switch into Full access later, not only start in it.
      "--allow-dangerously-skip-permissions",
      // Thinking arrives as text (summarized) instead of being left out.
      "--thinking-display",
      "summarized",
    ];
    if (req.forkFrom) {
      args.push("--resume", req.forkFrom, "--fork-session", "--session-id", req.sessionId);
      if (req.resumeAt) args.push("--resume-session-at", req.resumeAt);
    } else if (req.resume) {
      args.push("--resume", req.sessionId);
    } else {
      args.push("--session-id", req.sessionId);
    }
    if (req.model && req.model !== "default") args.push("--model", req.model);
    if (req.effort) args.push("--effort", req.effort);
    args.push("--permission-mode", claudeMode(req.mode));
    if (req.fast) {
      // Headless runs need an explicit opt-in; flag settings layer over the user's own.
      args.push("--settings", `{"fastMode":true}`);
    }
    if (req.mcpServers?.length) {
      // Added to the user's own servers; tools that only read run without asking.
      const servers = Object.fromEntries(req.mcpServers.map((s) => [s.name, { type: "http", url: s.url }]));
      args.push("--mcp-config", JSON.stringify({ mcpServers: servers }));
      const allowed = req.mcpServers.flatMap((s) => s.readOnlyTools.map((t) => `mcp__${s.name}__${t}`));
      // One argument: the flag takes a list and would swallow what follows it.
      if (allowed.length > 0) args.push(`--allowedTools=${allowed.join(",")}`);
    }

    const c = new ClaudeConn(req, signal);
    try {
      const cmd = agentCommand(c.signal, req.env, req.dir, !!req.admin, "claude", ...args);
      // File checkpoints make rewind_files work (the SDK sets this for enableFileCheckpointing).
      setEnv(cmd, req.env, "CLAUDE_CODE_ENABLE_SDK_FILE_CHECKPOINTING", "true", false);
      setConfigDir(cmd, req, "claude");
      await c.start(cmd);
    } catch (err) {
      c.close();
      throw err;
    }
    // Ask for the slash commands; declare a per-task stop control so interrupting a turn
    // spares background tasks (they're stopped one by one instead).
    void c
      .control("initialize", { perTaskStopAffordance: true }, c.signal)
      .then((raw) => {
        if (isObject(raw) && Array.isArray(raw.commands)) {
          c.emit({ kind: EventCommands, commands: convertCommands(raw.commands) });
        }
      })
      .catch(() => {});
    return c;
  }
}

export function claudeMode(mode: string): string {
  switch (mode) {
    case ModePlan:
      return "plan";
    case ModeEdits:
      return "acceptEdits";
    case ModeAuto:
      return "auto";
    case ModeAsk:
      return "manual";
    default:
      return "bypassPermissions";
  }
}

/** claudePermissionMode is Claude Code's name for one of our permission modes. */
export function claudePermissionMode(mode: string): string {
  return claudeMode(mode);
}

/** harnessMode maps a Claude Code permission mode back to ours ("" when there is none). */
export function harnessMode(mode: string): string {
  switch (mode) {
    case "plan":
      return ModePlan;
    case "acceptEdits":
      return ModeEdits;
    case "auto":
      return ModeAuto;
    case "manual":
    case "default": // "default" before Claude Code named it manual
      return ModeAsk;
    case "bypassPermissions":
      return ModeFull;
  }
  return "";
}

/** convertCommands turns the CLI's slash commands into ours, leaving out internal ones. */
export function convertCommands(input: unknown[]): Command[] {
  const out: Command[] = [];
  for (const x of input) {
    if (!isObject(x)) continue;
    const name = str(x.name);
    if (name.startsWith("__")) continue; // internal
    out.push({
      name,
      description: str(x.description),
      argumentHint: str(x.argumentHint),
      aliases: Array.isArray(x.aliases) ? x.aliases.map(str) : null,
      builtin: x.builtin === true,
    });
  }
  return out;
}

/** ClaudeBlock is one block of a message's content. */
export interface ClaudeBlock {
  type?: string;
  id?: string;
  name?: string;
  input?: Record<string, unknown> | null;
  tool_use_id?: string;
  content?: unknown;
  is_error?: boolean;
  text?: string;
}

/** ClaudeLine is one stdout line of the stream-json protocol (the fields we read). */
export interface ClaudeLine {
  type?: string;
  uuid?: string;
  rate_limit_info?: {
    unifiedWindows?: Record<string, { utilization?: number; resetsAt?: number }>;
  } | null;
  is_error?: boolean;
  /** Set on user messages the CLI echoes back from stdin (--replay-user-messages). */
  isReplay?: boolean;
  subtype?: string;
  /** On the init and result lines: whether fast mode is in effect, and why not. */
  fast_mode_state?: string;
  fast_mode_disabled_reason?: string;
  result?: string;
  errors?: string[] | null;
  /** Set on messages from subagents: the id of the Agent tool call that runs them. */
  parent_tool_use_id?: string | null;
  /** On a user message carrying an Agent tool's result: the subagent's totals. */
  tool_use_result?: unknown;
  modelUsage?: Record<string, { contextWindow?: number }> | null;
  event?: {
    type?: string;
    delta?: { type?: string; text?: string; thinking?: string } | null;
  } | null;
  message?: {
    usage?: ClaudeTokens | null;
    /** A list of blocks, or a plain string (as a text block). */
    content?: ClaudeBlock[] | string | null;
  } | null;

  // system lines
  permissionMode?: string;
  compact_metadata?: { trigger?: string } | null;
  commands?: unknown[] | null;
  tasks?: { task_id?: string; task_type?: string; description?: string; ambient?: boolean }[] | null;
  task_id?: string;
  tool_use_id?: string;
  status?: unknown;
  summary?: string;
  /** local_command_output */
  content?: string;

  // control protocol
  request_id?: string;
  request?: unknown;
  response?: unknown;
}

interface ClaudeTokens {
  input_tokens?: number;
  cache_read_input_tokens?: number;
  cache_creation_input_tokens?: number;
  output_tokens?: number;
}

/** decodeClaudeLine parses one stdout line, undefined when it isn't a JSON object. */
export function decodeClaudeLine(line: string): ClaudeLine | undefined {
  try {
    const v: unknown = JSON.parse(line);
    return isObject(v) ? (v as ClaudeLine) : undefined;
  } catch {
    return undefined;
  }
}

/** claudeBlocks is a message's content as blocks: a plain string is one text block. */
function claudeBlocks(content: ClaudeBlock[] | string | null | undefined): ClaudeBlock[] {
  if (typeof content === "string") return [{ type: "text", text: content }];
  return Array.isArray(content) ? content.filter(isObject) : [];
}

/**
 * parseClaudeLine turns one stdout line into events. Lines that need the connection's state
 * (control messages, replays, the conversation's latest entry) are handled by
 * ClaudeConn.handle before this.
 */
export function parseClaudeLine(line: string, emit: (e: Event) => void): void {
  const l = decodeClaudeLine(line);
  if (l) parseClaude(l, emit);
}

export function parseClaude(l: ClaudeLine, emit: (e: Event) => void): void {
  if (l.fast_mode_state && (l.type === "result" || l.subtype === "init")) {
    emit({ kind: EventFast, fastState: l.fast_mode_state, fastOffReason: l.fast_mode_disabled_reason ?? "" });
  }
  const isSub = l.parent_tool_use_id !== undefined && l.parent_tool_use_id !== null;
  switch (l.type) {
    case "stream_event": {
      // Text streams token by token; everything else comes from full messages. A subagent's
      // own text is not shown (Claude Code shows only its tool calls and final report).
      if (isSub || !l.event || l.event.type !== "content_block_delta" || !l.event.delta) return;
      const d = l.event.delta;
      switch (d.type) {
        case "text_delta":
          emit({ kind: EventText, text: d.text ?? "" });
          break;
        case "thinking_delta":
          emit({ kind: EventThinking, text: d.thinking ?? "" });
          break;
      }
      break;
    }
    case "assistant": {
      if (!l.message) return;
      // Each request's prompt is the whole conversation so far, so it is what fills the context.
      const u = l.message.usage;
      if (u && !isSub) {
        const n =
          (u.input_tokens ?? 0) +
          (u.cache_read_input_tokens ?? 0) +
          (u.cache_creation_input_tokens ?? 0) +
          (u.output_tokens ?? 0);
        if (n > 0) emit({ kind: EventContext, contextTokens: n });
      }
      const parent = isSub ? (l.parent_tool_use_id as string) : "";
      for (const c of claudeBlocks(l.message.content)) {
        if (c.type === "tool_use") {
          const input = isObject(c.input) ? c.input : {};
          const e: Event = {
            kind: EventToolStart,
            toolId: c.id ?? "",
            toolName: c.name ?? "",
            toolInput: summarizeInput(input),
            toolArgs: toolArgs(input),
            parentId: parent,
          };
          if (isAgentTool(c.name ?? "")) e.subagent = str(input.subagent_type);
          emit(e);
        }
      }
      break;
    }
    case "user":
      if (!l.message || l.isReplay) return;
      for (const c of claudeBlocks(l.message.content)) {
        if (c.type === "tool_result") {
          emit({
            kind: EventToolEnd,
            toolId: c.tool_use_id ?? "",
            toolOutput: flattenContent(c.content),
            isError: !!c.is_error,
            images: contentImages(c.content),
            agentStats: agentStats(l.tool_use_result),
          });
        }
      }
      break;
    case "rate_limit_event": {
      const s = claudeUsage(l);
      if (s) emit({ kind: EventUsage, usage: s });
      break;
    }
    case "system":
      parseClaudeSystem(l, emit);
      break;
    case "result": {
      if (l.is_error) {
        let msg = l.result ?? "";
        if (msg === "") msg = (l.errors ?? []).join("\n");
        // An interrupted turn ends as an error without a message: that's not a failure.
        if (msg !== "") emit({ kind: EventError, text: msg });
      }
      // The largest window among the models used (the main model; helpers are smaller).
      let window = 0;
      for (const m of Object.values(l.modelUsage ?? {})) {
        window = Math.max(window, m?.contextWindow ?? 0);
      }
      if (window > 0) emit({ kind: EventContext, contextWindow: window });
      break;
    }
  }
}

function parseClaudeSystem(l: ClaudeLine, emit: (e: Event) => void): void {
  switch (l.subtype) {
    case "status": {
      const m = harnessMode(l.permissionMode ?? "");
      if (m !== "") emit({ kind: EventMode, mode: m });
      break;
    }
    case "compact_boundary": {
      let trigger = "auto";
      if (l.compact_metadata?.trigger) trigger = l.compact_metadata.trigger;
      emit({ kind: EventCompact, text: trigger });
      break;
    }
    case "commands_changed":
      emit({ kind: EventCommands, commands: convertCommands(l.commands ?? []) });
      break;
    case "background_tasks_changed": {
      const tasks: Task[] = [];
      for (const t of l.tasks ?? []) {
        if (!t.ambient) {
          tasks.push({
            id: t.task_id ?? "",
            type: t.task_type ?? "",
            description: t.description ?? "",
            toolId: "",
            status: "",
            summary: "",
          });
        }
      }
      emit({ kind: EventTasks, tasks });
      break;
    }
    case "task_notification":
      emit({
        kind: EventTaskDone,
        task: {
          id: l.task_id ?? "",
          type: "",
          description: "",
          toolId: l.tool_use_id ?? "",
          status: str(l.status),
          summary: l.summary ?? "",
        },
      });
      break;
    case "local_command_output":
      if (l.content) emit({ kind: EventText, text: l.content });
      break;
  }
}

/**
 * toolArgs is a tool's full input as JSON, for rich display. Very large inputs (a big Write)
 * are cut down to keep the transcript small.
 */
export function toolArgs(input: Record<string, unknown> | null | undefined): string {
  if (!input || Object.keys(input).length === 0) return "";
  const maxField = 64 << 10;
  const trimmed: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(input)) {
    trimmed[k] = typeof v === "string" && v.length > maxField ? v.slice(0, maxField) + "\n…" : v;
  }
  let b: string;
  try {
    b = JSON.stringify(trimmed);
  } catch {
    return "";
  }
  if (b.length > 512 << 10) return "";
  return b;
}

/** contentImages returns the images in a tool result's content blocks. */
export function contentImages(raw: unknown): Image[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: Image[] = [];
  for (const b of raw) {
    if (!isObject(b) || b.type !== "image" || !isObject(b.source) || b.source.type !== "base64") continue;
    out.push({ mimeType: str(b.source.media_type), data: Buffer.from(str(b.source.data), "base64") });
  }
  return out.length > 0 ? out : undefined;
}

/** agentStats reads a subagent's totals from a tool result's metadata, if it has them. */
export function agentStats(raw: unknown): AgentStats | undefined {
  if (!isObject(raw) || typeof raw.totalToolUseCount !== "number") return undefined;
  return {
    toolUses: raw.totalToolUseCount,
    tokens: typeof raw.totalTokens === "number" ? raw.totalTokens : 0,
    durationMs: typeof raw.totalDurationMs === "number" ? raw.totalDurationMs : 0,
  };
}

const claudeWindows = [
  { id: "five_hour", label: "5h" },
  { id: "seven_day", label: "Week" },
];

/** claudeUsage converts a rate_limit_event into a usage snapshot. */
export function claudeUsage(l: ClaudeLine): Snapshot | undefined {
  if (!l.rate_limit_info) return undefined;
  const s: Snapshot = { provider: "claude", windows: [], updatedAt: Date.now() };
  const windows = l.rate_limit_info.unifiedWindows ?? {};
  for (const w of claudeWindows) {
    const info = windows[w.id];
    if (info) {
      const win: Window = {
        id: w.id,
        label: w.label,
        used: info.utilization ?? 0,
        resetsAt: (info.resetsAt ?? 0) * 1000,
        unlimited: false,
        detail: "",
      };
      s.windows.push(win);
    }
  }
  if (s.windows.length === 0) return undefined;
  return s;
}

/** Images larger than this are passed as a path instead (API image size limit). */
const maxInlineImage = 5 << 20;

/**
 * claudeInput builds one stream-json user message with text, images and file paths. The
 * message keeps input.id as its uuid, so it can be found again to rewind to it.
 */
export async function claudeInput(env: Env, input: Input): Promise<string> {
  const blocks: Record<string, unknown>[] = [];
  const files: string[] = [];
  for (const a of input.attachments ?? []) {
    if (a.isImage) {
      try {
        const data = await fs.readFile(a.path);
        if (data.length <= maxInlineImage) {
          blocks.push({
            type: "image",
            source: { type: "base64", media_type: a.mimeType, data: data.toString("base64") },
          });
          continue;
        }
      } catch {
        // passed as a path below
      }
    }
    files.push(pathFor(env, a.path));
  }
  const text = withFileList(input.prompt, files);
  let content: unknown;
  if (blocks.length === 0) {
    // Plain text, so slash commands are recognized.
    content = text;
  } else {
    blocks.push({ type: "text", text });
    content = blocks;
  }
  const msg = {
    type: "user",
    uuid: input.id || randomUUID(),
    parent_tool_use_id: null,
    message: { role: "user", content },
  };
  return JSON.stringify(msg) + "\n";
}

/** withFileList appends attached file paths so the agent can open them with its tools. */
export function withFileList(prompt: string, paths: string[]): string {
  if (paths.length === 0) return prompt;
  let sb = prompt + "\n\nAttached files:";
  for (const p of paths) sb += "\n- " + p;
  return sb;
}
