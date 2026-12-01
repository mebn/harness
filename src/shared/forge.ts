// Wire types of GitHub and GitLab accounts, issues, merge requests, boards and todos. Types only.

export type ForgeKind = "github" | "gitlab";

/** A connected account; its token stays in the main process. */
export interface ForgeAccount {
  id: string;
  kind: ForgeKind;
  /** github.com, gitlab.com or a self-hosted server's host name. */
  host: string;
  login: string;
  name: string;
  avatarUrl: string;
}

export interface ForgeLabel {
  name: string;
  /** "#rrggbb", or "" when the forge gives none. */
  color: string;
}

export interface ForgeUser {
  login: string;
  avatarUrl: string;
}

/** Points at one issue or merge request. */
export interface ForgeRef {
  accountId: string;
  /** "owner/name" (GitHub) or the project's full path (GitLab). */
  repo: string;
  /** The issue's or merge request's number in its repository (GitLab's iid). */
  number: number;
  type: "issue" | "mr";
}

/** An issue or a merge (pull) request, as lists show it. */
export interface ForgeItem extends ForgeRef {
  kind: ForgeKind;
  title: string;
  state: "open" | "closed" | "merged";
  draft: boolean;
  author: ForgeUser;
  assignees: ForgeUser[];
  labels: ForgeLabel[];
  comments: number;
  url: string;
  createdAt: number;
  updatedAt: number;
  /** Merge requests: the branch merged and the branch merged into. */
  sourceBranch?: string;
  targetBranch?: string;
}

export interface ForgeComment {
  id: string;
  author: ForgeUser;
  body: string;
  createdAt: number;
}

/** An issue or merge request with its description and discussion. */
export interface ForgeDetail extends ForgeItem {
  body: string;
  discussion: ForgeComment[];
}

/** Whose items a list shows: a repository's, or yours across an account's repositories. */
export type ForgeScope = "repo" | "assigned" | "created" | "review";

export interface ForgeQuery {
  /** Every account when unset (not for scope "repo"). */
  accountId?: string;
  scope: ForgeScope;
  /** Scope "repo": the repository. */
  repo?: string;
  type: "issue" | "mr";
  state: "open" | "closed" | "all";
  search?: string;
}

/** A list's items, plus the accounts it could not reach. */
export interface ForgeList<T> {
  items: T[];
  errors: string[];
}

export interface ForgeBoardColumn {
  name: string;
  color: string;
  items: ForgeItem[];
}

export interface ForgeBoard {
  id: string;
  name: string;
  columns: ForgeBoardColumn[];
}

/** Something waiting on you: a review request, an assignment, a mention… */
export interface ForgeTodo {
  id: string;
  accountId: string;
  kind: ForgeKind;
  /** Why it is here, in words ("Review requested", "Mentioned"…). */
  reason: string;
  title: string;
  repo: string;
  url: string;
  updatedAt: number;
  /** Set when it is an issue or merge request that can be opened in a tab. */
  ref?: ForgeRef;
}

/** The repository a workspace's git remote points at, and the account that can read it. */
export interface WorkspaceRepo {
  host: string;
  repo: string;
  /** "" when no connected account is for that host. */
  accountId: string;
  kind?: ForgeKind;
}
