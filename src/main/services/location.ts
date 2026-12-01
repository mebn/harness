import fs from "node:fs";
import path from "node:path";
import type { Project } from "@shared/store";
import { Repo } from "../gitx/gitx";
import { ErrNotRepo, WorktreesDir } from "../gitx/worktree";
import { EnvNative, envForPath, isWindows, normalize, type Env } from "../platform";
import type { Store } from "../store/store";

/** Matches worktree names: one path segment, as Claude Code allows. */
export const validWorktree = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/** Caches each project folder's path inside its repository ("" at the root). */
const prefixes = new Map<string, string>(); // project path -> prefix

/** Where a project's tools run: its folder, or the same folder in a worktree. */
export interface location {
  dir: string;
  env: Env;
  /** Agents run as administrator (the workspace's Run as administrator, Windows folders). */
  admin: boolean;
}

/** Reports whether a workspace's agents run as administrator. */
export function runsAsAdmin(proj: Project): boolean {
  return proj.runAsAdmin && isWindows() && normalize(envForPath(proj.path)) === EnvNative;
}

/** Returns the repository root (as a host path) and the project's prefix inside it. */
export async function repoRoot(proj: Project): Promise<{ root: string; prefix: string }> {
  const env = envForPath(proj.path);
  let prefix = prefixes.get(proj.path);
  if (prefix === undefined) {
    try {
      prefix = await new Repo(proj.path, env).prefix();
    } catch (err) {
      if (err instanceof Error && err.message.includes("not a git repository")) throw ErrNotRepo;
      throw err;
    }
    prefixes.set(proj.path, prefix);
  }
  let root = cleanPath(proj.path);
  for (const seg of prefix.replace(/^\/+|\/+$/g, "").split("/")) {
    if (seg !== "") root = path.dirname(root);
  }
  return { root, prefix };
}

/** The host path of a worktree's checkout. */
export function worktreeRoot(repo: string, name: string): string {
  return path.join(repo, ...WorktreesDir.split("/"), name);
}

/**
 * Resolves a project, or one of its worktrees when worktree is set, to a folder. In a
 * worktree the folder is the project's own subfolder, if the project is one.
 */
export async function locate(s: Store, projectId: string, worktree: string): Promise<location> {
  const proj = s.project(projectId);
  const env = envForPath(proj.path);
  const admin = runsAsAdmin(proj);
  if (worktree === "") return { dir: proj.path, env, admin };
  if (!validWorktree.test(worktree)) throw new Error("invalid worktree name");
  const { root, prefix } = await repoRoot(proj);
  const dir = path.join(worktreeRoot(root, worktree), ...prefix.split("/").filter(Boolean));
  try {
    fs.statSync(dir);
  } catch {
    throw new Error("worktree not found: " + worktree);
  }
  return { dir, env, admin };
}

/** Normalized, without a trailing separator (except at the root). */
function cleanPath(p: string): string {
  const n = path.normalize(p);
  const root = path.parse(n).root;
  return n.length > root.length ? n.replace(/[\\/]+$/, "") : n;
}
