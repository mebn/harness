import { randomUUID } from "node:crypto";
import type { AttachmentInput, ChatCommands, ChatPending, ChatQueue, ChatTasks, ForkResult, PermissionAnswer, QueuedMessage, RewindResult } from "@shared/chat";
import type { Message, MessageHit, Part, Session } from "@shared/store";
import { isImage, type Attachment, type Store as AttachStore } from "../attach/attach";
import {
  EventCommands, EventCompact, EventContext, EventError, EventFast, EventInputTaken, EventMode, EventPermission,
  EventPermissionCancel, EventTaskDone, EventTasks, EventToolEnd, EventToolStart, EventTurnEnd, EventUsage,
  type Attachment as ProviderAttachment, type Command, type Conn, type Event, type Info, type Permission, type Registry,
  type McpServerConfig, type Settings, type Task,
} from "../provider";
import type { Store } from "../store/store";
import {
  EventChatCommands, EventChatMessage, EventChatQueue, EventChatStatus, EventChatTasks, EventSessionUpdated,
  type ChatStatus, type Emitter,
} from "./events";
import { locate } from "./location";
import { clearPermissionsLocked, commands, dropPermissionLocked, emitPending, pending, respond } from "./permissions";
import { clear, closeIdle as closeIdleFn, errBusy, fork, rewind, rewindPreview, sessionDeleted as sessionDeletedFn } from "./rewind";
import { StatusError, transcript, type event } from "./transcript";
import type { UsageService } from "./usage";

const flushInterval = 60;
/** An idle conversation's process is closed after this long, unless background tasks run. */
const idleTimeout = 2 * 60 * 60 * 1000;
/** How long a stopped turn may take to wind down before its process is killed. */
const stopGrace = 8000;

/** A chat's open conversation with its provider. */
export interface liveSession {
  sessionId: string;
  providerId: string;
  providerSessionId: string;
  dir: string;
  conn: Conn;
  canSteer: boolean;
  interactive: boolean;
  settings: Settings;
  /** The agent runs as administrator. */
  admin: boolean;
  /** Closed on purpose: the process ending is not an error. */
  closing: boolean;
  /** The conversation has ended. */
  dead: boolean;

  /** Undefined while idle. */
  turn?: turn;
  /** Waiting for an answer, by request id. */
  permissions: Map<string, Permission>;
  /** Request ids, oldest first. */
  order: string[];
  /** When each request came in. */
  asked: Map<string, number>;
  tasks: Task[];
  /** Undefined until the provider reported them. */
  commands?: Command[];
  idle?: NodeJS.Timeout;
}

/** The agent working: from a message (or a background task ending) to its result. */
export class turn {
  /** Replies before a steered message: a subagent or tool started there can still report. */
  earlier: transcript[] = [];
  /** The user message that started it, if any. */
  opening?: Message;
  /** The user pressed stop: queued messages wait. */
  stopped = false;
  /** Stopped so a steered message can go next (providers without steering). */
  interrupted = false;
  gotOutput = false;
  ctxTokens = 0;
  ctxWindow = 0;

  constructor(public t: transcript) {}

  /** The reply holding a tool call (or the parent of a subagent's call). */
  owner(toolId: string): transcript {
    if (toolId === "" || this.t.hasTool(toolId)) return this.t;
    for (const e of this.earlier) {
      if (e.hasTool(toolId)) return e;
    }
    return this.t;
  }
}

/** A message waiting in a session's queue. */
export interface queued extends QueuedMessage {
  files: Attachment[];
}

/** Serializes async sections. */
class Mutex {
  private tail: Promise<void> = Promise.resolve();

  async run<T>(fn: () => Promise<T>): Promise<T> {
    const prev = this.tail;
    let release!: () => void;
    this.tail = new Promise<void>((r) => (release = r));
    await prev;
    try {
      return await fn();
    } finally {
      release();
    }
  }
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

const errText = (err: unknown): string => (err instanceof Error ? err.message : String(err));

function sameSettings(a: Settings, b: Settings): boolean {
  return a.model === b.model && a.effort === b.effort && a.mode === b.mode && a.fast === b.fast;
}

function settingsOf(sess: Session): Settings {
  return { model: sess.model, effort: sess.effort, mode: sess.mode, fast: sess.fast };
}

/**
 * ChatService runs agent conversations and streams the transcript to the frontend.
 *
 * Each chat that has been used keeps a live conversation (for Claude, one CLI process), so
 * messages can be steered into a running turn, the agent can ask for permission, and a
 * background task that finishes later can start a turn on its own.
 *
 * Its PascalCase methods are called by the UI over IPC.
 */
export class ChatService {
  /** Serializes opening conversations. */
  openMu = new Mutex();

  /** sessionId -> open conversation */
  live = new Map<string, liveSession>();
  /** sessionId -> messages waiting for the turn to end */
  queues = new Map<string, queued[]>();
  /** folder -> slash commands last seen there */
  commands = new Map<string, Command[]>();

  constructor(
    public store: Store,
    public providers: Registry,
    public usage: UsageService,
    public files: AttachStore,
    public readonly emit: Emitter,
    /** Harness's own MCP servers for a session (browser use). */
    public tools?: { servers(sessionId: string): Promise<McpServerConfig[]> },
  ) {}

  Providers(): Info[] {
    return this.providers.infos();
  }

  Messages(sessionId: string): Message[] {
    return this.store.messages(sessionId);
  }

  /** Finds message text matching query across all sessions. */
  SearchMessages(query: string): MessageHit[] {
    return this.store.searchMessages(query, 30);
  }

  /** Returns the ids of sessions with an active turn. */
  Running(): string[] {
    const ids: string[] = [];
    for (const [id, ls] of this.live) {
      if (ls.turn) ids.push(id);
    }
    return ids;
  }

  /**
   * Counts conversations that would be lost if the app stopped now: a turn running, or
   * background tasks still going.
   */
  activity(): number {
    let n = 0;
    for (const ls of this.live.values()) {
      if (ls.turn || ls.tasks.length > 0) n++;
    }
    return n;
  }

  /** Ends the running turn. Queued messages stay queued, background tasks keep running. */
  Stop(sessionId: string): void {
    const ls = this.live.get(sessionId);
    if (!ls || !ls.turn) return;
    const tr = ls.turn;
    tr.stopped = true;
    // Messages sent into the turn but not taken in yet go back to waiting.
    const unsent: string[] = [];
    for (const q of this.queues.get(sessionId) ?? []) {
      if (q.steering) {
        q.steering = false;
        unsent.push(q.id);
      }
    }
    const hadPending = clearPermissionsLocked(ls);
    this.emitQueue(sessionId);
    if (hadPending) emitPending(this, ls);
    void (async () => {
      const signal = AbortSignal.timeout(5000);
      for (const id of unsent) {
        try {
          await ls.conn.control("cancel_async_message", { message_uuid: id }, signal);
        } catch {
          // best effort
        }
      }
      try {
        await ls.conn.interrupt();
      } catch {
        // best effort
      }
      await sleep(stopGrace);
      if (ls.turn === tr) this.closeLive(ls);
    })();
  }

  /** Ends every conversation on exit. */
  shutdown(): void {
    const list = [...this.live.values()];
    for (const ls of list) {
      if (ls.turn) ls.turn.stopped = true;
    }
    for (const ls of list) this.closeLive(ls);
  }

  /** Returns every session's non-empty queue. */
  Queues(): ChatQueue[] {
    const out: ChatQueue[] = [];
    for (const id of this.queues.keys()) {
      const q = this.queueLocked(id);
      if (q.items.length > 0) out.push(q);
    }
    return out;
  }

  /** Drops a queued message. One already steered into the turn can't be taken back. */
  RemoveQueued(sessionId: string, id: string): void {
    const i = this.queuedIndex(sessionId, id);
    if (i < 0) return;
    const list = this.queues.get(sessionId) as queued[];
    if (list[i].steering) throw new Error("already sent to the agent");
    list.splice(i, 1);
    this.emitQueue(sessionId);
  }

  /**
   * Sends a queued message now. With a running turn it goes into that turn when the provider
   * supports it; otherwise the turn is stopped and the message runs next. Without a running
   * turn it simply starts one.
   */
  async Steer(sessionId: string, id: string): Promise<void> {
    const i = this.queuedIndex(sessionId, id);
    if (i < 0) throw new Error("message is no longer queued");
    const list = this.queues.get(sessionId) as queued[];
    const q = list[i];
    const ls = this.live.get(sessionId);
    if (q.steering) return;
    if (!ls || !ls.turn) {
      list.splice(i, 1);
      this.emitQueue(sessionId);
      try {
        await this.start(sessionId, q.id, q.text, q.files);
      } catch (err) {
        this.requeue(sessionId, q);
        throw err;
      }
      return;
    }
    if (!ls.canSteer) {
      this.moveToFront(sessionId, i);
      ls.turn.interrupted = true;
      this.emitQueue(sessionId);
      ls.conn.interrupt().catch(() => {});
      return;
    }
    q.steering = true;
    this.emitQueue(sessionId);

    try {
      await ls.conn.send({ id: q.id, prompt: promptText(q.text), attachments: providerAttachments(q.files) });
      return;
    } catch {
      // The conversation just ended: the message goes next instead.
    }
    q.steering = false;
    const j = this.queuedIndex(sessionId, id);
    if (j >= 0) this.moveToFront(sessionId, j);
    this.emitQueue(sessionId);
  }

  queuedIndex(sessionId: string, id: string): number {
    return (this.queues.get(sessionId) ?? []).findIndex((q) => q.id === id);
  }

  moveToFront(sessionId: string, i: number): void {
    const list = this.queues.get(sessionId) ?? [];
    const [q] = list.splice(i, 1);
    list.unshift(q);
    this.queues.set(sessionId, list);
  }

  requeue(sessionId: string, q: queued): void {
    q.steering = false;
    this.queues.set(sessionId, [q, ...(this.queues.get(sessionId) ?? [])]);
    this.emitQueue(sessionId);
  }

  queueLocked(sessionId: string): ChatQueue {
    const items: QueuedMessage[] = (this.queues.get(sessionId) ?? []).map((q) => ({
      id: q.id, text: q.text, attachments: q.attachments, steering: q.steering, createdAt: q.createdAt,
    }));
    return { sessionId, items };
  }

  emitQueue(sessionId: string): void {
    const q = this.queueLocked(sessionId);
    if (q.items.length === 0) this.queues.delete(sessionId);
    this.emit(EventChatQueue, q);
  }

  /**
   * Starts a turn with the session's current provider settings. While a turn is running the
   * message is queued instead, and its id returned ("" when a turn started).
   * "/clear" (or "/new", "/reset") empties the chat and starts a fresh provider conversation.
   */
  async Send(sessionId: string, prompt: string, attachments: AttachmentInput[] | null): Promise<string> {
    prompt = (prompt ?? "").trim();
    const atts = attachments ?? [];
    if (prompt === "" && atts.length === 0) throw new Error("empty prompt");
    this.store.session(sessionId);
    if (isClearCommand(prompt) && atts.length === 0) {
      await this.Clear(sessionId);
      // The window marks a chat running as it sends; no turn started, so say so.
      this.emit(EventChatStatus, { sessionId, running: false } satisfies ChatStatus);
      return "";
    }
    const saved = this.saveAttachments(sessionId, atts);

    const ls = this.live.get(sessionId);
    if (ls && ls.turn) {
      const q: queued = {
        id: randomUUID(), text: prompt, attachments: attachmentParts(saved), steering: false, createdAt: Date.now(), files: saved,
      };
      const list = this.queues.get(sessionId) ?? [];
      list.push(q);
      this.queues.set(sessionId, list);
      this.emitQueue(sessionId);
      return q.id;
    }
    await this.start(sessionId, randomUUID(), prompt, saved);
    return "";
  }

  /** Starts a turn with a user message. Fails when the session already has one running. */
  async start(sessionId: string, msgId: string, prompt: string, saved: Attachment[]): Promise<void> {
    const sess = this.store.session(sessionId);
    const ls = await this.ensureLive(sess);
    const tr = this.newTurn(sessionId);
    if (ls.dead || ls.turn) throw errBusy();
    ls.turn = tr;

    // A turn on a different model than the last one gets a divider (shown, never sent).
    const divider = this.modelSwitch(sess);
    if (divider) {
      this.store.saveMessage(divider);
      this.emit(EventChatMessage, divider);
    }
    sess.turnProvider = sess.provider;
    sess.turnModel = sess.model;

    const user = userMessage(sessionId, msgId, prompt, saved);
    tr.opening = user;
    this.store.saveMessage(user);
    this.emit(EventChatMessage, user);
    // The reply sorts after the message.
    tr.t = this.newTranscript(sessionId);

    if (sess.title === "New session") {
      sess.title = titleFrom(prompt !== "" ? prompt : saved[0].name);
    }
    this.store.updateSession(sess); // bumps updatedAt, persists title
    this.emit(EventSessionUpdated, sess);
    this.emit(EventChatStatus, { sessionId, running: true } satisfies ChatStatus);

    try {
      await ls.conn.send({ id: msgId, prompt: promptText(prompt), attachments: providerAttachments(saved) });
    } catch (err) {
      if (ls.turn === tr) ls.turn = undefined;
      tr.t.apply({ kind: EventError, text: errText(err) });
      await this.finishTurn(ls, tr, "");
    }
  }

  /**
   * Returns the session's open conversation, opening one when needed, with the session's
   * current settings applied.
   */
  ensureLive(sess: Session): Promise<liveSession> {
    return this.openMu.run(async () => {
      const settings = settingsOf(sess);
      const loc = await locate(this.store, sess.projectId, sess.worktree);

      let ls = this.live.get(sess.id);
      // A different provider or conversation, or Run as administrator switched: start the agent again.
      if (ls && (ls.providerId !== sess.provider || ls.providerSessionId !== sess.providerSessionId || ls.admin !== loc.admin)) {
        if (ls.turn) throw errBusy();
        this.closeLiveLocked(ls);
        ls = undefined;
      }
      if (ls) {
        const changed = !sameSettings(ls.settings, settings);
        ls.settings = settings;
        if (changed) {
          try {
            await ls.conn.apply(settings);
          } catch (err) {
            console.log(`chat ${sess.id}: applying settings: ${errText(err)}`);
          }
        }
        this.touch(ls);
        return ls;
      }

      const prov = this.providers.get(sess.provider);
      if (!prov) throw new Error("unknown provider: " + sess.provider);
      const mcpServers = await this.tools?.servers(sess.id).catch((err) => {
        console.log(`chat ${sess.id}: Harness's tools: ${errText(err)}`);
        return [];
      });
      const conn = await prov.open({
        dir: loc.dir, env: loc.env, admin: loc.admin, ...settings, sessionId: sess.providerSessionId, mcpServers,
        resume: sess.started && sess.forkFrom === "", forkFrom: sess.forkFrom, resumeAt: sess.resumeAt, lastUuid: sess.lastUuid,
      });
      const info = prov.info();
      const opened: liveSession = {
        sessionId: sess.id, providerId: sess.provider, providerSessionId: sess.providerSessionId, dir: loc.dir, admin: loc.admin,
        conn, canSteer: info.steer, interactive: info.interactive, settings, closing: false, dead: false,
        permissions: new Map(), order: [], asked: new Map(), tasks: [],
      };
      this.live.set(sess.id, opened);
      this.touch(opened);
      void this.read(opened);
      return opened;
    });
  }

  /**
   * Applies a session's new settings to its open conversation right away (a mode switch
   * matters mid-turn). A changed provider ends the conversation once idle.
   */
  settingsChanged(sess: Session): void {
    const ls = this.live.get(sess.id);
    if (!ls) return;
    if (ls.providerId !== sess.provider || ls.providerSessionId !== sess.providerSessionId) {
      if (!ls.turn) this.closeLiveLocked(ls);
      return;
    }
    const settings = settingsOf(sess);
    const changed = !sameSettings(ls.settings, settings);
    ls.settings = settings;
    if (changed) {
      ls.conn.apply(settings).catch((err: unknown) => console.log(`chat ${sess.id}: applying settings: ${errText(err)}`));
    }
  }

  /** Ends a deleted chat's conversation and drops its queue. */
  sessionDeleted(sessionId: string): void {
    sessionDeletedFn(this, sessionId);
  }

  /** Ends a session's open conversation; fails while a turn runs. */
  closeIdle(sessionId: string): void {
    closeIdleFn(this, sessionId);
  }

  /** Restarts the idle timer. */
  touch(ls: liveSession): void {
    if (ls.dead) return;
    if (ls.idle) clearTimeout(ls.idle);
    ls.idle = setTimeout(() => {
      const busy = !!ls.turn || ls.tasks.length > 0 || ls.permissions.size > 0;
      if (busy) {
        this.touch(ls);
        return;
      }
      this.closeLive(ls);
    }, idleTimeout);
    ls.idle.unref?.();
  }

  closeLive(ls: liveSession): void {
    this.closeLiveLocked(ls);
  }

  /** Ends a conversation on purpose; read finishes the cleanup. */
  closeLiveLocked(ls: liveSession): void {
    ls.closing = true;
    if (this.live.get(ls.sessionId) === ls) this.live.delete(ls.sessionId);
    if (ls.idle) clearTimeout(ls.idle);
    setImmediate(() => {
      try {
        ls.conn.close();
      } catch (err) {
        console.log(`chat ${ls.sessionId}: closing: ${errText(err)}`);
      }
    });
  }

  newTurn(sessionId: string): turn {
    return new turn(this.newTranscript(sessionId));
  }

  newTranscript(sessionId: string): transcript {
    return new transcript({ id: randomUUID(), sessionId, role: "assistant", parts: [], createdAt: stamp() });
  }

  /** Handles a conversation's events until it ends. */
  async read(ls: liveSession): Promise<void> {
    const ticker = setInterval(() => {
      const tr = ls.turn;
      if (tr) {
        for (const e of tr.earlier) this.flush(e, false);
        this.flush(tr.t, false);
      }
    }, flushInterval);
    try {
      for await (const e of ls.conn.events()) {
        try {
          await this.handle(ls, e);
        } catch (err) {
          console.log(`chat ${ls.sessionId}: handling event: ${errText(err)}`);
        }
      }
    } catch (err) {
      console.log(`chat ${ls.sessionId}: reading events: ${errText(err)}`);
    } finally {
      clearInterval(ticker);
    }
    await this.connClosed(ls);
  }

  async handle(ls: liveSession, e: Event): Promise<void> {
    const id = ls.sessionId;
    switch (e.kind) {
      case EventUsage:
        if (e.usage) {
          // per account
          this.usage.record({ ...e.usage, provider: ls.providerId });
        }
        break;
      case EventFast:
        this.recordFast(id, e.fastState ?? "", e.fastOffReason ?? "");
        break;
      case EventMode:
        this.recordMode(ls, e.mode ?? "");
        break;
      case EventContext: {
        const tr = ls.turn;
        if (tr) {
          tr.ctxTokens = e.contextTokens || tr.ctxTokens;
          tr.ctxWindow = e.contextWindow || tr.ctxWindow;
        }
        break;
      }
      case EventCommands: {
        const cmds = e.commands ?? [];
        ls.commands = cmds;
        this.commands.set(ls.dir, cmds);
        this.emit(EventChatCommands, { sessionId: id, commands: cmds } satisfies ChatCommands);
        break;
      }
      case EventTasks:
        ls.tasks = e.tasks ?? [];
        this.emit(EventChatTasks, { sessionId: id, tasks: ls.tasks } satisfies ChatTasks);
        break;
      case EventTaskDone:
        if (e.task) this.addEvent(ls, "task", taskLine(this.taskDescription(ls, e.task), e.task));
        break;
      case EventCompact:
        this.addEvent(ls, "compact", e.text === "auto" ? "Conversation compacted automatically" : "Conversation compacted");
        break;
      case EventPermission: {
        this.ensureTurn(ls);
        const p = e.permission;
        if (!p) break;
        ls.permissions.set(p.requestId, p);
        ls.order.push(p.requestId);
        ls.asked.set(p.requestId, Date.now());
        emitPending(this, ls);
        break;
      }
      case EventPermissionCancel: {
        const rid = e.requestId ?? "";
        const ok = ls.permissions.has(rid);
        dropPermissionLocked(ls, rid);
        if (ok) emitPending(this, ls);
        break;
      }
      case EventInputTaken:
        this.inputTaken(ls, e);
        break;
      case EventTurnEnd:
        await this.turnEnded(ls, e.lastUuid ?? "");
        break;
      default: {
        // text, thinking, tool calls, errors
        const tr = this.ensureTurn(ls);
        const ev: event = { ...e };
        (e.images ?? []).forEach((img, i) => {
          try {
            const a = this.files.save(id, `tool-image-${i + 1}${imageExt(img.mimeType)}`, img.mimeType, img.data);
            (ev.imageUrls ??= []).push(a.url);
          } catch {
            // skip images that can't be saved
          }
        });
        if (e.kind !== EventError) tr.gotOutput = true;
        let owner = tr.t;
        if (e.kind === EventToolStart) owner = tr.owner(e.parentId ?? "");
        else if (e.kind === EventToolEnd) owner = tr.owner(e.toolId ?? "");
        owner.applyEvent(ev);
      }
    }
  }

  /**
   * Returns the running turn, starting one when the agent begins working on its own (after a
   * background task ended, or on a message it took in after the last turn).
   */
  ensureTurn(ls: liveSession): turn {
    let tr = ls.turn;
    if (!tr) {
      tr = this.newTurn(ls.sessionId);
      ls.turn = tr;
      this.emit(EventChatStatus, { sessionId: ls.sessionId, running: true } satisfies ChatStatus);
    }
    return tr;
  }

  /**
   * Handles the agent taking in a message: a steered one shows up in the chat now, and each
   * one records where a rewind to it would cut the conversation.
   */
  inputTaken(ls: liveSession, e: Event): void {
    const tr = this.ensureTurn(ls);
    const inputId = e.inputId ?? "";
    let cli = "";
    let prev = "";
    if (ls.interactive) {
      cli = inputId;
      prev = e.prevUuid ?? "";
    }
    const q = this.takeSteered(ls.sessionId, inputId);
    if (q) {
      // Close this reply, show the message, and continue in a new reply below it.
      this.flush(tr.t, true);
      const user = userMessage(ls.sessionId, q.id, q.text, q.files);
      user.cliUuid = cli;
      user.prevUuid = prev;
      this.store.saveMessage(user);
      this.emit(EventChatMessage, user);
      tr.earlier.push(tr.t);
      tr.t = this.newTranscript(ls.sessionId);
      return;
    }
    if (cli === "") return;
    this.store.setMessageUuids(inputId, cli, prev);
    try {
      this.emit(EventChatMessage, this.store.message(inputId));
    } catch {
      // not a message of ours
    }
  }

  /** Closes the turn: the reply is saved and the next queued message starts. */
  async turnEnded(ls: liveSession, lastUuid: string): Promise<void> {
    const tr = ls.turn;
    if (!tr) {
      this.recordLastUUID(ls, lastUuid);
      return;
    }
    // A message sent into the turn that the agent hasn't taken in yet starts another round
    // right away: keep working, in a new reply.
    let waiting = false;
    if (ls.canSteer && !tr.stopped) {
      waiting = (this.queues.get(ls.sessionId) ?? []).some((q) => q.steering);
    }
    if (waiting) {
      const done = [...tr.earlier, tr.t];
      tr.earlier = [];
      tr.t = this.newTranscript(ls.sessionId);
      for (const t of done) {
        t.finish();
        this.flush(t, true);
      }
      this.recordLastUUID(ls, lastUuid);
      return;
    }
    ls.turn = undefined;
    const hadPending = clearPermissionsLocked(ls);
    if (hadPending) emitPending(this, ls);
    await this.finishTurn(ls, tr, lastUuid);
  }

  /**
   * Saves a finished turn's replies, records its outcome and starts the next queued message,
   * unless the user stopped the turn or it failed.
   */
  async finishTurn(ls: liveSession, tr: turn, lastUuid: string): Promise<void> {
    const id = ls.sessionId;
    if (tr.stopped || tr.interrupted) tr.t.apply({ kind: EventError, text: "Stopped" });
    for (const e of tr.earlier) {
      e.finish();
      this.flush(e, true);
    }
    tr.t.finish();
    this.flush(tr.t, true);
    const outcome = tr.t.outcome(tr.stopped);
    this.finishSession(id, ls.providerSessionId, outcome, tr.gotOutput, tr.ctxTokens, tr.ctxWindow, lastUuid);
    this.emit(EventChatStatus, { sessionId: id, running: false } satisfies ChatStatus);

    let next: queued | undefined;
    const q = this.queues.get(id) ?? [];
    if (q.length > 0 && (tr.interrupted || (!tr.stopped && outcome !== StatusError)) && !q[0].steering) {
      next = q.shift();
    }
    this.emitQueue(id);
    if (next) {
      try {
        await this.start(id, next.id, next.text, next.files);
      } catch {
        this.requeue(id, next);
      }
    }
    if (ls.providerId === "copilot") void this.usage.refreshCopilot();
    this.touch(ls);
  }

  /** Cleans up after a conversation ended (its process exited or was closed). */
  async connClosed(ls: liveSession): Promise<void> {
    ls.dead = true;
    if (this.live.get(ls.sessionId) === ls) this.live.delete(ls.sessionId);
    if (ls.idle) clearTimeout(ls.idle);
    const tr = ls.turn;
    ls.turn = undefined;
    const hadPending = clearPermissionsLocked(ls);
    const hadTasks = ls.tasks.length > 0;
    ls.tasks = [];
    if (hadPending) emitPending(this, ls);
    if (hadTasks) this.emit(EventChatTasks, { sessionId: ls.sessionId, tasks: [] } satisfies ChatTasks);
    if (tr) await this.finishTurn(ls, tr, "");
  }

  /** Shows a line in the chat between replies (a compaction, a finished task). */
  addEvent(ls: liveSession, kind: string, text: string): void {
    const tr = ls.turn;
    if (tr) this.flush(tr.t, true);
    const msg: Message = { id: randomUUID(), sessionId: ls.sessionId, role: "event", createdAt: stamp(), parts: [{ type: kind, text }] };
    this.store.saveMessage(msg);
    this.emit(EventChatMessage, msg);
    if (tr) {
      tr.earlier.push(tr.t);
      tr.t = this.newTranscript(ls.sessionId);
    }
  }

  taskDescription(ls: liveSession, t: Task): string {
    return ls.tasks.find((x) => x.id === t.id)?.description ?? "";
  }

  /** Stops one background task. */
  async StopTask(sessionId: string, taskId: string): Promise<void> {
    const ls = this.live.get(sessionId);
    if (!ls) throw new Error("no running conversation");
    await ls.conn.control("stop_task", { task_id: taskId }, AbortSignal.timeout(10_000));
  }

  /** Returns every session's running background tasks. */
  Tasks(): ChatTasks[] {
    const out: ChatTasks[] = [];
    for (const [id, ls] of this.live) {
      if (ls.tasks.length > 0) out.push({ sessionId: id, tasks: [...ls.tasks] });
    }
    return out;
  }

  /**
   * Stores a permission mode the provider switched to on its own (leaving plan mode after a
   * plan is approved).
   */
  recordMode(ls: liveSession, mode: string): void {
    ls.settings.mode = mode;
    let fresh: Session;
    try {
      fresh = this.store.session(ls.sessionId);
    } catch {
      return;
    }
    if (fresh.mode === mode || fresh.providerSessionId !== ls.providerSessionId) return;
    fresh.mode = mode;
    this.store.updateSession(fresh);
    this.emit(EventSessionUpdated, fresh);
  }

  /** Stores the fast mode state the provider reported, when it changed. */
  recordFast(sessionId: string, state: string, reason: string): void {
    let fresh: Session;
    try {
      fresh = this.store.session(sessionId);
    } catch {
      return;
    }
    if (fresh.fastState === state && fresh.fastOffReason === reason) return;
    fresh.fastState = state;
    fresh.fastOffReason = reason;
    this.store.updateSession(fresh);
    this.emit(EventSessionUpdated, fresh);
  }

  recordLastUUID(ls: liveSession, lastUuid: string): void {
    if (lastUuid === "") return;
    let fresh: Session;
    try {
      fresh = this.store.session(ls.sessionId);
    } catch {
      return;
    }
    if (fresh.providerSessionId !== ls.providerSessionId || fresh.lastUuid === lastUuid) return;
    fresh.lastUuid = lastUuid;
    this.store.updateSession(fresh);
  }

  /** Removes a steered message from the queue once the agent has taken it in. */
  takeSteered(sessionId: string, id: string): queued | undefined {
    const i = this.queuedIndex(sessionId, id);
    if (i < 0) return undefined;
    const [q] = (this.queues.get(sessionId) as queued[]).splice(i, 1);
    this.emitQueue(sessionId);
    return q;
  }

  /**
   * Records the turn outcome (and bumps updatedAt for "time ago"). Once the provider produced
   * output its session exists, so later turns resume it. Context usage is kept from earlier
   * turns when this one did not report it.
   */
  finishSession(
    id: string, providerSessionId: string, status: string, gotOutput: boolean, ctxTokens: number, ctxWindow: number, lastUuid: string,
  ): void {
    let fresh: Session;
    try {
      fresh = this.store.session(id);
    } catch {
      return;
    }
    fresh.lastStatus = status;
    fresh.contextTokens = ctxTokens || fresh.contextTokens;
    fresh.contextWindow = ctxWindow || fresh.contextWindow;
    if (fresh.providerSessionId === providerSessionId) {
      if (gotOutput) {
        fresh.started = true;
        fresh.forkFrom = "";
        fresh.resumeAt = "";
      } else if (fresh.forkFrom !== "" && fresh.resumeAt !== "" && status === StatusError) {
        // The conversation couldn't be cut at that point (it was compacted since): the next
        // message forks the whole conversation instead.
        fresh.resumeAt = "";
      }
      if (lastUuid !== "") fresh.lastUuid = lastUuid;
    }
    this.store.updateSession(fresh);
    this.emit(EventSessionUpdated, fresh);
  }

  /** Emits the transcript if it changed; persist also writes it to the store. */
  flush(t: transcript, persist: boolean): void {
    const { msg, changed } = t.snapshot();
    if (!changed && !persist) return;
    if (msg.parts.length === 0) return;
    this.emit(EventChatMessage, msg);
    if (persist) this.store.saveMessage(msg);
  }

  /**
   * Returns a divider message when this turn runs on another provider or model than the
   * session's previous turn.
   */
  modelSwitch(sess: Session): Message | undefined {
    if (sess.turnProvider === "" || (sess.turnProvider === sess.provider && sess.turnModel === sess.model)) return undefined;
    const withProvider = sess.turnProvider !== sess.provider;
    const from = this.modelLabel(sess.turnProvider, sess.turnModel, withProvider);
    const to = this.modelLabel(sess.provider, sess.model, withProvider);
    return {
      id: randomUUID(), sessionId: sess.id, role: "event", createdAt: stamp(),
      parts: [{ type: "model-switch", text: from + " → " + to }],
    };
  }

  /** Names a model as the picker does, with its provider when that changed too. */
  modelLabel(providerId: string, model: string, withProvider: boolean): string {
    let label = model;
    let name = providerId;
    const p = this.providers.get(providerId);
    if (p) {
      const info = p.info();
      name = info.name;
      if (info.accountNo > 0) name += " (" + (info.account || `account ${info.accountNo}`) + ")";
      for (const m of info.models ?? []) {
        if (m.id === model) label = m.label;
      }
    }
    return withProvider ? name + " · " + label : label;
  }

  /** Decodes and stores uploaded files for a session. */
  saveAttachments(sessionId: string, inputs: AttachmentInput[]): Attachment[] {
    const out: Attachment[] = [];
    for (const a of inputs) {
      const data = decodeBase64(a.data ?? "");
      if (!data) throw new Error(`${a.name}: invalid data`);
      out.push(this.files.save(sessionId, a.name, a.mimeType, data));
    }
    return out;
  }

  // ---- permissions ----

  /** Returns every session's open requests. */
  Pending(): ChatPending[] {
    return pending(this);
  }

  /** Answers an open request. */
  Respond(sessionId: string, requestId: string, answer: PermissionAnswer): Promise<void> {
    return respond(this, sessionId, requestId, answer);
  }

  /**
   * Returns the slash commands a session can run. Claude Code reports them when a
   * conversation opens, so this opens one when none is known for the folder yet.
   */
  Commands(sessionId: string): Promise<Command[]> {
    return commands(this, sessionId);
  }

  // ---- rewind ----

  /** Starts a fresh provider conversation in the chat (/clear) and empties the chat. */
  Clear(sessionId: string): Promise<void> {
    return clear(this, sessionId);
  }

  /**
   * Goes back to just before a user message. With conversation, the message and everything
   * after it leave the chat and the agent's context; with files, the agent's file changes
   * since then are undone.
   */
  Rewind(sessionId: string, messageId: string, conversation: boolean, files: boolean): Promise<RewindResult> {
    return rewind(this, sessionId, messageId, conversation, files);
  }

  /** Lists the files a rewind to the message would restore. */
  RewindPreview(sessionId: string, messageId: string): Promise<string[]> {
    return rewindPreview(this, sessionId, messageId);
  }

  /**
   * Starts a new chat with the conversation up to just before a user message. The original
   * chat is left as it is.
   */
  Fork(sessionId: string, messageId: string): ForkResult {
    return fork(this, sessionId, messageId);
  }
}

function isClearCommand(prompt: string): boolean {
  switch (prompt.toLowerCase()) {
    case "/clear":
    case "/new":
    case "/reset":
      return true;
  }
  return false;
}

function taskLine(desc: string, t: Task): string {
  let verb = "finished";
  switch (t.status) {
    case "failed":
      verb = "failed";
      break;
    case "stopped":
      verb = "stopped";
      break;
  }
  const name = desc || t.summary || "Background task";
  return `${name} · ${verb}`;
}

function imageExt(mime: string): string {
  switch (mime) {
    case "image/jpeg":
      return ".jpg";
    case "image/gif":
      return ".gif";
    case "image/webp":
      return ".webp";
  }
  return ".png";
}

function userMessage(sessionId: string, id: string, prompt: string, saved: Attachment[]): Message {
  const parts = attachmentParts(saved);
  if (prompt !== "") parts.push({ type: "text", text: prompt });
  return { id, sessionId, role: "user", parts, createdAt: stamp() };
}

function attachmentParts(saved: Attachment[]): Part[] {
  return saved.map((a) => ({ type: "attachment", fileName: a.name, filePath: a.path, mimeType: a.mimeType, url: a.url }));
}

function providerAttachments(saved: Attachment[]): ProviderAttachment[] {
  return saved.map((a) => ({ name: a.name, mimeType: a.mimeType, path: a.path, isImage: isImage(a) }));
}

function promptText(text: string): string {
  return text === "" ? "See the attached files." : text;
}

/** Strict standard base64, or undefined when invalid. */
function decodeBase64(s: string): Buffer | undefined {
  if (s.length % 4 !== 0 || !/^[A-Za-z0-9+/]*={0,2}$/.test(s)) return undefined;
  return Buffer.from(s, "base64");
}

let lastStamp = 0;

/** The current time in ms, strictly increasing: messages sort in the order made. */
export function stamp(): number {
  lastStamp = Math.max(lastStamp + 1, Date.now());
  return lastStamp;
}

function titleFrom(prompt: string): string {
  const line = prompt.split("\n", 1)[0].trim();
  const r = Array.from(line);
  if (r.length > 48) return r.slice(0, 48).join("") + "…";
  return line;
}
