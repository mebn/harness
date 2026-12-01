// Event names and payloads the backend sends to the windows. Types only.

export const EventChatMessage = "chat:message";
export const EventChatStatus = "chat:status";
export const EventChatQueue = "chat:queue";
/** Permission requests waiting for an answer. */
export const EventChatPending = "chat:pending";
/** Background tasks running. */
export const EventChatTasks = "chat:tasks";
/** Slash commands available. */
export const EventChatCommands = "chat:commands";
/** A chat's messages changed wholesale (rewind). */
export const EventChatReload = "chat:reload";
export const EventSessionUpdated = "session:updated";
/**
 * Workspaces or chats were added, removed or renamed: every window reloads its list, so the
 * main window and the quick chat stay in step.
 */
export const EventTreeChanged = "tree:changed";
export const EventTermData = "term:data";
export const EventTermExit = "term:exit";
export const EventUsageUpdated = "usage:updated";

/** Whether a session's agent is running. */
export interface ChatStatus {
  sessionId: string;
  running: boolean;
}

/** A chunk of terminal output (base64 to keep raw bytes intact). */
export interface TermData {
  id: string;
  data: string;
}

/** A terminal process ended. */
export interface TermExit {
  id: string;
}

/** An agent wants a browser tab in its group's panel: show one (or a new one, fresh) at url. */
export const EventBrowserOpen = "browser:open";
/** An agent switched to one of its browser tabs: show it. */
export const EventBrowserShow = "browser:show";
/** An agent closed one of its browser tabs. */
export const EventBrowserClose = "browser:close";
/** An agent used a browser tab (tool is the tool's name), for the tab to show it. */
export const EventBrowserActivity = "browser:activity";

export interface BrowserOpen {
  sessionId: string;
  url: string;
  /** A new tab, even when the group has one. */
  fresh: boolean;
}

export interface BrowserTabRef {
  sessionId: string;
  tabId: string;
}

export interface BrowserActivity {
  tabId: string;
  tool: string;
}
