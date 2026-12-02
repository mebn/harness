// Single entry point to the backend (Electron's main process): bound services, events and
// the native calls the UI makes. The preload script exposes window.harness.
import type { HarnessBridge, HarnessEvent, OpenDialogOptions } from "@shared/ipc";
import type { AgentService as AgentServiceImpl } from "../../../src/main/services/agents";
import type { BrowserService as BrowserServiceImpl } from "../../../src/main/services/browser";
import type { ChatService as ChatServiceImpl } from "../../../src/main/services/chat";
import type { FileService as FileServiceImpl } from "../../../src/main/services/files";
import type { ForgeService as ForgeServiceImpl } from "../../../src/main/services/forge";
import type { GitService as GitServiceImpl } from "../../../src/main/services/git";
import type { HotkeyService as HotkeyServiceImpl } from "../../../src/main/services/hotkey";
import type { ProjectService as ProjectServiceImpl } from "../../../src/main/services/projects";
import type { SystemService as SystemServiceImpl } from "../../../src/main/services/system";
import type { TerminalService as TerminalServiceImpl } from "../../../src/main/services/terminal";
import type { UsageService as UsageServiceImpl } from "../../../src/main/services/usage";

declare global {
  interface Window {
    harness: HarnessBridge;
  }
}

const bridge = window.harness;

/** A bound service as the UI sees it: its exported (capitalized) methods, returning promises. */
type Remote<T> = {
  [K in keyof T as K extends `${Capitalize<string & K>}` ? K : never]: T[K] extends (...args: infer A) => infer R
    ? (...args: A) => Promise<Awaited<R>>
    : never;
};

function service<T>(name: string): Remote<T> {
  return new Proxy({} as Remote<T>, {
    get: (_t, method) => (...args: unknown[]) => bridge.call(name, String(method), args),
  });
}

export const AgentService = service<AgentServiceImpl>("AgentService");
export const BrowserService = service<BrowserServiceImpl>("BrowserService");
export const ChatService = service<ChatServiceImpl>("ChatService");
export const FileService = service<FileServiceImpl>("FileService");
export const ForgeService = service<ForgeServiceImpl>("ForgeService");
export const GitService = service<GitServiceImpl>("GitService");
export const HotkeyService = service<HotkeyServiceImpl>("HotkeyService");
export const ProjectService = service<ProjectServiceImpl>("ProjectService");
export const SystemService = service<SystemServiceImpl>("SystemService");
export const TerminalService = service<TerminalServiceImpl>("TerminalService");
export const UsageService = service<UsageServiceImpl>("UsageService");

/** Backend events, and events between windows (they reach every window and the backend). */
export const Events = {
  On<T = any>(name: string, cb: (e: HarnessEvent<T>) => void): () => void {
    return bridge.on(name, cb);
  },
  Emit(name: string, data?: unknown) {
    bridge.emit(name, data);
  },
};

/** This window's controls (frameless windows draw their own). */
export const Window = {
  Minimise: () => bridge.window("minimise"),
  ToggleMaximise: () => bridge.window("toggle-maximise"),
  Close: () => bridge.window("close"),
  /** The app's theme, for the window's native parts (the macOS vibrancy behind the backdrop). */
  SetTheme: (pref: "light" | "dark" | "system") => bridge.window(`theme-${pref}`),
};

export const Browser = {
  /** Opens a link in the system browser. */
  openUrl: (url: string) => bridge.openUrl(url),
};

export const Dialogs = {
  /** The paths picked, or [] when cancelled. */
  open: (options: OpenDialogOptions) => bridge.openDialog(options),
};

export type { Message, MessageHit, Part, Project, ProjectTree, Session } from "@shared/store";
export type { AgentAccount, AgentInstall, NewChatDefaults } from "@shared/agents";
export type {
  AttachmentInput,
  ChatPending,
  ChatQueue,
  ChatTasks,
  PendingRequest,
  PermissionAnswer,
  QueuedMessage,
  RewindResult,
} from "@shared/chat";
export type {
  ForgeAccount,
  ForgeBoard,
  ForgeBoardColumn,
  ForgeComment,
  ForgeDetail,
  ForgeItem,
  ForgeKind,
  ForgeLabel,
  ForgeQuery,
  ForgeRef,
  ForgeScope,
  ForgeTodo,
  ForgeUser,
  WorkspaceRepo,
} from "@shared/forge";
export type { FileEntry, SearchOptions, SearchResult } from "@shared/files";
export type { Branch as GitBranch, File as GitFile, Status as GitStatus, Worktree } from "@shared/git";
export type { HotkeyInfo } from "@shared/hotkey";
export type {
  Command as SlashCommand,
  Elicitation,
  Info as ProviderInfo,
  Option,
  Task as BackgroundTask,
} from "@shared/provider";
export type { SystemInfo } from "@shared/system";
export type { Snapshot as UsageSnapshot, Window as UsageWindow } from "@shared/usage";
