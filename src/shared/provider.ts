// Provider types that cross to the UI (or ride along in events). Types only.

/** Option is a selectable value (model, effort level, permission mode). */
export interface Option {
  id: string;
  label: string;
}

/** Info describes a provider and the choices it supports. */
export interface Info {
  id: string;
  /**
   * The agent CLI behind it ("claude", "codex", "copilot"); several accounts of one CLI are
   * separate providers with the same tool.
   */
  tool: string;
  name: string;
  /** The account it signs in as (a name or email), "" when not known. */
  account: string;
  /**
   * Numbers the CLI's accounts from 1 (the CLI's own sign-in) when it has more than one;
   * 0 otherwise.
   */
  accountNo: number;
  available: boolean;
  models: Option[];
  efforts: Option[];
  modes: Option[];
  defaultModel: string;
  defaultEffort: string;
  /**
   * True when messages can be sent into a running turn; otherwise steering interrupts the
   * turn and sends the message as a new one.
   */
  steer: boolean;
  /** True when the provider has a fast mode. */
  fast: boolean;
  /**
   * True when the provider asks before using tools, takes slash commands, and can rewind and
   * fork conversations.
   */
  interactive: boolean;
}

/**
 * Permission is a request to use a tool, or (with elicitation set) a request for input from
 * an MCP server.
 */
export interface Permission {
  requestId: string;
  toolName: string;
  toolId: string;
  /** The tool's input as JSON. */
  input: string;
  title: string;
  description: string;
  /** Why the provider asks (e.g. a safety check). */
  reason: string;
  blockedPath: string;
  /**
   * Rules that would allow this call from now on (a parsed JSON array; undefined when none).
   * Main-process only; the UI doesn't use it.
   */
  suggestions?: unknown;
  /** True when "allow always" may be offered. */
  canAlways: boolean;
  /** Describes what "allow always" would allow. */
  alwaysLabel: string;
  agentId: string;
  /** True when a denial can carry a message telling the agent what to do instead. */
  feedback: boolean;
  /**
   * Set when an MCP server asks the user for input instead of a tool asking to run. The
   * answer is {action: "accept"|"decline"|"cancel", content}.
   */
  elicitation?: Elicitation;
}

/** Elicitation is an MCP server's request for input: a form (schema) or a URL to visit. */
export interface Elicitation {
  server: string;
  message: string;
  /** "form" | "url" */
  mode: string;
  url: string;
  /** The JSON Schema of the requested object (form mode), as JSON. */
  schema: string;
  /** schema's top-level properties in the order the server gave them (null when unknown). */
  order: string[] | null;
}

/** Task is a background task (a shell command, subagent or monitor). */
export interface Task {
  id: string;
  type: string;
  description: string;
  toolId: string;
  /** Set when it ended (EventTaskDone): "completed" | "failed" | "stopped". */
  status: string;
  summary: string;
}

/** Command is a slash command. */
export interface Command {
  name: string;
  description: string;
  argumentHint: string;
  aliases: string[] | null;
  builtin: boolean;
}

/** AgentStats summarizes a finished subagent run. */
export interface AgentStats {
  toolUses: number;
  tokens: number;
  durationMs: number;
}

/** Image is an image a tool returned. */
export interface Image {
  mimeType: string;
  data: Uint8Array;
}
