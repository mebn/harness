// Names used throughout the app (UI and code):
//   Workspace  a project folder, top level of the sidebar.
//   Group      an entry under its workspace in the sidebar: one chat, always shown in the
//              middle, and the tabs of the panel on the right.
//   Tab        one view in the right panel: terminal, browser, changes, files, a file, a
//              subagent, or GitHub/GitLab issues, boards, merge requests, todos or one issue.

import type { ForgeRef } from "@/lib/backend";

/** Workspace tools in the panel; each has its own text-size setting. */
export type ToolKind = "terminal" | "browser" | "changes" | "files";
/** GitHub/GitLab views: also full-window views opened from the sidebar. */
export type ForgeKind = "issues" | "boards" | "mrs" | "todo";
export const FORGE_KINDS: ForgeKind[] = ["issues", "boards", "mrs", "todo"];

/** What the panel's new-tab choices offer, in the order of their numbers (1–8). */
export type PanelKind = ToolKind | ForgeKind;
export const PANEL_KINDS: PanelKind[] = ["terminal", "browser", "changes", "files", ...FORGE_KINDS];

/**
 * A tab: one of the panel kinds, "file": one file from the workspace, opened from search,
 * "agent": a chat's subagent, opened from the chat, or "item": one issue or merge request.
 */
export type TabKind = PanelKind | "file" | "agent" | "item";

/** Text-size settings: the chat and each workspace tool have their own. */
export type ContentKind = "chat" | ToolKind;

/**
 * Which text-size setting a tab follows: a subagent reads like the chat; a file, and the
 * GitHub/GitLab views, like the file explorer.
 */
export function sizeKind(kind: TabKind): ContentKind {
  if (kind === "agent") return "chat";
  if (kind === "terminal" || kind === "browser" || kind === "changes") return kind;
  return "files";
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
  /** item: the issue or merge request shown. */
  ref?: ForgeRef;
};

export function uid(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}

/** Every text-size setting, in the order Settings lists them. */
export const CONTENT_KINDS: ContentKind[] = ["chat", "terminal", "browser", "changes", "files"];
