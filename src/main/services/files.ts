import fs from "node:fs/promises";
import path from "node:path";
import { isUtf8 } from "node:buffer";
import type { FileEntry, SearchOptions, SearchResult } from "@shared/files";
import { WorktreesDir } from "../gitx";
import type { Store } from "../store/store";
import { listAll, search } from "./files_search";
import { locate } from "./location";

export type { FileEntry, SearchFile, SearchMatch, SearchOptions, SearchResult } from "@shared/files";

const maxPreviewBytes = 512 * 1024;

/** Entries hidden from the explorer. */
const hiddenEntries = new Set([".git"]);

/** Lists and reads files inside a project, or one of its worktrees. */
export class FileService {
  constructor(private store: Store) {}

  /** Joins rel onto the project (or worktree) folder and refuses paths that escape it. */
  private async resolve(projectID: string, worktree: string, rel: string): Promise<string> {
    const loc = await locate(this.store, projectID, worktree);
    const root = path.normalize(loc.dir);
    const full = path.join(root, ...rel.split("/"));
    const r = path.relative(root, full);
    if (r.startsWith("..") || path.isAbsolute(r)) throw new Error("path outside project");
    return full;
  }

  async List(projectID: string, worktree: string, rel: string): Promise<FileEntry[]> {
    const dir = await this.resolve(projectID, worktree, rel);
    const items = await fs.readdir(dir, { withFileTypes: true });
    const base = rel.replaceAll("\\", "/");
    const out: FileEntry[] = [];
    for (const it of items) {
      const p = path.posix.join(base, it.name);
      // Worktrees are whole checkouts of their own; each is browsed from its own group.
      if (hiddenEntries.has(it.name) || p === WorktreesDir) continue;
      out.push({ name: it.name, path: p, isDir: it.isDirectory() });
    }
    out.sort((a, b) => {
      if (a.isDir !== b.isDir) return a.isDir ? -1 : 1;
      const x = a.name.toLowerCase();
      const y = b.name.toLowerCase();
      return x < y ? -1 : x > y ? 1 : 0;
    });
    return out;
  }

  /** Returns a text file's content for preview. */
  async Read(projectID: string, worktree: string, rel: string): Promise<string> {
    const full = await this.resolve(projectID, worktree, rel);
    const file = await fs.open(full, "r");
    let buf: Buffer;
    try {
      const b = Buffer.alloc(maxPreviewBytes);
      const { bytesRead } = await file.read(b, 0, maxPreviewBytes, 0);
      buf = b.subarray(0, bytesRead);
    } finally {
      await file.close();
    }
    if (!isUtf8(buf) || buf.indexOf(0) >= 0) throw new Error("binary file");
    return buf.toString("utf8");
  }

  /**
   * Returns every file of a project (or worktree), relative to its folder: what git tracks
   * or would add, or, outside a repository, everything but common build folders.
   */
  ListAll(projectID: string, worktree: string): Promise<string[]> {
    return listAll(this.store, projectID, worktree);
  }

  /** Finds query in the text files of a project (or worktree), like VS Code's search. */
  Search(projectID: string, worktree: string, query: string, opts: SearchOptions): Promise<SearchResult> {
    return search(this.store, projectID, worktree, query, opts);
  }
}
