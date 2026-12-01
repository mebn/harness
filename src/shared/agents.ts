// Wire types of the agent CLIs, their accounts and the new-chat defaults. Types only.

/** One agent CLI in one place it can run: natively or in WSL. */
export interface AgentInstall {
  tool: string;
  name: string;
  /** "native" | "wsl" */
  env: string;
  /** Where it runs: "Windows", "macOS", "Linux" or "WSL (Ubuntu)". */
  place: string;
  installed: boolean;
  path: string;
  version: string;
  /** A newer version the CLI reported, when it says so. */
  latest: string;
  /** "yes", "no" or "" (unknown); account describes how or as whom. */
  signedIn: string;
  account: string;
  error: string;
}

/**
 * One account of an agent CLI: the CLI's own sign-in (id "") or another one Harness keeps in
 * a config directory of its own. Each is a provider chats can pick.
 */
export interface AgentAccount {
  id: string;
  /** The provider id chats use. */
  provider: string;
  tool: string;
  /** Numbers the CLI's accounts from 1 (its own sign-in). */
  no: number;
  /** Given in Settings. */
  name: string;
  /** As whom it's signed in (an email or user name), when known. */
  email: string;
  /** "yes", "no" or "" (unknown). */
  signedIn: string;
  /** Its config directory; "" for the CLI's default. */
  dir: string;
}

/** What new chats start with. An empty provider means "like the last chat". */
export interface NewChatDefaults {
  provider: string;
  model: string;
  effort: string;
}
