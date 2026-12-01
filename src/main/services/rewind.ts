import { randomUUID } from "node:crypto";
import type { ForkResult, RewindResult } from "@shared/chat";
import type { Message, Session } from "@shared/store";
import type { ChatService } from "./chat";
import { EventChatReload, EventSessionUpdated, EventTreeChanged, type ChatStatus } from "./events";

/** The error for actions that need the chat idle. */
export const errBusy = (): Error => new Error("the agent is busy in this chat");

/** Starts a fresh provider conversation in the chat (/clear) and empties the chat. */
export async function clear(c: ChatService, sessionId: string): Promise<void> {
  closeIdle(c, sessionId);
  const sess = c.store.session(sessionId);
  sess.providerSessionId = randomUUID();
  sess.started = false;
  sess.forkFrom = "";
  sess.resumeAt = "";
  sess.lastUuid = "";
  sess.contextTokens = 0;
  c.store.updateSession(sess);
  c.store.deleteMessages(sessionId);
  c.emit(EventSessionUpdated, sess);
  c.emit(EventChatReload, { sessionId, running: false } satisfies ChatStatus);
}

/** Ends a session's open conversation; throws while a turn runs. */
export function closeIdle(c: ChatService, sessionId: string): void {
  const ls = c.live.get(sessionId);
  if (!ls) return;
  if (ls.turn) throw errBusy();
  c.closeLiveLocked(ls);
}

/** Ends a deleted chat's conversation and drops its queue. */
export function sessionDeleted(c: ChatService, sessionId: string): void {
  const ls = c.live.get(sessionId);
  if (ls) {
    if (ls.turn) ls.turn.stopped = true;
    c.closeLiveLocked(ls);
  }
  c.queues.delete(sessionId);
}

/** Loads a user message the conversation can be rewound to. */
export function rewindTarget(c: ChatService, sessionId: string, messageId: string): { sess: Session; m: Message } {
  const sess = c.store.session(sessionId);
  let m: Message;
  try {
    m = c.store.message(messageId);
  } catch {
    throw new Error("message not found");
  }
  if (m.sessionId !== sessionId || m.role !== "user") throw new Error("message not found");
  if (!m.cliUuid) {
    throw new Error("this message can't be rewound to (it was sent before rewinding was supported, or by another provider)");
  }
  return { sess, m };
}

/**
 * Points a session at its provider conversation cut just before message m: the next turn
 * forks the conversation there (or starts fresh when m opened it).
 */
export function cutAt(sess: Session, m: Message): void {
  let source = sess.providerSessionId;
  if (!sess.started && sess.forkFrom !== "") source = sess.forkFrom; // an earlier rewind that hasn't run yet
  const started = sess.started || sess.forkFrom !== "";
  sess.providerSessionId = randomUUID();
  sess.started = false;
  sess.contextTokens = 0;
  if (!m.prevUuid || !started) {
    sess.forkFrom = "";
    sess.resumeAt = "";
    sess.lastUuid = "";
    return;
  }
  sess.forkFrom = source;
  sess.resumeAt = m.prevUuid;
  sess.lastUuid = m.prevUuid;
}

/**
 * Goes back to just before a user message. With conversation, the message and everything
 * after it leave the chat and the agent's context; with files, the agent's file changes since
 * then are undone.
 */
export async function rewind(c: ChatService, sessionId: string, messageId: string, conversation: boolean, files: boolean): Promise<RewindResult> {
  const res: RewindResult = { text: "", filesChanged: null };
  const { sess, m } = rewindTarget(c, sessionId, messageId);
  if (c.live.get(sessionId)?.turn) throw errBusy();
  res.text = messageText(m);

  if (files) res.filesChanged = await rewindFiles(c, sess, m);
  if (!conversation) return res;
  closeIdle(c, sessionId);
  cutAt(sess, m);
  c.store.updateSession(sess);
  c.store.deleteMessagesFrom(sessionId, m);
  c.emit(EventSessionUpdated, sess);
  c.emit(EventChatReload, { sessionId, running: false } satisfies ChatStatus);
  return res;
}

interface rewindReply {
  canRewind?: boolean;
  error?: string;
  filesChanged?: string[] | null;
}

/** The reply to a control request as an object (it may come as JSON text). */
function reply(raw: unknown): rewindReply {
  let v = raw;
  if (typeof v === "string") {
    try {
      v = JSON.parse(v);
    } catch {
      v = undefined;
    }
  }
  return typeof v === "object" && v !== null ? (v as rewindReply) : {};
}

/** Undoes the agent's file changes made since message m. */
async function rewindFiles(c: ChatService, sess: Session, m: Message): Promise<string[] | null> {
  const ls = await c.ensureLive(sess);
  const signal = AbortSignal.timeout(60_000);
  const preview = reply(await ls.conn.control("rewind_files", { user_message_id: m.cliUuid, dry_run: true }, signal));
  if (!preview.canRewind) throw new Error(cmpOr(preview.error ?? "", "Claude Code has no file checkpoint for this message"));
  const done = reply(await ls.conn.control("rewind_files", { user_message_id: m.cliUuid }, signal));
  if (!done.canRewind) throw new Error(cmpOr(done.error ?? "", "couldn't restore the files"));
  return preview.filesChanged ?? null;
}

/** Lists the files a rewind to the message would restore. */
export async function rewindPreview(c: ChatService, sessionId: string, messageId: string): Promise<string[]> {
  const { sess, m } = rewindTarget(c, sessionId, messageId);
  const ls = await c.ensureLive(sess);
  const r = reply(await ls.conn.control("rewind_files", { user_message_id: m.cliUuid, dry_run: true }, AbortSignal.timeout(30_000)));
  if (!r.canRewind || !r.filesChanged) return [];
  return r.filesChanged;
}

/**
 * Starts a new chat with the conversation up to just before a user message. The original
 * chat is left as it is.
 */
export function fork(c: ChatService, sessionId: string, messageId: string): ForkResult {
  const { sess, m } = rewindTarget(c, sessionId, messageId);
  const all = c.store.messages(sessionId);
  const f: Session = { ...sess };
  f.id = randomUUID();
  f.title = "Fork of " + (sess.title.startsWith("Fork of ") ? sess.title.slice("Fork of ".length) : sess.title);
  f.lastStatus = "";
  cutAt(f, m);
  c.store.insertSession(f);
  for (const x of all) {
    if (x.id === m.id || x.createdAt > m.createdAt) break;
    // Ids in the copied conversation aren't known: earlier messages can't be rewound to.
    c.store.saveMessage({ ...x, id: randomUUID(), sessionId: f.id, cliUuid: "", prevUuid: "" });
  }
  c.emit(EventTreeChanged, null);
  return { session: f, text: messageText(m) };
}

export function messageText(m: Message): string {
  return m.parts.filter((p) => p.type === "text").map((p) => p.text ?? "").join("\n");
}

export function cmpOr(a: string, b: string): string {
  return a !== "" ? a : b;
}
