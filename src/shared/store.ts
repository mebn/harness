// Wire types of the store: what the database holds and the UI receives. Types only.

/** A folder on disk that sessions run in. */
export interface Project {
  id: string;
  name: string;
  path: string;
  /** "native" | "wsl", inferred from path. */
  env: string;
  expanded: boolean;
  /**
   * Runs the workspace's chats and new terminals as administrator (Windows folders). Stored
   * in the admin_terminals column, its name from when it was terminals only.
   */
  runAsAdmin: boolean;
  createdAt: number;
}

/** One agent conversation inside a project. */
export interface Session {
  id: string;
  projectId: string;
  title: string;
  provider: string;
  model: string;
  effort: string;
  mode: string;
  /**
   * The Claude Code worktree the session runs in ("" = the project's own folder). Fixed once
   * the session has started, since the CLI keeps sessions per folder.
   */
  worktree: string;
  /** What the latest turn ran with ("" before the first). */
  turnProvider: string;
  turnModel: string;
  /** Fast mode asked for (Claude). */
  fast: boolean;
  /** What the CLI last reported: "on" / "off" / "cooldown", and why it is off. */
  fastState: string;
  fastOffReason: string;
  /** The id the provider CLI uses to resume context. */
  providerSessionId: string;
  /** Outcome of the latest turn: "done" | "waiting" | "error" | "". */
  lastStatus: string;
  /** True once the provider has created its session (resume instead of create). */
  started: boolean;
  /** How much of the model's context the latest turn used (0 if unknown). */
  contextTokens: number;
  /** The model's context size as last reported (0 if unknown). */
  contextWindow: number;
  /**
   * When set, the next turn starts providerSessionId as a copy of that provider session, cut
   * after the entry resumeAt (a rewind or fork not yet started).
   */
  forkFrom: string;
  resumeAt: string;
  /** The provider conversation's latest entry. */
  lastUuid: string;
  createdAt: number;
  updatedAt: number;
}

/** A project with its sessions, used to render the sidebar. */
export interface ProjectTree {
  project: Project;
  sessions: Session[];
}

/**
 * One block of a message: text or a tool call. Empty fields are left out, so treat a
 * missing field as "", 0 or false.
 */
export interface Part {
  /** "text" | "thinking" | "tool" | "error" | "attachment" */
  type: string;
  text?: string;
  toolId?: string;
  toolName?: string;
  toolInput?: string;
  toolOutput?: string;
  isError?: boolean;
  done?: boolean;
  /** Set on tool calls made by a subagent: the toolId of its Agent call. */
  parentId?: string;
  /** An Agent call's agent type ("Explore", "general-purpose", ...). */
  subagent?: string;
  /** When a tool call started and finished (ms), to time subagents. */
  startedAt?: number;
  endedAt?: number;
  /** A finished subagent's totals, when the CLI reported them. */
  agentToolUses?: number;
  agentTokens?: number;
  /** The tool's full input as JSON (for rich display). */
  toolArgs?: string;
  /** URLs of images a tool returned. */
  images?: string[];
  /** Attachment fields (type "attachment"). */
  fileName?: string;
  filePath?: string;
  mimeType?: string;
  url?: string;
}

/** A chat message shown in a session. */
export interface Message {
  id: string;
  sessionId: string;
  /** "user" | "assistant" | "event" (shown in the chat only, e.g. a model switch) */
  role: string;
  parts: Part[];
  createdAt: number;
  /**
   * Set on user messages the provider took in: the message's id in the provider's
   * conversation, and the entry before it (where a rewind to this message cuts; "" when it
   * opened the conversation).
   */
  cliUuid?: string;
  prevUuid?: string;
}

/** A message whose text matched a search. */
export interface MessageHit {
  sessionId: string;
  messageId: string;
  role: string;
  snippet: string;
  createdAt: number;
}
