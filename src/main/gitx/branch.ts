import type { Branch } from "@shared/git";

export type { Branch } from "@shared/git";

/** The for-each-ref format Repo.branches reads with parseBranches. */
export const branchFormat = "--format=%(refname:short)%09%(HEAD)%09%(worktreepath)%09%(committerdate:unix)";

/** Parses branchFormat lines: the current branch first, then the most recently committed. */
export function parseBranches(out: string, here: string): Branch[] {
  const list: Branch[] = [];
  for (const line of out.trim().split("\n")) {
    const f = line.split("\t");
    if (f.length < 4 || f[0] === "") continue;
    const b: Branch = { name: f[0], current: f[1] === "*", worktree: "", updatedAt: 0 };
    if (f[2] !== "" && !b.current && !samePath(f[2], here)) b.worktree = f[2];
    if (/^[+-]?\d+$/.test(f[3])) b.updatedAt = parseInt(f[3], 10) * 1000;
    list.push(b);
  }
  list.sort((a, b) => {
    if (a.current !== b.current) return a.current ? -1 : 1;
    return b.updatedAt - a.updatedAt;
  });
  return list;
}

export function samePath(a: string, b: string): boolean {
  const norm = (p: string) => p.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();
  return norm(a) === norm(b);
}

/** A conservative subset of git's ref name rules. */
export function validBranch(name: string): boolean {
  if (
    name === "" ||
    name.length > 200 ||
    name.startsWith("-") ||
    name.startsWith("/") ||
    name.endsWith("/") ||
    name.endsWith(".lock") ||
    name.endsWith(".") ||
    name.includes("..") ||
    name.includes("//") ||
    name.includes("@{")
  ) {
    return false;
  }
  for (const c of name) {
    if (c <= " " || "~^:?*[\\\x7f".includes(c)) return false;
  }
  return true;
}
