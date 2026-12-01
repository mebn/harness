// Package provider wraps agent CLIs (Claude Code, Codex, Copilot) behind one streaming interface.
import type { AgentStats, Command, Image, Info, Option, Permission, Task } from "@shared/provider";
import type { Snapshot } from "@shared/usage";
import { setEnv, type Cmd, type Env } from "../platform/platform";

export type { AgentStats, Command, Elicitation, Image, Info, Option, Permission, Task } from "@shared/provider";

// Permission modes, named as in Claude Code; each provider maps them to its own flags.
/** A reviewer (not the user) approves or denies tool use. */
export const ModeAuto = "auto";
/** "Manual mode": ask before tools that need permission. */
export const ModeAsk = "ask";
export const ModeEdits = "edits";
export const ModePlan = "plan";
export const ModeFull = "full";

export const optAuto: Option = { id: ModeAuto, label: "Auto mode" };
export const optManual: Option = { id: ModeAsk, label: "Manual mode" };
export const optEdits: Option = { id: ModeEdits, label: "Accept edits" };
export const optPlan: Option = { id: ModePlan, label: "Plan mode" };
export const optFull: Option = { id: ModeFull, label: "Full access" };

/** allModes are every mode, for providers that have them all. */
export const allModes: Option[] = [optAuto, optManual, optEdits, optPlan, optFull];

/** Settings are the per-session choices a conversation runs with. */
export interface Settings {
  model: string;
  effort: string;
  mode: string;
  /** Fast mode, when the provider has one. */
  fast: boolean;
}

/** OpenRequest starts a conversation with a provider. */
export interface OpenRequest extends Settings {
  dir: string;
  env: Env;
  /** Runs the agent as administrator (native Windows only), after a UAC prompt. */
  admin?: boolean;
  /** Provider-side session id. */
  sessionId: string;
  /** True when sessionId already exists on the provider side. */
  resume?: boolean;
  /**
   * When set, starts sessionId as a copy of that provider session, cut after the entry
   * resumeAt ("" = the whole conversation).
   */
  forkFrom?: string;
  resumeAt?: string;
  /** The id of the conversation's latest entry, carried over from earlier runs. */
  lastUuid?: string;
  /** The CLI's config directory for the account it runs as ("" = its default). */
  configDir?: string;
  /** Harness's own MCP servers (browser use), added to the user's. */
  mcpServers?: McpServerConfig[];
}

/** An MCP server Harness serves over HTTP on 127.0.0.1 for one session. */
export interface McpServerConfig {
  name: string;
  url: string;
  /** Its tools that only read, which run without asking. */
  readOnlyTools: string[];
}

/** Request is one user turn for providers that run a process per turn. */
export interface Request extends Settings {
  prompt: string;
  dir: string;
  env: Env;
  sessionId: string;
  /** Files saved on the host; providers decide how to pass them. */
  attachments: Attachment[];
  resume: boolean;
}

/** Attachment is a file the user attached to a turn. */
export interface Attachment {
  name: string;
  mimeType: string;
  /** Host path. */
  path: string;
  isImage: boolean;
}

/** Input is a user message sent to a conversation. */
export interface Input {
  /** A UUID; Claude Code keeps it as the message's id. */
  id: string;
  prompt: string;
  attachments?: Attachment[];
}

/** UnsupportedError is thrown for requests a provider can't handle. */
export class UnsupportedError extends Error {
  constructor() {
    super("not supported by this provider");
  }
}

/**
 * Conn is a conversation with a provider. Claude keeps one CLI process per conversation, so
 * it takes messages mid-turn and starts turns on its own (when a background task ends);
 * other providers run a process per turn behind the same interface.
 */
export interface Conn {
  /**
   * Streams everything the provider reports, across turns. It ends when the conversation
   * ends (the process exited or close was called). Read it once.
   */
  events(): AsyncIterable<Event>;
  /** Starts a turn, or steers the message into the running one. */
  send(input: Input): Promise<void>;
  /** Changes settings for the turns that follow (the running one too, where possible). */
  apply(s: Settings): Promise<void>;
  /** Stops the running turn. */
  interrupt(): Promise<void>;
  /** Answers a permission request (EventPermission). */
  respond(requestId: string, result: Record<string, unknown>): Promise<void>;
  /**
   * Sends a provider-specific request and waits for its reply (the reply's parsed JSON).
   * signal cancels the wait.
   */
  control(subtype: string, fields?: Record<string, unknown>, signal?: AbortSignal): Promise<unknown>;
  close(): void;
}

export const EventText = 0;
export const EventThinking = 1;
export const EventToolStart = 2;
export const EventToolEnd = 3;
export const EventError = 4;
/** Plan usage limits reported by the provider. */
export const EventUsage = 5;
/** Context window usage of the conversation so far. */
export const EventContext = 6;
/**
 * The agent took in a message sent with send (inputId says which; prevUuid is the
 * conversation entry before it, "" at the start).
 */
export const EventInputTaken = 7;
/** The provider reported fast mode's state (fastState, fastOffReason). */
export const EventFast = 8;
/**
 * The agent finished responding to everything it has taken in. lastUuid is the
 * conversation's latest entry.
 */
export const EventTurnEnd = 9;
/** The agent asks to use a tool (permission). */
export const EventPermission = 10;
/** A permission request was withdrawn (requestId). */
export const EventPermissionCancel = 11;
/** The background tasks running now (tasks). */
export const EventTasks = 12;
/** A background task ended (task). */
export const EventTaskDone = 13;
/** The conversation was compacted (text: "manual" | "auto"). */
export const EventCompact = 14;
/** The slash commands available (commands). */
export const EventCommands = 15;
/** The provider changed permission mode itself (mode). */
export const EventMode = 16;

export type EventKind = number;

/** Event is a normalized streaming event from a provider. Unset fields are zero values. */
export interface Event {
  kind: EventKind;
  text?: string;
  toolId?: string;
  toolName?: string;
  /** A one-line summary of the input; toolArgs the full input as JSON. */
  toolInput?: string;
  toolArgs?: string;
  toolOutput?: string;
  /** Images a tool returned. */
  images?: Image[];
  isError?: boolean;
  /** Set on tool calls a subagent made: the id of the Agent tool call running it. */
  parentId?: string;
  /** The agent type of an Agent tool call (e.g. "Explore"); "" for other tools. */
  subagent?: string;
  /** Set on an Agent tool's result when the CLI reports them. */
  agentStats?: AgentStats;
  /** Set for EventUsage. */
  usage?: Snapshot;
  /** EventContext: tokens currently in context, and the model's window (0 = not reported). */
  contextTokens?: number;
  contextWindow?: number;
  /** EventInputTaken */
  inputId?: string;
  /** EventInputTaken */
  prevUuid?: string;
  /** EventTurnEnd */
  lastUuid?: string;
  /** EventFast: "on" | "off" | "cooldown" */
  fastState?: string;
  /** EventFast: why fast mode is off, e.g. "extra_usage_disabled" */
  fastOffReason?: string;
  permission?: Permission;
  /** EventPermissionCancel */
  requestId?: string;
  tasks?: Task[];
  task?: Task;
  commands?: Command[];
  mode?: string;
}

/** emptyPermission is a Permission with every field at its zero value. */
export function emptyPermission(): Permission {
  return {
    requestId: "",
    toolName: "",
    toolId: "",
    input: "",
    title: "",
    description: "",
    reason: "",
    blockedPath: "",
    canAlways: false,
    alwaysLabel: "",
    agentId: "",
    feedback: false,
  };
}

/** isAgentTool reports whether a tool call starts a subagent (named Task in older CLIs). */
export function isAgentTool(name: string): boolean {
  return name === "Agent" || name === "Task";
}

/** Provider opens conversations. */
export interface Provider {
  info(): Info;
  /** Opens a conversation; aborting signal closes it. */
  open(req: OpenRequest, signal?: AbortSignal): Promise<Conn>;
}

/**
 * Account is a sign-in of an agent CLI kept apart from its default one, in a config directory
 * of its own.
 */
export interface Account {
  /** Unique; the provider's id is "<tool>@<id>". */
  id: string;
  tool: string;
  /** A name or email, "" when not known. */
  label: string;
  /** The CLI's config directory (a host path). */
  dir: string;
}

/** accountProviderId is the id of the provider that runs the account. */
export function accountProviderId(a: Pick<Account, "id" | "tool">): string {
  return a.tool + "@" + a.id;
}

/** configDirVar is the environment variable that points a CLI at its config directory. */
export function configDirVar(tool: string): string {
  switch (tool) {
    case "claude":
      return "CLAUDE_CONFIG_DIR";
    case "codex":
      return "CODEX_HOME";
    case "copilot":
      return "COPILOT_HOME";
  }
  return "";
}

/** setConfigDir points a CLI started for req at the account's config directory, if any. */
export function setConfigDir(cmd: Cmd, req: OpenRequest, tool: string): void {
  if (req.configDir) setEnv(cmd, req.env, configDirVar(tool), req.configDir, true);
}

/** AccountProvider runs a provider as one of its CLI's other accounts. */
class AccountProvider implements Provider {
  constructor(
    private base: Provider,
    private acct: Account,
    private no: number,
  ) {}

  info(): Info {
    return { ...this.base.info(), id: accountProviderId(this.acct), account: this.acct.label, accountNo: this.no };
  }

  open(req: OpenRequest, signal?: AbortSignal): Promise<Conn> {
    return this.base.open({ ...req, configDir: this.acct.dir }, signal);
  }
}

/** Labelled is a provider's default account, with its label and number. */
class Labelled implements Provider {
  constructor(
    private base: Provider,
    private label: string,
    private no: number,
  ) {}

  info(): Info {
    return { ...this.base.info(), account: this.label, accountNo: this.no };
  }

  open(req: OpenRequest, signal?: AbortSignal): Promise<Conn> {
    return this.base.open(req, signal);
  }
}

/** Registry holds providers in display order: each CLI's default account, then its others. */
export class Registry {
  private base: Provider[];
  private order: string[] = [];
  private byId = new Map<string, Provider>();

  constructor(...providers: Provider[]) {
    this.base = providers;
    this.setAccounts([], {});
  }

  /**
   * Replaces the accounts besides each CLI's default one. defaults labels the default
   * accounts by tool.
   */
  setAccounts(accounts: Account[] | null, defaults: Record<string, string> | null): void {
    const order: string[] = [];
    const byId = new Map<string, Provider>();
    for (const p of this.base) {
      const info = p.info();
      const mine = (accounts ?? []).filter((a) => a.tool === info.tool);
      const no = mine.length > 0 ? 1 : 0;
      order.push(info.id);
      byId.set(info.id, new Labelled(p, defaults?.[info.tool] ?? "", no));
      mine.forEach((a, i) => {
        order.push(accountProviderId(a));
        byId.set(accountProviderId(a), new AccountProvider(p, a, i + 2));
      });
    }
    this.order = order;
    this.byId = byId;
  }

  /** The provider with this id, undefined when there's none. */
  get(id: string): Provider | undefined {
    return this.byId.get(id);
  }

  default(): Provider {
    return this.byId.get(this.order[0]) as Provider;
  }

  infos(): Info[] {
    return this.order.map((id) => (this.byId.get(id) as Provider).info());
  }
}
