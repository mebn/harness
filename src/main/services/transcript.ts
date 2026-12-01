import type { Message, Part } from "@shared/store";
import { EventError, EventText, EventThinking, EventToolEnd, EventToolStart, type Event } from "../provider";

/** A provider event plus what the chat service adds to it. */
export interface event extends Event {
  /** Saved copies of images. */
  imageUrls?: string[];
}

/** Turn outcomes stored on the session (shown as sidebar indicators). */
export const StatusDone = "done";
/** The agent ended its turn with a question. */
export const StatusWaiting = "waiting";
export const StatusError = "error";

/** Accumulates provider events into an assistant message. */
export class transcript {
  dirty = false;

  constructor(public msg: Message) {}

  apply(pe: Event): void {
    this.applyEvent(pe);
  }

  applyEvent(e: event): void {
    this.dirty = true;
    const parts = this.msg.parts;
    const last = (): Part | undefined => parts[parts.length - 1];
    switch (e.kind) {
      case EventText:
      case EventThinking: {
        const typ = e.kind === EventThinking ? "thinking" : "text";
        const l = last();
        if (l && l.type === typ && !l.done) {
          l.text = (l.text ?? "") + (e.text ?? "");
        } else {
          // A new block ends the thinking before it.
          if (l && l.type === "thinking") l.done = true;
          parts.push({ type: typ, text: e.text ?? "", startedAt: Date.now() });
        }
        break;
      }
      case EventToolStart: {
        const l = last();
        if (l && l.type === "thinking") l.done = true;
        parts.push({
          type: "tool", toolId: e.toolId ?? "", toolName: e.toolName ?? "", toolInput: e.toolInput ?? "",
          toolArgs: e.toolArgs ?? "", parentId: e.parentId ?? "", subagent: e.subagent ?? "", startedAt: Date.now(),
        });
        break;
      }
      case EventToolEnd:
        for (let i = parts.length - 1; i >= 0; i--) {
          const p = parts[i];
          if (p.type === "tool" && p.toolId === e.toolId) {
            p.toolOutput = e.toolOutput ?? "";
            p.isError = !!e.isError;
            p.done = true;
            p.endedAt = Date.now();
            p.images = e.imageUrls;
            const s = e.agentStats;
            if (s) {
              p.agentToolUses = s.toolUses;
              p.agentTokens = s.tokens;
              if (s.durationMs > 0) p.endedAt = (p.startedAt ?? 0) + s.durationMs;
            }
            break;
          }
        }
        break;
      case EventError:
        parts.push({ type: "error", text: e.text ?? "", isError: true });
        break;
    }
  }

  /** Reports whether the message holds the tool call with this id. */
  hasTool(id: string): boolean {
    return this.msg.parts.some((p) => p.type === "tool" && p.toolId === id);
  }

  /** Marks any still-open tool calls as done. */
  finish(): void {
    const now = Date.now();
    for (const p of this.msg.parts) {
      if (p.type === "tool" && !p.done) p.endedAt = now;
      p.done = true;
    }
    this.dirty = true;
  }

  /** Returns a copy of the message and whether it changed since the last call. */
  snapshot(): { msg: Message; changed: boolean } {
    const msg: Message = { ...this.msg, parts: this.msg.parts.map((p) => ({ ...p })) };
    const changed = this.dirty;
    this.dirty = false;
    return { msg, changed };
  }

  /** Classifies a finished turn. A user stop counts as done. */
  outcome(stopped: boolean): string {
    if (stopped) return StatusDone;
    let lastText = "";
    for (const p of this.msg.parts) {
      switch (p.type) {
        case "error":
          return StatusError;
        case "text":
          lastText = p.text ?? "";
          break;
      }
    }
    if (lastText.trim().endsWith("?")) return StatusWaiting;
    return StatusDone;
  }
}
