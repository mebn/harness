// Persists projects, sessions and messages in SQLite (node:sqlite, built into Electron's Node).
import fs from "node:fs";
import path from "node:path";
import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import type { Message, MessageHit, Part, Project, ProjectTree, Session } from "@shared/store";
import { dataDir } from "../paths";

export class NotFoundError extends Error {
  constructor() {
    super("not found");
  }
}

const schema = `
CREATE TABLE IF NOT EXISTS projects (
	id              TEXT PRIMARY KEY,
	name            TEXT NOT NULL,
	path            TEXT NOT NULL,
	env             TEXT NOT NULL DEFAULT 'native',
	expanded        INTEGER NOT NULL DEFAULT 1,
	admin_terminals INTEGER NOT NULL DEFAULT 0,
	created_at      INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS sessions (
	id                  TEXT PRIMARY KEY,
	project_id          TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
	title               TEXT NOT NULL,
	provider            TEXT NOT NULL,
	model               TEXT NOT NULL,
	effort              TEXT NOT NULL,
	mode                TEXT NOT NULL,
	worktree            TEXT NOT NULL DEFAULT '',
	provider_session_id TEXT NOT NULL,
	started             INTEGER NOT NULL DEFAULT 0,
	last_status         TEXT NOT NULL DEFAULT '',
	context_tokens      INTEGER NOT NULL DEFAULT 0,
	context_window      INTEGER NOT NULL DEFAULT 0,
	fast                INTEGER NOT NULL DEFAULT 0,
	fast_state          TEXT NOT NULL DEFAULT '',
	fast_off_reason     TEXT NOT NULL DEFAULT '',
	turn_provider       TEXT NOT NULL DEFAULT '',
	turn_model          TEXT NOT NULL DEFAULT '',
	fork_from           TEXT NOT NULL DEFAULT '',
	resume_at           TEXT NOT NULL DEFAULT '',
	last_uuid           TEXT NOT NULL DEFAULT '',
	created_at          INTEGER NOT NULL,
	updated_at          INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS messages (
	id         TEXT PRIMARY KEY,
	session_id TEXT NOT NULL REFERENCES sessions(id) ON DELETE CASCADE,
	role       TEXT NOT NULL,
	parts      TEXT NOT NULL,
	created_at INTEGER NOT NULL,
	cli_uuid   TEXT NOT NULL DEFAULT '',
	prev_uuid  TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS kv (
	key   TEXT PRIMARY KEY,
	value TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sessions_project ON sessions(project_id);
CREATE INDEX IF NOT EXISTS idx_messages_session ON messages(session_id, created_at);
`;

const sessionCols = `id, project_id, title, provider, model, effort, mode, worktree, provider_session_id, started, last_status, context_tokens, context_window, fast, fast_state, fast_off_reason, turn_provider, turn_model, fork_from, resume_at, last_uuid, created_at, updated_at`;
const projectCols = `id, name, path, env, expanded, admin_terminals, created_at`;
const messageCols = `id, session_id, role, parts, created_at, cli_uuid, prev_uuid`;

type Row = Record<string, SQLInputValue>;

const now = () => Date.now();
const bool = (v: boolean) => (v ? 1 : 0);

function toProject(r: Row): Project {
  return {
    id: String(r.id),
    name: String(r.name),
    path: String(r.path),
    env: String(r.env),
    expanded: Number(r.expanded) !== 0,
    runAsAdmin: Number(r.admin_terminals) !== 0,
    createdAt: Number(r.created_at),
  };
}

function toSession(r: Row): Session {
  return {
    id: String(r.id),
    projectId: String(r.project_id),
    title: String(r.title),
    provider: String(r.provider),
    model: String(r.model),
    effort: String(r.effort),
    mode: String(r.mode),
    worktree: String(r.worktree),
    providerSessionId: String(r.provider_session_id),
    started: Number(r.started) !== 0,
    lastStatus: String(r.last_status),
    contextTokens: Number(r.context_tokens),
    contextWindow: Number(r.context_window),
    fast: Number(r.fast) !== 0,
    fastState: String(r.fast_state),
    fastOffReason: String(r.fast_off_reason),
    turnProvider: String(r.turn_provider),
    turnModel: String(r.turn_model),
    forkFrom: String(r.fork_from),
    resumeAt: String(r.resume_at),
    lastUuid: String(r.last_uuid),
    createdAt: Number(r.created_at),
    updatedAt: Number(r.updated_at),
  };
}

function parseParts(raw: unknown): Part[] {
  try {
    const parts = JSON.parse(String(raw));
    return Array.isArray(parts) ? parts : [];
  } catch {
    return [];
  }
}

function toMessage(r: Row): Message {
  const m: Message = {
    id: String(r.id),
    sessionId: String(r.session_id),
    role: String(r.role),
    parts: parseParts(r.parts),
    createdAt: Number(r.created_at),
  };
  if (r.cli_uuid) m.cliUuid = String(r.cli_uuid);
  if (r.prev_uuid) m.prevUuid = String(r.prev_uuid);
  return m;
}

/** Drops empty fields, so stored parts stay small. */
function compactPart(p: Part): Part {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(p)) {
    if (v === undefined || v === null || v === "" || v === 0 || v === false) continue;
    if (Array.isArray(v) && v.length === 0) continue;
    out[k] = v;
  }
  out.type = p.type;
  return out as unknown as Part;
}

/** The database path: $HARNESS_DB, or <data dir>/harness.db. */
export function defaultPath(): string {
  return process.env.HARNESS_DB || path.join(dataDir(), "harness.db");
}

export class Store {
  private db: DatabaseSync;

  constructor(file: string) {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    this.db = new DatabaseSync(file);
    this.db.exec("PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;");
    this.db.exec(schema);
  }

  close() {
    this.db.close();
  }

  private all(sql: string, ...args: SQLInputValue[]): Row[] {
    return this.db.prepare(sql).all(...args) as Row[];
  }

  private get(sql: string, ...args: SQLInputValue[]): Row | undefined {
    return this.db.prepare(sql).get(...args) as Row | undefined;
  }

  private run(sql: string, ...args: SQLInputValue[]) {
    this.db.prepare(sql).run(...args);
  }

  // ---- projects ----

  tree(): ProjectTree[] {
    const tree: ProjectTree[] = [];
    const index = new Map<string, number>();
    for (const r of this.all(`SELECT ${projectCols} FROM projects ORDER BY created_at`)) {
      const p = toProject(r);
      index.set(p.id, tree.length);
      tree.push({ project: p, sessions: [] });
    }
    for (const s of this.querySessions(`ORDER BY updated_at DESC`)) {
      const i = index.get(s.projectId);
      if (i !== undefined) tree[i].sessions.push(s);
    }
    return tree;
  }

  /** Throws NotFoundError when missing. */
  project(id: string): Project {
    const r = this.get(`SELECT ${projectCols} FROM projects WHERE id = ?`, id);
    if (!r) throw new NotFoundError();
    return toProject(r);
  }

  /** Sets p.createdAt. */
  insertProject(p: Project) {
    p.createdAt = now();
    this.run(
      `INSERT INTO projects (${projectCols}) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      p.id, p.name, p.path, p.env, bool(p.expanded), bool(p.runAsAdmin), p.createdAt,
    );
  }

  updateProject(p: Project) {
    this.run(
      `UPDATE projects SET name = ?, path = ?, env = ?, expanded = ?, admin_terminals = ? WHERE id = ?`,
      p.name, p.path, p.env, bool(p.expanded), bool(p.runAsAdmin), p.id,
    );
  }

  deleteProject(id: string) {
    this.run(`DELETE FROM projects WHERE id = ?`, id);
  }

  // ---- sessions ----

  private querySessions(suffix: string, ...args: SQLInputValue[]): Session[] {
    return this.all(`SELECT ${sessionCols} FROM sessions ${suffix}`, ...args).map(toSession);
  }

  /** Throws NotFoundError when missing. */
  session(id: string): Session {
    const r = this.get(`SELECT ${sessionCols} FROM sessions WHERE id = ?`, id);
    if (!r) throw new NotFoundError();
    return toSession(r);
  }

  /** The most recently used session, if any (used for default settings). */
  latestSession(): Session | undefined {
    return this.querySessions(`ORDER BY updated_at DESC LIMIT 1`)[0];
  }

  /** The sessions that run with a provider. */
  sessionsWithProvider(provider: string): Session[] {
    return this.querySessions(`WHERE provider = ?`, provider);
  }

  /** Sets x.createdAt and x.updatedAt. */
  insertSession(x: Session) {
    x.createdAt = x.updatedAt = now();
    this.run(
      `INSERT INTO sessions (${sessionCols}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      x.id, x.projectId, x.title, x.provider, x.model, x.effort, x.mode, x.worktree, x.providerSessionId,
      bool(x.started), x.lastStatus, x.contextTokens, x.contextWindow, bool(x.fast), x.fastState, x.fastOffReason,
      x.turnProvider, x.turnModel, x.forkFrom, x.resumeAt, x.lastUuid, x.createdAt, x.updatedAt,
    );
  }

  /** Sets x.updatedAt. */
  updateSession(x: Session) {
    x.updatedAt = now();
    this.run(
      `UPDATE sessions SET title = ?, provider = ?, model = ?, effort = ?, mode = ?, worktree = ?,
		provider_session_id = ?, started = ?, last_status = ?, context_tokens = ?, context_window = ?,
		fast = ?, fast_state = ?, fast_off_reason = ?, turn_provider = ?, turn_model = ?,
		fork_from = ?, resume_at = ?, last_uuid = ?, updated_at = ? WHERE id = ?`,
      x.title, x.provider, x.model, x.effort, x.mode, x.worktree, x.providerSessionId, bool(x.started),
      x.lastStatus, x.contextTokens, x.contextWindow, bool(x.fast), x.fastState, x.fastOffReason,
      x.turnProvider, x.turnModel, x.forkFrom, x.resumeAt, x.lastUuid, x.updatedAt, x.id,
    );
  }

  deleteSession(id: string) {
    this.run(`DELETE FROM sessions WHERE id = ?`, id);
  }

  // ---- messages ----

  messages(sessionId: string): Message[] {
    return this.all(`SELECT ${messageCols} FROM messages WHERE session_id = ? ORDER BY created_at`, sessionId).map(toMessage);
  }

  /** Inserts or replaces a message. */
  saveMessage(m: Message) {
    this.run(
      `INSERT INTO messages (${messageCols}) VALUES (?, ?, ?, ?, ?, ?, ?)
		ON CONFLICT(id) DO UPDATE SET parts = excluded.parts, cli_uuid = excluded.cli_uuid, prev_uuid = excluded.prev_uuid`,
      m.id, m.sessionId, m.role, JSON.stringify((m.parts ?? []).map(compactPart)), m.createdAt, m.cliUuid ?? "", m.prevUuid ?? "",
    );
  }

  /** Throws NotFoundError when missing. */
  message(id: string): Message {
    const r = this.get(`SELECT ${messageCols} FROM messages WHERE id = ?`, id);
    if (!r) throw new NotFoundError();
    return toMessage(r);
  }

  /** Records a user message's place in the provider's conversation. */
  setMessageUuids(id: string, cliUuid: string, prevUuid: string) {
    this.run(`UPDATE messages SET cli_uuid = ?, prev_uuid = ? WHERE id = ?`, cliUuid, prevUuid, id);
  }

  /** Removes a session's messages from the given one on (rewinding the chat). */
  deleteMessagesFrom(sessionId: string, m: Message) {
    this.run(`DELETE FROM messages WHERE session_id = ? AND (created_at > ? OR id = ?)`, sessionId, m.createdAt, m.id);
  }

  /** Removes all of a session's messages (clearing the chat). */
  deleteMessages(sessionId: string) {
    this.run(`DELETE FROM messages WHERE session_id = ?`, sessionId);
  }

  /** Messages whose text contains query (case-insensitive), newest first. */
  searchMessages(query: string, limit: number): MessageHit[] {
    const q = query.trim();
    if (!q) return [];
    const escaped = q.replace(/[\\%_]/g, (c) => "\\" + c);
    const rows = this.all(
      `SELECT id, session_id, role, parts, created_at FROM messages
		WHERE parts LIKE ? ESCAPE '\\' AND role != 'event' ORDER BY created_at DESC LIMIT ?`,
      `%${escaped}%`, limit * 3,
    );
    const out: MessageHit[] = [];
    for (const r of rows) {
      if (out.length >= limit) break;
      // The LIKE matched raw JSON; only keep hits whose visible text matches.
      for (const p of parseParts(r.parts)) {
        const snip = snippet(p.text ?? "", q);
        if (snip !== undefined) {
          out.push({ messageId: String(r.id), sessionId: String(r.session_id), role: String(r.role), snippet: snip, createdAt: Number(r.created_at) });
          break;
        }
      }
    }
    return out;
  }

  // ---- key/value ----

  /** The JSON value stored under key, or undefined when missing. */
  getJSON<T>(key: string): T | undefined {
    const r = this.get(`SELECT value FROM kv WHERE key = ?`, key);
    if (!r) return undefined;
    return JSON.parse(String(r.value)) as T;
  }

  /** Stores v as JSON under key. */
  setJSON(key: string, v: unknown) {
    this.run(
      `INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
      key, JSON.stringify(v ?? null),
    );
  }
}

/** ~100 characters of text around the first match of q, or undefined. */
function snippet(text: string, q: string): string | undefined {
  const chars = Array.from(text);
  const lower = Array.from(text.toLowerCase());
  const needle = Array.from(q.toLowerCase());
  let idx = -1;
  for (let i = 0; i + needle.length <= lower.length; i++) {
    if (lower.slice(i, i + needle.length).join("") === needle.join("")) {
      idx = i;
      break;
    }
  }
  if (idx < 0) return undefined;
  const start = Math.max(0, idx - 40);
  const end = Math.min(chars.length, idx + needle.length + 60);
  let s = chars.slice(start, end).join("").split(/\s+/).filter(Boolean).join(" ");
  if (start > 0) s = "…" + s;
  if (end < chars.length) s += "…";
  return s;
}
