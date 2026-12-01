import { randomUUID } from "node:crypto";
import os from "node:os";
import path from "node:path";
import * as pty from "node-pty";
import {
  adminShellCommand,
  EnvNative,
  envObject,
  EnvWSL,
  environ,
  hasChildProcesses,
  isWindows,
  lookPath,
  normalize,
  shellCommand,
  type Env,
} from "../platform";
import type { Store } from "../store/store";
import { EventTermData, EventTermExit, type Emitter, type TermData, type TermExit } from "./events";
import { locate } from "./location";

/** Runs interactive shells in pseudo-terminals. */
export class TerminalService {
  private terms = new Map<string, pty.IPty>();
  /** The shell's process id, for shells whose commands can be seen (native, not as admin). */
  private pids = new Map<string, number>();

  constructor(
    private store: Store,
    private emit: Emitter,
  ) {}

  /**
   * Opens a shell in the project's folder or its worktree (or home if projectID is empty).
   * With admin (Windows only) the shell runs as administrator, after a UAC prompt.
   */
  async Start(projectID: string, worktree: string, admin: boolean, cols: number, rows: number): Promise<string> {
    let dir = os.homedir();
    let env: Env = EnvNative;
    if (projectID !== "") {
      const loc = await locate(this.store, projectID, worktree);
      dir = loc.dir;
      env = loc.env;
    }

    let { name, args } = shellCommand(env, dir);
    if (admin) {
      if (normalize(env) !== EnvNative) throw new Error("administrator terminals are only available for Windows folders");
      ({ name, args } = adminShellCommand(dir));
    }
    // A WSL shell's commands run inside the distro, and an admin shell sits behind sudo: their
    // processes can't be told apart from the shell's own here.
    const track = normalize(env) === EnvNative && !admin;
    return this.spawn(name, args, dir, env, terminalEnv(), track, cols, rows);
  }

  /**
   * Runs one command (not a shell) in a terminal, in the home folder of env, with the
   * environment vars (undefined = a shell's). Its output streams like a shell's, and the
   * terminal closes when it exits.
   */
  startCommand(env: Env, name: string, args: string[], vars: string[] | undefined, cols: number, rows: number): string {
    const dir = os.homedir();
    if (normalize(env) === EnvWSL) {
      args = ["--cd", "~", "-e", "bash", "-lic", 'exec "$0" "$@"', name, ...args];
      name = "wsl.exe";
    } else if (isWindows()) {
      // Batch-file shims (npm installs) only run through cmd.
      const p = lookPath(name);
      if (p) {
        name = p;
        const ext = path.extname(p).toLowerCase();
        if (ext === ".cmd" || ext === ".bat") {
          args = ["/c", p, ...args];
          name = "cmd.exe";
        }
      }
    }
    return this.spawn(name, args, dir, env, vars ?? terminalEnv(), false, cols, rows);
  }

  /**
   * Starts name in a new pseudo-terminal, with the environment vars, and streams its output
   * as term:data events. track records its process id so Busy can look for child processes.
   */
  private spawn(
    name: string,
    args: string[],
    dir: string,
    env: Env,
    vars: string[],
    track: boolean,
    cols: number,
    rows: number,
  ): string {
    const sized = cols > 0 && rows > 0;
    const p = pty.spawn(name, args, {
      name: "xterm-256color",
      cols: sized ? cols : 80,
      rows: sized ? rows : 24,
      cwd: normalize(env) === EnvNative ? dir : undefined,
      env: envObject(vars) as { [key: string]: string },
      // Raw bytes where node-pty allows it (Windows always decodes UTF-8).
      ...(isWindows() ? {} : { encoding: null }),
    });

    const id = randomUUID();
    this.terms.set(id, p);
    if (track) this.pids.set(id, p.pid);

    p.onData((d: string | Buffer) => {
      const data = (typeof d === "string" ? Buffer.from(d, "utf8") : d).toString("base64");
      this.emit(EventTermData, { id, data } satisfies TermData);
    });
    p.onExit(() => {
      this.Close(id);
      this.emit(EventTermExit, { id } satisfies TermExit);
    });
    return id;
  }

  private get(id: string): pty.IPty {
    const p = this.terms.get(id);
    if (!p) throw new Error("terminal not found");
    return p;
  }

  Write(id: string, data: string): void {
    this.get(id).write(data);
  }

  Resize(id: string, cols: number, rows: number): void {
    this.get(id).resize(cols, rows);
  }

  /**
   * Returns the terminals among ids that are running a command (the shell has a child
   * process). Terminals where that can't be seen (WSL, administrator) are never busy.
   */
  async Busy(ids: string[] | null): Promise<string[]> {
    const tracked: [string, number][] = [];
    for (const id of ids ?? []) {
      const pid = this.pids.get(id);
      if (pid !== undefined) tracked.push([id, pid]);
    }
    const busy: string[] = [];
    await Promise.all(
      tracked.map(async ([id, pid]) => {
        if (await hasChildProcesses(pid)) busy.push(id);
      }),
    );
    return busy;
  }

  Close(id: string): void {
    const p = this.terms.get(id);
    this.terms.delete(id);
    this.pids.delete(id);
    if (p) {
      try {
        p.kill();
      } catch {
        // already gone
      }
    }
  }

  /** How many terminals are open. */
  count(): number {
    return this.terms.size;
  }

  /** Closes all shells on exit. */
  shutdown(): void {
    for (const id of [...this.terms.keys()]) this.Close(id);
  }
}

/**
 * The app's environment adjusted for an interactive xterm.js terminal. The app inherits
 * whatever launched it, which may be a tool that turns colours off (NO_COLOR) or sets TERM
 * for something else, and every shell would inherit that too.
 */
export function terminalEnv(): string[] {
  const drop = new Set(["NO_COLOR", "TERM", "COLORTERM"]);
  const env = environ().filter((kv) => {
    const i = kv.indexOf("=", 1);
    const name = i < 0 ? kv : kv.slice(0, i);
    return !drop.has(name.toUpperCase());
  });
  env.push("TERM=xterm-256color", "COLORTERM=truecolor");
  return env;
}
