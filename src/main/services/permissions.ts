import type { ChatPending, PendingRequest, PermissionAnswer } from "@shared/chat";
import type { Session } from "@shared/store";
import { claudePermissionMode, type Command } from "../provider";
import type { ChatService, liveSession } from "./chat";
import { EventChatPending, EventSessionUpdated } from "./events";
import { locate } from "./location";

// The wire types (PendingRequest, ChatPending, PermissionAnswer) are in @shared/chat.

/** Returns every session's open requests. */
export function pending(c: ChatService): ChatPending[] {
  const out: ChatPending[] = [];
  for (const [id, ls] of c.live) {
    if (ls.order.length > 0) out.push({ sessionId: id, items: pendingLocked(ls) });
  }
  return out;
}

export function pendingLocked(ls: liveSession): PendingRequest[] {
  const items: PendingRequest[] = [];
  for (const id of ls.order) {
    const p = ls.permissions.get(id);
    if (!p) continue;
    items.push({
      id, sessionId: ls.sessionId, toolName: p.toolName, toolId: p.toolId, input: p.input, title: p.title,
      description: p.description, reason: p.reason, blockedPath: p.blockedPath, canAlways: p.canAlways,
      alwaysLabel: p.alwaysLabel, fromSubagent: !!p.agentId, feedback: p.feedback, elicitation: p.elicitation ?? null,
      createdAt: ls.asked.get(id) ?? 0,
    });
  }
  return items;
}

export function emitPending(c: ChatService, ls: liveSession): void {
  c.emit(EventChatPending, { sessionId: ls.sessionId, items: pendingLocked(ls) } satisfies ChatPending);
}

export function dropPermissionLocked(ls: liveSession, id: string): void {
  ls.permissions.delete(id);
  ls.asked.delete(id);
  const i = ls.order.indexOf(id);
  if (i >= 0) ls.order.splice(i, 1);
}

/** Forgets open requests (the turn ended); reports whether any were open. */
export function clearPermissionsLocked(ls: liveSession): boolean {
  const had = ls.order.length > 0;
  ls.permissions = new Map();
  ls.asked = new Map();
  ls.order = [];
  return had;
}

/** A JSON value parsed from a string, or the value itself when it isn't one. */
function parseJSON(v: unknown): unknown {
  if (typeof v !== "string") return v;
  try {
    return JSON.parse(v);
  } catch {
    return undefined;
  }
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Answers an open request. */
export async function respond(c: ChatService, sessionId: string, requestId: string, answer: PermissionAnswer): Promise<void> {
  const ls = c.live.get(sessionId);
  const p = ls?.permissions.get(requestId);
  if (ls) dropPermissionLocked(ls, requestId);
  if (!ls || !p) throw new Error("this request is no longer open");
  try {
    let result: Record<string, unknown>;
    if (p.elicitation) {
      result = elicitationResult(answer);
    } else if (answer.allow) {
      const parsed = parseJSON(p.input);
      const input: Record<string, unknown> = isObject(parsed) ? parsed : {};
      if (p.toolName === "AskUserQuestion" && answer.answers) input["answers"] = answer.answers;
      result = { behavior: "allow", updatedInput: input, toolUseID: p.toolId };
      let updates: unknown[] = [];
      if (answer.always && p.suggestions !== undefined && p.suggestions !== null) {
        const s = parseJSON(p.suggestions);
        if (Array.isArray(s)) updates = [...s];
      }
      if (answer.mode) {
        updates.push({ type: "setMode", mode: claudePermissionMode(answer.mode), destination: "session" });
      }
      if (updates.length > 0) result["updatedPermissions"] = updates;
    } else {
      let msg = answer.message ?? "";
      if (msg === "") {
        switch (p.toolName) {
          case "AskUserQuestion":
            msg = "The user declined to answer the questions.";
            break;
          case "ExitPlanMode":
            msg = "The user doesn't want to proceed with this plan yet. Keep planning.";
            break;
          default:
            msg = "The user doesn't want to proceed with this tool use. The tool use was rejected.";
        }
      }
      result = { behavior: "deny", message: msg, toolUseID: p.toolId };
      if (answer.interrupt) result["interrupt"] = true;
    }
    await ls.conn.respond(requestId, result);
    if (answer.allow && answer.mode && !p.elicitation) setMode(c, ls, answer.mode);
  } finally {
    emitPending(c, ls);
  }
}

/** The reply to an MCP server's request for input. */
export function elicitationResult(answer: PermissionAnswer): Record<string, unknown> {
  if (answer.allow) {
    const r: Record<string, unknown> = { action: "accept" };
    if (answer.content) r["content"] = answer.content;
    return r;
  }
  if (answer.interrupt) return { action: "cancel" };
  return { action: "decline" };
}

/** Records a mode the user chose while answering (approving a plan). */
export function setMode(c: ChatService, ls: liveSession, mode: string): void {
  ls.settings.mode = mode;
  let fresh: Session;
  try {
    fresh = c.store.session(ls.sessionId);
  } catch {
    return;
  }
  if (fresh.mode !== mode) {
    fresh.mode = mode;
    c.store.updateSession(fresh);
    c.emit(EventSessionUpdated, fresh);
  }
}

/**
 * Returns the slash commands a session can run. Claude Code reports them when a conversation
 * opens, so this opens one when none is known for the folder yet.
 */
export async function commands(c: ChatService, sessionId: string): Promise<Command[]> {
  const sess = c.store.session(sessionId);
  const prov = c.providers.get(sess.provider);
  if (!prov || !prov.info().interactive) return [];
  const loc = await locate(c.store, sess.projectId, sess.worktree);
  const open = c.live.get(sessionId);
  if (open?.commands) return open.commands;
  const cached = c.commands.get(loc.dir);
  if (cached) return cached;

  const ls = await c.ensureLive(sess);
  const deadline = Date.now() + 30_000;
  for (;;) {
    if (ls.commands) return ls.commands;
    if (ls.dead) throw new Error("Claude Code exited before listing its commands");
    if (Date.now() >= deadline) throw new Error("timed out waiting for Claude Code's commands");
    await new Promise<void>((r) => setTimeout(r, 100));
  }
}
