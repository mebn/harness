// Names used throughout the app (UI and code):
//   Workspace  a project folder, top level of the sidebar.
//   Group      an entry under its workspace in the sidebar: one chat, always shown in the
//              middle, and the tabs of the panel on the right.
//   Tab        one view in the right panel: terminal, browser, changes, files, a file or a
//              subagent.

/** What the panel's new-tab choices offer, in the order of their numbers (1–4). */
export type PanelKind = "terminal" | "browser" | "changes" | "files";
export const PANEL_KINDS: PanelKind[] = ["terminal", "browser", "changes", "files"];

/**
 * A tab: one of the panel kinds, "file": one file from the workspace, opened from search, or
 * "agent": a chat's subagent, opened from the chat.
 */
export type TabKind = PanelKind | "file" | "agent";

/** Text-size settings: the chat and each kind of panel tab have their own. */
export type ContentKind = "chat" | PanelKind;

/** Which text-size setting a tab follows: a file tab reads like the file explorer, a subagent like the chat. */
export function sizeKind(kind: TabKind): ContentKind {
  if (kind === "agent") return "chat";
  return kind === "file" ? "files" : kind;
}

export type Tab = {
  id: string;
  kind: TabKind;
  /** agent: the chat the subagent runs in. */
  sessionId?: string;
  /** agent: the id of the Agent tool call running the subagent. */
  agentId?: string;
  /** agent: its type and task, as the tab's name. */
  title?: string;
  /** browser: last visited address. */
  url?: string;
  /** terminal: runs as administrator (Windows). */
  admin?: boolean;
  /** terminal: bumped to restart the shell. */
  restarts?: number;
  /** file: path relative to the workspace (or worktree) folder. */
  path?: string;
  /** file: line to scroll to (1-based). */
  line?: number;
  /** file: bumped to scroll to `line` again when the same line is opened twice. */
  reveals?: number;
};

export function uid(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}

/** Every text-size setting, in the order Settings lists them. */
export const CONTENT_KINDS: ContentKind[] = ["chat", ...PANEL_KINDS];
