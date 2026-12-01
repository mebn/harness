import {
  EventError,
  EventInputTaken,
  EventTurnEnd,
  UnsupportedError,
  type Conn,
  type Event,
  type Input,
  type OpenRequest,
  type Request,
  type Settings,
} from "./provider";
import { EventQueue } from "./runner";

/**
 * turnRunner runs one turn as its own process and streams its events until it exits.
 * Throwing (or rejecting) reports the turn as failed to start.
 */
export type turnRunner = (signal: AbortSignal, req: Request) => Promise<AsyncIterable<Event>> | AsyncIterable<Event>;

/**
 * TurnConn is a Conn for providers that run a process per turn. It can't take messages
 * mid-turn and never starts turns on its own.
 */
class TurnConn implements Conn {
  private ctl = new AbortController();
  private queue = new EventQueue<Event>();
  private turns = new Set<Promise<void>>();
  private settings: Settings;
  private resume: boolean;
  /** Set while a turn runs. */
  private turnCancel: AbortController | null = null;
  private closed = false;

  constructor(
    private run: turnRunner,
    private base: OpenRequest,
    parent?: AbortSignal,
  ) {
    this.settings = { model: base.model, effort: base.effort, mode: base.mode, fast: base.fast };
    this.resume = !!base.resume;
    const done = () => {
      this.closed = true;
      void Promise.allSettled([...this.turns]).then(() => this.queue.close());
    };
    if (parent) {
      if (parent.aborted) this.ctl.abort();
      else parent.addEventListener("abort", () => this.ctl.abort(), { once: true });
    }
    if (this.ctl.signal.aborted) done();
    else this.ctl.signal.addEventListener("abort", done, { once: true });
  }

  events(): AsyncIterable<Event> {
    return this.queue;
  }

  private emit(e: Event): void {
    if (!this.ctl.signal.aborted) this.queue.push(e);
  }

  async send(input: Input): Promise<void> {
    if (this.closed) throw new Error("conversation closed");
    if (this.turnCancel) throw new Error("a turn is already running");
    const turn = new AbortController();
    const signal = AbortSignal.any([this.ctl.signal, turn.signal]);
    this.turnCancel = turn;
    const req: Request = {
      prompt: input.prompt,
      dir: this.base.dir,
      env: this.base.env,
      ...this.settings,
      sessionId: this.base.sessionId,
      attachments: input.attachments ?? [],
      resume: this.resume,
    };
    const p = (async () => {
      this.emit({ kind: EventInputTaken, inputId: input.id });
      let gotOutput = false;
      try {
        const events = await this.run(signal, req);
        for await (const e of events) {
          gotOutput = gotOutput || e.kind !== EventError;
          this.emit(e);
        }
      } catch (err) {
        this.emit({ kind: EventError, text: err instanceof Error ? err.message : String(err) });
      }
      this.turnCancel = null;
      if (gotOutput) this.resume = true;
      turn.abort();
      this.emit({ kind: EventTurnEnd });
    })();
    this.turns.add(p);
    void p.finally(() => this.turns.delete(p));
  }

  async apply(s: Settings): Promise<void> {
    this.settings = { ...s };
  }

  async interrupt(): Promise<void> {
    this.turnCancel?.abort();
  }

  async respond(): Promise<void> {
    throw new UnsupportedError();
  }

  async control(): Promise<unknown> {
    throw new UnsupportedError();
  }

  close(): void {
    this.ctl.abort();
  }
}

/** openPerTurn returns a Conn that runs each turn with run (used by tests and simple providers). */
export function openPerTurn(req: OpenRequest, run: turnRunner, signal?: AbortSignal): Conn {
  return new TurnConn(run, req, signal);
}
