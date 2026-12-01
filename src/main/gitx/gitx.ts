// Package gitx reads working-tree changes and commits/pushes using the git CLI.
// The CLI (rather than a git library) matches the user's config, hooks and credentials.
import fs from "node:fs/promises";
import path from "node:path";
import type { Branch, File, Status, Worktree } from "@shared/git";
import { directCommand, environ, run as runCmd, timeoutSignal, type Env } from "../platform";
import { branchFormat, parseBranches, validBranch } from "./branch";
import { addExclude, BranchPrefix, parseWorktrees, WorktreesDir } from "./worktree";

export type { File, Status } from "@shared/git";

export const readTimeout = 15_000;
export const writeTimeout = 2 * 60_000;
const maxDiffBytes = 512 * 1024;

/** What git printed, and why it failed if it did. */
interface GitResult {
  out: Buffer;
  err?: Error;
}

/** Runs git in a working directory, natively or inside WSL. */
export class Repo {
  dir: string;
  env: Env;

  /** new Repo(dir, env), or new Repo({ dir, env }). */
  constructor(dir: string | { dir: string; env: Env }, env?: Env) {
    if (typeof dir === "string") {
      this.dir = dir;
      this.env = env ?? "native";
    } else {
      this.dir = dir.dir;
      this.env = dir.env;
    }
  }

  /** Runs git with args; stderr (trimmed) becomes the error message when git fails. */
  async run(signal: AbortSignal | undefined, timeout: number, ...args: string[]): Promise<GitResult> {
    const cmd = directCommand(timeoutSignal(timeout, signal), this.env, this.dir, "git", "-c", "core.quotepath=off", ...args);
    cmd.env = [...environ(), "GIT_TERMINAL_PROMPT=0", "LC_ALL=C"];
    const res = await runCmd(cmd);
    if (res.error) {
      if (res.code !== null) {
        const msg = res.stderr.toString().trim();
        if (msg !== "") return { out: res.stdout, err: new Error(msg) };
      }
      return { out: res.stdout, err: res.error };
    }
    return { out: res.stdout };
  }

  /** Like run, but throws on failure and returns the output as text. */
  async text(signal: AbortSignal | undefined, timeout: number, ...args: string[]): Promise<string> {
    const r = await this.run(signal, timeout, ...args);
    if (r.err) throw r.err;
    return r.out.toString();
  }

  async status(signal?: AbortSignal): Promise<Status> {
    const st: Status = { isRepo: false, branch: "", upstream: "", ahead: 0, behind: 0, files: [] };
    const r = await this.run(signal, readTimeout, "status", "--porcelain=v1", "--branch", "-z", "--untracked-files=all");
    if (r.err) {
      if (r.err.message.includes("not a git repository")) return st;
      throw r.err;
    }
    st.isRepo = true;
    const files = parseStatus(r.out.toString(), st);

    // Git reports paths from the repo root; the workspace may be a subfolder of it.
    const prefix = (await this.run(signal, readTimeout, "rev-parse", "--show-prefix")).out.toString().trim();

    const { staged, unstaged } = await this.numstat(signal);
    const kept: File[] = [];
    for (const f of files) {
      const counts = f.staged ? staged : unstaged;
      const c = counts.get(f.path);
      if (!f.path.startsWith(prefix)) continue; // outside this workspace
      f.path = trimPrefix(f.path, prefix);
      if (f.oldPath !== undefined) f.oldPath = trimPrefix(f.oldPath, prefix);
      if (c) {
        f.added = c.added;
        f.removed = c.removed;
        f.binary = c.binary;
      } else if (f.status === "?") {
        const n = await this.countLines(f.path);
        f.added = n.lines;
        f.binary = n.binary;
      }
      kept.push(f);
    }
    kept.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    st.files = kept;
    return st;
  }

  /**
   * Line counts of staged changes (index vs HEAD) and unstaged ones (working tree vs index).
   */
  private async numstat(signal: AbortSignal | undefined): Promise<{ staged: Map<string, Count>; unstaged: Map<string, Count> }> {
    const staged = new Map<string, Count>();
    const unstaged = new Map<string, Count>();
    const [a, b] = await Promise.all([
      this.run(signal, readTimeout, "diff", "--cached", "--numstat", "-z", "-M"),
      this.run(signal, readTimeout, "diff", "--numstat", "-z"),
    ]);
    parseNumstat(a.out.toString(), staged);
    parseNumstat(b.out.toString(), unstaged);
    return { staged, unstaged };
  }

  /** Counts lines of an untracked file (read from the Windows-side path). */
  private async countLines(rel: string): Promise<{ lines: number; binary: boolean }> {
    let data: Buffer;
    try {
      data = await fs.readFile(path.join(this.dir, ...rel.split("/")));
    } catch {
      return { lines: 0, binary: false };
    }
    if (data.length > maxDiffBytes) return { lines: 0, binary: false };
    if (data.indexOf(0) >= 0) return { lines: 0, binary: true };
    let n = 0;
    for (const byte of data) if (byte === 0x0a) n++;
    if (data.length > 0 && data[data.length - 1] !== 0x0a) n++;
    return { lines: n, binary: false };
  }

  /**
   * A unified diff of one entry: staged ones against HEAD, unstaged ones against the index
   * (untracked files show as all-added).
   */
  async diff(signal: AbortSignal | undefined, f: File): Promise<string> {
    if (f.status === "?") {
      const data = await fs.readFile(path.join(this.dir, ...f.path.split("/")));
      if (data.length > maxDiffBytes || data.indexOf(0) >= 0) throw new Error("file too large or binary");
      let text = data.toString();
      if (text.endsWith("\n")) text = text.slice(0, -1);
      const lines = text.split("\n");
      let sb = `@@ -0,0 +1,${lines.length} @@\n`;
      for (const l of lines) sb += "+" + l + "\n";
      return sb;
    }
    const args = ["diff"];
    if (f.staged) args.push("--cached", "-M");
    args.push("--");
    if (f.oldPath) args.push(f.oldPath);
    const r = await this.run(signal, readTimeout, ...args, f.path);
    let out = r.out;
    if (out.length > maxDiffBytes) out = Buffer.concat([out.subarray(0, maxDiffBytes), Buffer.from("\n… (truncated)")]);
    if (r.err) throw r.err;
    return out.toString();
  }

  /** Commits what is staged; with nothing staged it stages every change first. */
  async commit(signal: AbortSignal | undefined, message: string): Promise<void> {
    if (message.trim() === "") throw new Error("commit message is required");
    if (!(await this.run(signal, readTimeout, "diff", "--cached", "--quiet")).err) {
      // Exit 0 means nothing is staged.
      await this.text(signal, writeTimeout, "add", "-A");
    }
    await this.text(signal, writeTimeout, "commit", "-m", message);
  }

  /** Adds paths (new, modified or deleted) to the index. */
  async stage(signal: AbortSignal | undefined, paths: string[]): Promise<void> {
    await this.text(signal, writeTimeout, "add", "-A", ...pathspec(paths));
  }

  /** Moves staged changes of paths back to the working tree, keeping the edits. */
  async unstage(signal: AbortSignal | undefined, paths: string[]): Promise<void> {
    if ((await this.run(signal, readTimeout, "rev-parse", "--verify", "-q", "HEAD")).err) {
      // No commits yet: there is no HEAD to restore from, so drop paths from the index.
      await this.text(signal, writeTimeout, "rm", "-r", "-q", "--cached", "--ignore-unmatch", ...pathspec(paths));
      return;
    }
    await this.text(signal, writeTimeout, "restore", "--staged", ...pathspec(paths));
  }

  /**
   * Throws away unstaged changes: tracked files go back to their staged (or committed)
   * content and untracked files are deleted. Staged changes are kept.
   */
  async discard(signal: AbortSignal | undefined, files: File[]): Promise<void> {
    const tracked: string[] = [];
    const untracked: string[] = [];
    for (const f of files) {
      if (f.staged) continue;
      if (f.status === "?") untracked.push(f.path);
      else tracked.push(f.path);
    }
    if (tracked.length > 0) await this.text(signal, writeTimeout, "restore", ...pathspec(tracked));
    if (untracked.length > 0) await this.text(signal, writeTimeout, "clean", "-f", "-q", ...pathspec(untracked));
  }

  /** Pushes the current branch, setting the upstream on first push. */
  async push(signal: AbortSignal | undefined, hasUpstream: boolean): Promise<void> {
    const args = ["push"];
    if (!hasUpstream) args.push("-u", "origin", "HEAD");
    await this.text(signal, writeTimeout, ...args);
  }

  /**
   * Lists the files under dir that git knows about or would add (tracked plus untracked,
   * minus ignored), relative to dir with forward slashes.
   */
  async files(signal?: AbortSignal): Promise<string[]> {
    const out = await this.text(signal, readTimeout, "ls-files", "-z", "--cached", "--others", "--exclude-standard");
    const seen = new Set<string>();
    const files: string[] = [];
    for (const p of out.split("\x00")) {
      // A file with unmerged stages is listed once per stage.
      if (p !== "" && !seen.has(p)) {
        seen.add(p);
        files.push(p);
      }
    }
    return files;
  }

  /** Lists local branches, the current one first, then the most recently committed. */
  async branches(signal?: AbortSignal): Promise<Branch[]> {
    const out = await this.text(signal, readTimeout, "for-each-ref", branchFormat, "refs/heads");
    const here = (await this.run(signal, readTimeout, "rev-parse", "--show-toplevel")).out.toString().trim();
    return parseBranches(out, here);
  }

  /** Checks out an existing local branch. Git refuses when local changes would be lost. */
  async switch(signal: AbortSignal | undefined, name: string): Promise<void> {
    if (!validBranch(name)) throw new Error("invalid branch name");
    await this.text(signal, writeTimeout, "switch", name);
  }

  /** Makes a branch from the current commit and switches to it, keeping local changes. */
  async createBranch(signal: AbortSignal | undefined, name: string): Promise<void> {
    if (!validBranch(name)) throw new Error("invalid branch name: no spaces, and none of ~ ^ : ? * [ \\");
    await this.text(signal, writeTimeout, "switch", "-c", name);
  }

  /** The workspace's path inside the repository ("" at the root, else "sub/dir/"). */
  async prefix(signal?: AbortSignal): Promise<string> {
    return (await this.text(signal, readTimeout, "rev-parse", "--show-prefix")).trim();
  }

  /** Lists the repository's worktrees under .claude/worktrees. */
  async worktrees(signal?: AbortSignal): Promise<Worktree[]> {
    return parseWorktrees(await this.text(signal, readTimeout, "worktree", "list", "--porcelain"));
  }

  /**
   * Creates .claude/worktrees/<name> on branch worktree-<name>, starting from HEAD (or reusing
   * the branch if it already exists). The repo must be at the repository root (rootDir is the
   * same folder as a host path). The worktrees folder is added to the local exclude file so
   * the main checkout doesn't list it as untracked.
   */
  async addWorktree(signal: AbortSignal | undefined, rootDir: string, name: string): Promise<Worktree> {
    const branch = BranchPrefix + name;
    const p = WorktreesDir + "/" + name;
    const args = ["worktree", "add"];
    if (!(await this.run(signal, readTimeout, "rev-parse", "--verify", "--quiet", "refs/heads/" + branch)).err) {
      args.push(p, branch);
    } else {
      args.push("-b", branch, p, "HEAD");
    }
    await this.text(signal, writeTimeout, ...args);
    await this.exclude(signal, rootDir);
    return { name, branch };
  }

  /** Adds the worktrees folder to .git/info/exclude, once. Best effort. */
  private async exclude(signal: AbortSignal | undefined, rootDir: string): Promise<void> {
    const r = await this.run(signal, readTimeout, "rev-parse", "--git-path", "info/exclude");
    if (r.err) return;
    addExclude(rootDir, r.out.toString().trim());
  }
}

function trimPrefix(s: string, prefix: string): string {
  return s.startsWith(prefix) ? s.slice(prefix.length) : s;
}

/**
 * Parses `git status --porcelain=v1 --branch -z`. X is the index column and Y the working
 * tree, so "MM" yields a staged and an unstaged entry for the same path.
 */
export function parseStatus(out: string, st: Status): File[] {
  const entries = out.split("\x00");
  const files: File[] = [];
  const file = (p: string, status: string, staged = false): File => ({ path: p, status, staged, added: 0, removed: 0, binary: false });
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    if (e.startsWith("## ")) {
      parseBranch(e.slice(3), st);
      continue;
    }
    if (e.length < 4) continue;
    const x = e[0];
    const y = e[1];
    const p = e.slice(3);
    let oldPath = "";
    if (x === "R" || x === "C") {
      i++; // the next entry is the original path
      if (i < entries.length) oldPath = entries[i];
    }
    if (x === "?" && y === "?") {
      files.push(file(p, "?"));
    } else if (conflicted(x, y)) {
      files.push(file(p, "!"));
    } else {
      if (x !== " ") {
        const f = file(p, statusLetter(x), true);
        if (x === "R" && oldPath !== "") f.oldPath = oldPath;
        files.push(f);
      }
      if (y !== " ") files.push(file(p, statusLetter(y)));
    }
  }
  return files;
}

function conflicted(x: string, y: string): boolean {
  return x === "U" || y === "U" || (x === "A" && y === "A") || (x === "D" && y === "D");
}

function statusLetter(c: string): string {
  switch (c) {
    case "R":
      return "R";
    case "A":
    case "C":
      return "A";
    case "D":
      return "D";
    default:
      return "M";
  }
}

/** Parses "main...origin/main [ahead 1, behind 2]" or "No commits yet on main". */
export function parseBranch(s: string, st: Status): void {
  const noCommits = "No commits yet on ";
  if (s.startsWith(noCommits)) {
    st.branch = s.slice(noCommits.length);
    return;
  }
  const bi = s.indexOf(" [");
  const head = bi < 0 ? s : s.slice(0, bi);
  const tracking = bi < 0 ? "" : s.slice(bi + 2);
  const di = head.indexOf("...");
  st.branch = di < 0 ? head : head.slice(0, di);
  st.upstream = di < 0 ? "" : head.slice(di + 3);
  const t = tracking.endsWith("]") ? tracking.slice(0, -1) : tracking;
  for (const part of t.split(", ")) {
    if (part.startsWith("ahead ")) st.ahead = atoi(part.slice(6));
    if (part.startsWith("behind ")) st.behind = atoi(part.slice(7));
  }
}

/** 0 unless s is a whole integer. */
function atoi(s: string): number {
  return /^[+-]?\d+$/.test(s) ? parseInt(s, 10) : 0;
}

interface Count {
  added: number;
  removed: number;
  binary: boolean;
}

/** Parses `--numstat -z`; renames are "a\tr\t\0old\0new\0". */
function parseNumstat(out: string, counts: Map<string, Count>): void {
  const entries = out.split("\x00");
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    const t1 = e.indexOf("\t");
    const t2 = t1 < 0 ? -1 : e.indexOf("\t", t1 + 1);
    if (t2 < 0) continue;
    const fields = [e.slice(0, t1), e.slice(t1 + 1, t2), e.slice(t2 + 1)];
    let p = fields[2];
    if (p === "" && i + 2 < entries.length) {
      p = entries[i + 2];
      i += 2;
    }
    counts.set(p, { added: atoi(fields[0]), removed: atoi(fields[1]), binary: fields[0] === "-" });
  }
}

/**
 * Ends a git command with paths, relative to dir like the ones status reports. No paths
 * means every change under dir.
 */
function pathspec(paths: string[] | null | undefined): string[] {
  if (!paths || paths.length === 0) return ["--", "."];
  return ["--", ...paths];
}
