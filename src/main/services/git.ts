import { Repo, type Branch, type File, type Status, type Worktree } from "../gitx";
import { envForPath } from "../platform";
import type { Store } from "../store/store";
import { locate, repoRoot, validWorktree } from "./location";

/**
 * Exposes working-tree changes, commit and push for a project or one of its worktrees
 * (worktree "" is the project's own checkout), and lists and creates worktrees.
 */
export class GitService {
  constructor(private store: Store) {}

  private async repo(projectID: string, worktree: string): Promise<Repo> {
    const loc = await locate(this.store, projectID, worktree);
    return new Repo(loc.dir, loc.env);
  }

  async Status(projectID: string, worktree: string): Promise<Status> {
    return (await this.repo(projectID, worktree)).status();
  }

  async Diff(projectID: string, worktree: string, file: File): Promise<string> {
    return (await this.repo(projectID, worktree)).diff(undefined, file);
  }

  /** Commits the staged changes, or every change when nothing is staged. */
  async Commit(projectID: string, worktree: string, message: string): Promise<void> {
    await (await this.repo(projectID, worktree)).commit(undefined, message);
  }

  /** Adds paths to the index; no paths stages every change. */
  async Stage(projectID: string, worktree: string, paths: string[] | null): Promise<void> {
    await (await this.repo(projectID, worktree)).stage(undefined, paths ?? []);
  }

  /** Takes paths out of the index, keeping their edits; no paths unstages everything. */
  async Unstage(projectID: string, worktree: string, paths: string[] | null): Promise<void> {
    await (await this.repo(projectID, worktree)).unstage(undefined, paths ?? []);
  }

  /** Throws away the unstaged changes of files (untracked files are deleted). */
  async Discard(projectID: string, worktree: string, files: File[] | null): Promise<void> {
    await (await this.repo(projectID, worktree)).discard(undefined, files ?? []);
  }

  async Push(projectID: string, worktree: string): Promise<void> {
    const r = await this.repo(projectID, worktree);
    const st = await r.status();
    await r.push(undefined, st.upstream !== "");
  }

  /** Lists local branches of the project's checkout or a worktree, current first. */
  async Branches(projectID: string, worktree: string): Promise<Branch[]> {
    return (await this.repo(projectID, worktree)).branches();
  }

  /** Checks out an existing branch in the project's checkout or a worktree. */
  async SwitchBranch(projectID: string, worktree: string, branch: string): Promise<void> {
    await (await this.repo(projectID, worktree)).switch(undefined, branch);
  }

  /** Makes a branch from the current commit and switches to it. */
  async CreateBranch(projectID: string, worktree: string, branch: string): Promise<void> {
    await (await this.repo(projectID, worktree)).createBranch(undefined, branch.trim());
  }

  /** Lists the project's Claude Code worktrees (none outside a git repository). */
  async Worktrees(projectID: string): Promise<Worktree[]> {
    const proj = this.store.project(projectID);
    try {
      return await new Repo(proj.path, envForPath(proj.path)).worktrees();
    } catch (e) {
      if (e instanceof Error && e.message.includes("not a git repository")) return [];
      throw e;
    }
  }

  /** Adds a worktree named name, as `claude --worktree <name>` would. */
  async CreateWorktree(projectID: string, name: string): Promise<Worktree> {
    name = name.trim();
    if (!validWorktree.test(name)) throw new Error("use letters, digits, '.', '_' or '-' (no spaces)");
    const proj = this.store.project(projectID);
    const { root } = await repoRoot(proj);
    const existing = await this.Worktrees(projectID);
    if (existing.some((w) => w.name === name)) throw new Error("a worktree named " + name + " already exists");
    return new Repo(root, envForPath(proj.path)).addWorktree(undefined, root, name);
  }
}
