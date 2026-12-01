// Single entry point to the generated Wails bindings.
export {
  AgentService,
  ChatService,
  FileService,
  GitService,
  HotkeyService,
  ProjectService,
  SystemService,
  TerminalService,
  UsageService,
} from "@bindings/harness/internal/services";

export type {
  AgentAccount,
  AgentInstall,
  NewChatDefaults,
  SystemInfo,
  FileEntry,
  HotkeyInfo,
  PendingRequest,
  PermissionAnswer,
  RewindResult,
} from "@bindings/harness/internal/services/models";
export type { Command as SlashCommand, Task as BackgroundTask, Elicitation } from "@bindings/harness/internal/provider/models";
export type { Message, Part, Project, ProjectTree, Session } from "@bindings/harness/internal/store/models";
export type { Branch as GitBranch, File as GitFile, Status as GitStatus, Worktree } from "@bindings/harness/internal/gitx/models";
export type { Info as ProviderInfo, Option } from "@bindings/harness/internal/provider/models";

export { Browser, Dialogs, Events } from "@wailsio/runtime";
