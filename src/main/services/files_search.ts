import fs from "node:fs/promises";
import path from "node:path";
import { isUtf8 } from "node:buffer";
import type { SearchFile, SearchMatch, SearchOptions, SearchResult } from "@shared/files";
import { Repo, WorktreesDir } from "../gitx";
import type { Store } from "../store/store";
import { locate } from "./location";

/** Caps the file list of a huge folder (the finder stays responsive). */
const maxListedFiles = 50_000;
/** Skips large files (logs, bundles) in text search. */
const maxSearchBytes = 1 << 20;
const maxMatches = 2_000;
/** Long lines are cut to this many characters around the match. */
const previewChars = 160;
const searchWorkers = 8;

/** Folders skipped when listing a folder that isn't a git repository. */
const skippedDirs = new Set([".git", "node_modules", ".venv", "__pycache__", ".next", "dist", "build", "target"]);

/**
 * Every file of a project (or worktree), relative to its folder: what git tracks or would
 * add, or, outside a repository, everything but common build folders (FileService.ListAll).
 */
export async function listAll(store: Store, projectID: string, worktree: string): Promise<string[]> {
  const loc = await locate(store, projectID, worktree);
  let files: string[];
  try {
    files = await new Repo(loc.dir, loc.env).files();
  } catch {
    files = await walkFiles(loc.dir);
  }
  let kept = files.filter((p) => !p.startsWith(WorktreesDir + "/"));
  if (kept.length > maxListedFiles) kept = kept.slice(0, maxListedFiles);
  kept.sort();
  return kept;
}

async function walkFiles(root: string): Promise<string[]> {
  await fs.stat(root); // a missing folder is an error
  const out: string[] = [];
  const walk = async (dir: string): Promise<boolean> => {
    let entries;
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return true; // unreadable entries are skipped
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (skippedDirs.has(e.name) || e.name.startsWith(".")) continue;
        if (!(await walk(full))) return false;
        continue;
      }
      out.push(path.relative(root, full).replaceAll("\\", "/"));
      if (out.length >= maxListedFiles) return false;
    }
    return true;
  };
  await walk(root);
  return out;
}

/** Finds query in the text files of a project (or worktree), like VS Code's search. */
export async function search(
  store: Store,
  projectID: string,
  worktree: string,
  query: string,
  opts: SearchOptions,
): Promise<SearchResult> {
  const result: SearchResult = { files: [], total: 0, truncated: false };
  if (query === "") return result;
  const re = searchPattern(query, opts);
  const loc = await locate(store, projectID, worktree);
  const paths = await listAll(store, projectID, worktree);

  let total = 0;
  let next = 0;
  const worker = async () => {
    for (;;) {
      if (total >= maxMatches) {
        if (next < paths.length) result.truncated = true;
        return;
      }
      const i = next++;
      if (i >= paths.length) return;
      const rel = paths[i];
      let matches = await searchFile(path.join(loc.dir, ...rel.split("/")), re);
      if (matches.length === 0) continue;
      const room = maxMatches - total;
      if (matches.length > room) {
        matches = matches.slice(0, room);
        result.truncated = true;
      }
      total += matches.length;
      if (matches.length > 0) result.files.push({ path: rel, matches } satisfies SearchFile);
    }
  };
  await Promise.all(Array.from({ length: searchWorkers }, worker));

  result.files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  result.total = total;
  return result;
}

const escapeRe = (s: string) => s.replace(/[\\^$.*+?()[\]{}|/-]/g, "\\$&");

function searchPattern(query: string, opts: SearchOptions): RegExp {
  let expr = opts.regex ? query : escapeRe(query);
  if (opts.wholeWord) expr = "\\b(?:" + expr + ")\\b";
  try {
    return new RegExp(expr, opts.caseSensitive ? "" : "i");
  } catch {
    throw new Error("invalid regular expression");
  }
}

/** The matching lines of a text file (none for binary or large files). */
async function searchFile(p: string, re: RegExp): Promise<SearchMatch[]> {
  let data: Buffer;
  try {
    const info = await fs.stat(p);
    if (info.isDirectory() || info.size > maxSearchBytes) return [];
    data = await fs.readFile(p);
  } catch {
    return [];
  }
  if (data.indexOf(0) >= 0 || !isUtf8(data)) return [];
  const out: SearchMatch[] = [];
  const lines = data.toString("utf8").split("\n");
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const m = re.exec(line);
    if (!m || m[0].length === 0) continue;
    out.push(preview(i + 1, line.replace(/\r+$/, ""), m.index, m.index + m[0].length));
  }
  return out;
}

/** Trims a long line around the match; offsets are UTF-16 (JS string) units throughout. */
function preview(lineNo: number, line: string, start: number, end: number): SearchMatch {
  if (end > line.length) end = line.length;
  let lead = line.slice(0, start).replace(/^[ \t]+/, "");
  let prefix = "";
  const leadChars = Array.from(lead);
  const keep = Math.floor(previewChars / 3);
  if (leadChars.length > keep) {
    lead = leadChars.slice(leadChars.length - keep).join("");
    prefix = "…";
  }
  const match = line.slice(start, end);
  let tail = line.slice(end);
  const tailChars = Array.from(tail);
  if (tailChars.length > previewChars) tail = tailChars.slice(0, previewChars).join("") + "…";
  const head = prefix + lead;
  return { line: lineNo, text: head + match + tail, start: head.length, end: head.length + match.length };
}
