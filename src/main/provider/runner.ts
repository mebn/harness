import type { ChildProcess } from "node:child_process";
import readline from "node:readline";
import type { Readable, Writable } from "node:stream";
import { start, type Cmd } from "../platform/platform";
import type { Event } from "./provider";

/** lineParser turns one stdout line into zero or more events. */
export type lineParser = (line: string, emit: (e: Event) => void) => void;

/** TailBuffer keeps the last 8KB written to it. */
export class TailBuffer {
  private buf: Buffer = Buffer.alloc(0);

  write(p: Buffer | string): number {
    const b = typeof p === "string" ? Buffer.from(p) : p;
    this.buf = Buffer.concat([this.buf, b]);
    if (this.buf.length > 8192) this.buf = this.buf.subarray(this.buf.length - 8192);
    return b.length;
  }

  toString(): string {
    return this.buf.toString("utf8");
  }
}

/**
 * EventQueue is an unbounded stream of values with one reader: push adds a value (dropped once closed), close ends the stream after the
 * values already queued, and iterating with for await reads them in order.
 */
export class EventQueue<T> implements AsyncIterable<T> {
  private items: T[] = [];
  private waiters: ((r: IteratorResult<T>) => void)[] = [];
  private ended = false;

  /** Queues v; returns false (dropping it) when the queue is closed. */
  push(v: T): boolean {
    if (this.ended) return false;
    const w = this.waiters.shift();
    if (w) w({ value: v, done: false });
    else this.items.push(v);
    return true;
  }

  close(): void {
    if (this.ended) return;
    this.ended = true;
    for (const w of this.waiters.splice(0)) w({ value: undefined, done: true });
  }

  get closed(): boolean {
    return this.ended;
  }

  next(): Promise<IteratorResult<T>> {
    if (this.items.length > 0) return Promise.resolve({ value: this.items.shift() as T, done: false });
    if (this.ended) return Promise.resolve({ value: undefined, done: true });
    return new Promise((resolve) => this.waiters.push(resolve));
  }

  [Symbol.asyncIterator](): AsyncIterator<T> {
    return { next: () => this.next() };
  }
}

/** contextError is the error for an aborted signal: "context canceled" or "context deadline exceeded". */
export function contextError(signal: AbortSignal): Error {
  const r: unknown = signal.reason;
  if (r instanceof Error && r.name === "TimeoutError") return new Error("context deadline exceeded");
  return new Error("context canceled");
}

/** withTimeout is a signal that aborts with parent or after ms (context.WithTimeout). */
export function withTimeout(parent: AbortSignal, ms: number): AbortSignal {
  return AbortSignal.any([parent, AbortSignal.timeout(ms)]);
}

/** untilAborted waits for p, or rejects with the context's error once signal aborts. */
export function untilAborted<T>(p: Promise<T>, signal: AbortSignal): Promise<T> {
  if (signal.aborted) return Promise.reject(contextError(signal));
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(contextError(signal));
    signal.addEventListener("abort", onAbort, { once: true });
    p.then(
      (v) => {
        signal.removeEventListener("abort", onAbort);
        resolve(v);
      },
      (e: unknown) => {
        signal.removeEventListener("abort", onAbort);
        reject(e);
      },
    );
  });
}

/** Pending is a request waiting for its reply. */
export interface Pending {
  resolve: (raw: unknown) => void;
  reject: (err: Error) => void;
}

/** pending returns a promise with its resolve and reject (a reply channel). */
export function pending(): { promise: Promise<unknown>; reply: Pending } {
  let reply!: Pending;
  const promise = new Promise<unknown>((resolve, reject) => {
    reply = { resolve, reject };
  });
  return { promise, reply };
}

/** AgentProcess is a running agent CLI speaking line-delimited JSON on stdin/stdout. */
export interface AgentProcess {
  /** Queues a line for stdin; lines go out in order without blocking callers. */
  write(line: string): void;
}

/**
 * startAgent starts cmd (its signal set to cancel, so cancelling kills it) and feeds each
 * stdout line that looks like a JSON object to onLine. Once stdout ends and the process has
 * exited, onExit gets the error it ended with (undefined on a clean exit): the tail of
 * stderr, or the exit error ("exit status N") when stderr is empty. A write that fails cancels.
 */
export async function startAgent(
  cmd: Cmd,
  tool: string,
  cancel: AbortController,
  onLine: (line: string) => void,
  onExit: (err: string | undefined) => void,
): Promise<AgentProcess> {
  cmd.signal = cancel.signal;
  const stderr = new TailBuffer();
  let child: ChildProcess;
  try {
    child = start(cmd);
    await new Promise<void>((resolve, reject) => {
      child.once("spawn", resolve);
      child.once("error", reject);
    });
  } catch (err) {
    throw new Error(`start ${tool}: ${err instanceof Error ? err.message : String(err)}`);
  }
  const stdin = child.stdin as Writable;
  const stdout = child.stdout as Readable;
  child.stderr?.on("data", (b: Buffer) => stderr.write(b));
  child.on("error", () => {}); // reported through close
  stdin.on("error", () => cancel.abort());
  cancel.signal.addEventListener("abort", () => stdin.end(), { once: true });

  const read = new Promise<void>((resolve) => {
    const rl = readline.createInterface({ input: stdout, crlfDelay: Infinity });
    rl.on("line", (raw) => {
      const line = raw.trim();
      if (line.startsWith("{")) onLine(line);
    });
    rl.on("close", resolve);
  });
  const exited = new Promise<{ code: number | null; signal: NodeJS.Signals | null }>((resolve) =>
    child.once("close", (code, signal) => resolve({ code, signal })),
  );
  void Promise.all([read, exited]).then(([, { code, signal }]) => {
    if (code === 0) {
      onExit(undefined);
      return;
    }
    // "exit status N"; the tail of stderr says more when there is one.
    const exitErr = code === null ? "signal: " + (signal ?? "killed") : "exit status " + code;
    let msg = stderr.toString().trim();
    if (msg === "") msg = exitErr;
    onExit(msg);
  });

  return {
    write(line: string) {
      if (!cancel.signal.aborted && stdin.writable) stdin.write(line);
    },
  };
}
