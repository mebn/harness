// Wire types of git changes, branches and worktrees. Types only.

/**
 * One changed path, either in the index (staged) or in the working tree. A path with both
 * staged and unstaged edits appears twice, once each way.
 */
export interface File {
  path: string;
  oldPath?: string;
  /** "M" modified, "A" added, "D" deleted, "R" renamed, "?" untracked, "!" conflicted */
  status: string;
  staged: boolean;
  added: number;
  removed: number;
  binary: boolean;
}

/** Summarizes the repository state. */
export interface Status {
  isRepo: boolean;
  branch: string;
  upstream: string;
  ahead: number;
  behind: number;
  files: File[];
}

/** A local branch. */
export interface Branch {
  name: string;
  current: boolean;
  /**
   * The folder of another checkout that has this branch out; git won't switch to it here
   * while that lasts. "" when free (or checked out right here).
   */
  worktree: string;
  /** Last commit, unix ms. */
  updatedAt: number;
}

/** One of the repository's Claude Code worktrees. */
export interface Worktree {
  name: string;
  branch: string;
}
