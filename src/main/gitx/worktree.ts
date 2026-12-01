import fs from "node:fs";
import path from "node:path";
import type { Worktree } from "@shared/git";

export type { Worktree } from "@shared/git";

/**
 * Worktrees follow Claude Code's `--worktree` layout: <repo>/.claude/worktrees/<name>, on
 * branch worktree-<name>. Staying with that layout means worktrees made here and by the CLI
 * are the same thing.
 */
export const WorktreesDir = ".claude/worktrees";
export const BranchPrefix = "worktree-";
const worktreesPath = "/" + WorktreesDir + "/";

/** Thrown when worktrees are asked of a folder outside git. */
export const ErrNotRepo = new Error("not a git repository");

/** Parses `git worktree list --porcelain`, keeping the ones under .claude/worktrees. */
export function parseWorktrees(out: string): Worktree[] {
  const list: Worktree[] = [];
  for (const block of out.replaceAll("\r\n", "\n").split("\n\n")) {
    let name = "";
    let branch = "";
    let prunable = false;
    for (const line of block.split("\n")) {
      if (line.startsWith("worktree ")) {
        const p = line.slice("worktree ".length).replaceAll("\\", "/");
        const i = p.lastIndexOf(worktreesPath);
        if (i >= 0 && !p.slice(i + worktreesPath.length).includes("/")) name = p.slice(i + worktreesPath.length);
      } else if (line.startsWith("branch ")) {
        branch = line.slice("branch ".length);
        if (branch.startsWith("refs/heads/")) branch = branch.slice("refs/heads/".length);
      } else if (line.startsWith("prunable")) {
        prunable = true;
      }
    }
    if (name !== "" && !prunable) list.push({ name, branch });
  }
  return list;
}

/**
 * Adds the worktrees folder to the exclude file (rel, as `git rev-parse --git-path
 * info/exclude` printed it from rootDir), once. Best effort.
 */
export function addExclude(rootDir: string, rel: string): void {
  // An absolute path here is in git's own spelling (e.g. Linux inside WSL); leave it alone.
  if (rel === "" || path.isAbsolute(rel) || rel.startsWith("/")) return;
  const file = path.join(rootDir, ...rel.split("/"));
  const entry = "/" + WorktreesDir + "/";
  let data = "";
  try {
    data = fs.readFileSync(file, "utf8");
  } catch {
    // none yet
  }
  for (const line of data.split("\n")) {
    if (line.trim() === entry) return;
  }
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    let add = "";
    if (data.length > 0 && !data.endsWith("\n")) add += "\n";
    fs.appendFileSync(file, add + entry + "\n");
  } catch {
    // best effort
  }
}
