// Chat types that cross to the UI (method results, arguments and event payloads). Types only.
import type { Command, Elicitation, Task } from "./provider";
import type { Part, Session } from "./store";

/**
 * A message sent while the agent was busy. It runs when the turn ends, or sooner when steered
 * into the running turn.
 */
export interface QueuedMessage {
  id: string;
  text: string;
  attachments: Part[];
  /** Steering: sent into the running turn, waiting for the agent to take it in. */
  steering: boolean;
  createdAt: number;
}

/** A session's queued messages, oldest first. */
export interface ChatQueue {
  sessionId: string;
  items: QueuedMessage[];
}

/** A file sent from the UI (base64, since the bridge is JSON). */
export interface AttachmentInput {
  name: string;
  mimeType: string;
  /** base64 */
  data: string;
}

/**
 * A tool call waiting for the user's permission, a question the agent asked
 * (AskUserQuestion), a plan waiting for approval (ExitPlanMode), or an MCP server asking for
 * input (elicitation set).
 */
export interface PendingRequest {
  id: string;
  sessionId: string;
  toolName: string;
  toolId: string;
  /** The tool's input as JSON. */
  input: string;
  title: string;
  description: string;
  reason: string;
  blockedPath: string;
  canAlways: boolean;
  alwaysLabel: string;
  /** True when a subagent asks. */
  fromSubagent: boolean;
  /** True when a denial can carry a message to the agent. */
  feedback: boolean;
  elicitation: Elicitation | null;
  createdAt: number;
}

/** A session's open requests, oldest first. */
export interface ChatPending {
  sessionId: string;
  items: PendingRequest[];
}

/** The user's answer to a PendingRequest. */
export interface PermissionAnswer {
  allow: boolean;
  /** Also allows calls like this from now on (the provider's suggested rules). */
  always: boolean;
  /** Tells the agent why it was denied, or what to do instead. */
  message: string;
  /** Stops the turn along with the denial. */
  interrupt: boolean;
  /** Answers to AskUserQuestion: question text -> chosen label(s), comma-separated. */
  answers: Record<string, string> | null;
  /** Mode to continue in after approving a plan (ExitPlanMode): "ask" | "edits" | "full". */
  mode: string;
  /**
   * What the user entered in an MCP server's form (elicitation). Allow sends it, a plain
   * denial declines, and interrupt cancels.
   */
  content: Record<string, unknown> | null;
}

/** The slash commands available in a session. */
export interface ChatCommands {
  sessionId: string;
  commands: Command[];
}

/** A session's running background tasks. */
export interface ChatTasks {
  sessionId: string;
  tasks: Task[];
}

/** What a rewind changed. */
export interface RewindResult {
  /** Text of the message rewound to, to edit and send again. */
  text: string;
  /** Files restored to how they were before the message (null when files weren't rewound). */
  filesChanged: string[] | null;
}

/** A chat forked from another. */
export interface ForkResult {
  session: Session;
  /** Text of the message forked at, to edit and send in the new chat. */
  text: string;
}
