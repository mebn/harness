// Package platform hides OS differences: where commands run (native or WSL),
// how paths translate between Windows and Linux, and which shell to use.
import { execFileSync, spawn, type ChildProcess, type StdioOptions } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

/** The execution environment for a project: "native" or "wsl". */
export type Env = string;

export const EnvNative: Env = "native";
export const EnvWSL: Env = "wsl";

/** Returns a valid Env, falling back to native when WSL is unusable. */
export function normalize(e: Env): Env {
  if (e === EnvWSL && hasWSL()) return EnvWSL;
  return EnvNative;
}

export function isWindows(): boolean {
  return process.platform === "win32";
}

let wslOK: boolean | undefined;

/** Reports whether WSL is installed with at least one distro. Checked once, then cached. */
export function hasWSL(): boolean {
  if (wslOK === undefined) {
    wslOK = false;
    if (isWindows()) {
      try {
        const out = execFileSync("wsl.exe", ["--list", "--quiet"], {
          windowsHide: true,
          stdio: ["ignore", "pipe", "ignore"],
          timeout: 15_000,
        });
        // wsl.exe emits UTF-16; any non-NUL, non-space byte means a distro exists.
        wslOK = out.toString("latin1").replaceAll("\x00", "").trim() !== "";
      } catch {
        wslOK = false;
      }
    }
  }
  return wslOK;
}

/**
 * Infers where a folder's tools run: folders stored inside a WSL distro (\\wsl.localhost\...
 * or \\wsl$\...) run in WSL, everything else natively.
 */
export function envForPath(p: string): Env {
  const { distro } = toWSLPath(p);
  if (distro !== "" && hasWSL()) return EnvWSL;
  return EnvNative;
}

/** Returns how a host path is spelled inside env (e.g. /mnt/c/... in WSL). */
export function pathFor(env: Env, hostPath: string): string {
  if (normalize(env) === EnvWSL) return toWSLPath(hostPath).linuxPath;
  return hostPath;
}

/**
 * Converts a Windows path to a Linux path inside WSL. UNC paths (\\wsl.localhost\Distro\...
 * or \\wsl$\Distro\...) also yield the distro.
 */
export function toWSLPath(p: string): { distro: string; linuxPath: string } {
  const clean = p.replaceAll("/", "\\");
  const lower = clean.toLowerCase();
  for (const prefix of ["\\\\wsl.localhost\\", "\\\\wsl$\\"]) {
    if (lower.startsWith(prefix)) {
      const rest = clean.slice(prefix.length);
      const i = rest.indexOf("\\");
      const distro = i < 0 ? rest : rest.slice(0, i);
      let linuxPath = "/";
      if (i >= 0) linuxPath += rest.slice(i + 1).replaceAll("\\", "/");
      return { distro, linuxPath };
    }
  }
  if (clean.length >= 2 && clean[1] === ":") {
    const drive = clean.slice(0, 1).toLowerCase();
    return { distro: "", linuxPath: "/mnt/" + drive + clean.slice(2).replaceAll("\\", "/") };
  }
  return { distro: "", linuxPath: isWindows() ? p.replaceAll("\\", "/") : p };
}

/**
 * A command ready to run: a program, its arguments, folder and environment. Run it with start, run or
 * the helpers below; they hide the console window on Windows.
 */
export interface Cmd {
  /** The program to run. */
  path: string;
  /** Its arguments, without the program itself. */
  args: string[];
  /** Working directory; "" means this process's. */
  dir: string;
  /** The environment as KEY=VALUE entries; undefined means this process's. */
  env?: string[];
  /** Kills the process when aborted. */
  signal?: AbortSignal;
}

function newCmd(signal: AbortSignal | undefined, name: string, args: string[], dir: string): Cmd {
  return { path: name, args, dir, signal };
}

/**
 * Builds a non-interactive command that runs `name args...` in dir. For WSL it goes through
 * a login shell so the user's PATH (nvm, ~/.local/bin) applies.
 */
export function command(signal: AbortSignal | undefined, env: Env, dir: string, name: string, ...args: string[]): Cmd {
  if (normalize(env) === EnvWSL) return newCmd(signal, "wsl.exe", wslArgs(dir, name, ...args), "");
  return newCmd(signal, name, args, dir);
}

/**
 * Runs a system binary (e.g. git) without a login shell. Use it when the output is parsed,
 * so shell startup output can't get mixed in.
 */
export function directCommand(signal: AbortSignal | undefined, env: Env, dir: string, name: string, ...args: string[]): Cmd {
  if (normalize(env) === EnvWSL) {
    const { distro, linuxPath } = toWSLPath(dir);
    const wargs: string[] = [];
    if (distro !== "") wargs.push("-d", distro);
    wargs.push("--cd", linuxPath, "-e", name);
    return newCmd(signal, "wsl.exe", [...wargs, ...args], "");
  }
  return newCmd(signal, name, args, dir);
}

/** Builds `wsl.exe` arguments; `exec "$0" "$@"` passes args without re-quoting. */
export function wslArgs(dir: string, name: string, ...args: string[]): string[] {
  const { distro, linuxPath } = toWSLPath(dir);
  const out: string[] = [];
  if (distro !== "") out.push("-d", distro);
  out.push("--cd", linuxPath, "-e", "bash", "-lic", 'exec "$0" "$@"', name);
  return [...out, ...args];
}

/** Returns the interactive shell to launch in a terminal. */
export function shellCommand(env: Env, dir: string): { name: string; args: string[] } {
  if (normalize(env) === EnvWSL) {
    const { distro, linuxPath } = toWSLPath(dir);
    const args: string[] = [];
    if (distro !== "") args.push("-d", distro);
    args.push("--cd", linuxPath);
    return { name: "wsl.exe", args };
  }
  if (isWindows()) {
    const p = lookPath("pwsh.exe");
    if (p) return { name: p, args: ["-NoLogo"] };
    return { name: "powershell.exe", args: ["-NoLogo"] };
  }
  const sh = process.env.SHELL;
  if (sh) return { name: sh, args: ["-l"] };
  return { name: "/bin/sh", args: [] };
}

/** This process's environment as KEY=VALUE entries. */
export function environ(): string[] {
  const out: string[] = [];
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined) out.push(k + "=" + v);
  }
  return out;
}

/**
 * Sets an environment variable for cmd (on top of this process's environment when cmd has
 * none yet), as addEnv does.
 */
export function setEnv(cmd: Cmd, env: Env, key: string, value: string, isPath: boolean): void {
  cmd.env = addEnv(cmd.env ?? environ(), env, key, value, isPath);
}

/**
 * Adds key=value to an environment (a new array is returned). For WSL the key is also named
 * in WSLENV so it crosses into the distro; isPath translates a Windows path to its /mnt/...
 * form on the way.
 */
export function addEnv(vars: string[], env: Env, key: string, value: string, isPath: boolean): string[] {
  const out = [...vars, key + "=" + value];
  if (normalize(env) !== EnvWSL) return out;
  const flag = isPath ? "/p" : "/u";
  let wslenv = "";
  for (const kv of out) {
    if (kv.length > 7 && kv.slice(0, 7).toUpperCase() === "WSLENV=") wslenv = kv.slice(7);
  }
  if (wslenv !== "") wslenv += ":";
  out.push("WSLENV=" + wslenv + key + flag);
  return out;
}

/**
 * Turns KEY=VALUE entries into an environment object; later entries win, case-insensitively
 * on Windows.
 */
export function envObject(vars: string[]): NodeJS.ProcessEnv {
  const out: NodeJS.ProcessEnv = {};
  const keys = new Map<string, string>();
  for (const kv of vars) {
    const i = kv.indexOf("=", 1); // Windows has entries like "=C:=C:\\"
    if (i < 0) continue;
    const k = kv.slice(0, i);
    if (isWindows()) {
      const prev = keys.get(k.toUpperCase());
      if (prev !== undefined) delete out[prev];
      keys.set(k.toUpperCase(), k);
    }
    out[k] = kv.slice(i + 1);
  }
  return out;
}

/**
 * Starts cmd (stdio defaults to pipes) with no console window. On Windows a bare name is
 * looked up with PATHEXT, and batch files (npm's .cmd shims) run
 * through cmd.exe, which Node won't do by itself.
 */
export function start(cmd: Cmd, stdio: StdioOptions = "pipe"): ChildProcess {
  let file = cmd.path;
  let args = cmd.args;
  let verbatim = false;
  if (isWindows()) {
    if (!file.includes("/") && !file.includes("\\")) file = lookPath(file) ?? file;
    const ext = path.extname(file).toLowerCase();
    if (ext === ".cmd" || ext === ".bat") {
      const line = [escapeCmdCommand(file), ...args.map(escapeCmdArgument)].join(" ");
      args = ["/d", "/s", "/c", `"${line}"`];
      file = process.env.ComSpec || "cmd.exe";
      verbatim = true;
    }
  }
  return spawn(file, args, {
    cwd: cmd.dir || undefined,
    env: cmd.env ? envObject(cmd.env) : process.env,
    signal: cmd.signal,
    windowsHide: true,
    windowsVerbatimArguments: verbatim,
    stdio,
  });
}

// Quoting for a command line that cmd.exe parses before the program does (as cross-spawn does).
const cmdMetaChars = /([()\][%!^"`<>&|;, *?])/g;

function escapeCmdCommand(s: string): string {
  return s.replace(cmdMetaChars, "^$1");
}

function escapeCmdArgument(s: string): string {
  s = s.replace(/(\\*)"/g, '$1$1\\"').replace(/(\\*)$/, "$1$1");
  return `"${s}"`.replace(cmdMetaChars, "^$1");
}

/** What a finished command printed and how it ended. */
export interface CmdResult {
  stdout: Buffer;
  /** Empty when combined output was asked for (it is in stdout then). */
  stderr: Buffer;
  /** The exit code; null when it was killed or never started. */
  code: number | null;
  /** Set when it failed to start, was killed, or exited non-zero ("exit status N"). */
  error?: Error;
}

/**
 * Runs cmd to completion. Never rejects: a failure is in the result's error, with whatever
 * output came before it. With combined, stderr
 * goes into stdout as it arrives.
 */
export function run(cmd: Cmd, opts: { combined?: boolean; input?: string | Buffer } = {}): Promise<CmdResult> {
  return new Promise((resolve) => {
    const out: Buffer[] = [];
    const err: Buffer[] = [];
    let child: ChildProcess;
    try {
      child = start(cmd, [opts.input !== undefined ? "pipe" : "ignore", "pipe", "pipe"]);
    } catch (e) {
      resolve({ stdout: Buffer.alloc(0), stderr: Buffer.alloc(0), code: null, error: e as Error });
      return;
    }
    let spawnError: Error | undefined;
    child.stdout?.on("data", (b: Buffer) => out.push(b));
    child.stderr?.on("data", (b: Buffer) => (opts.combined ? out : err).push(b));
    child.on("error", (e) => {
      spawnError ??= e;
    });
    if (opts.input !== undefined && child.stdin) {
      child.stdin.on("error", () => {});
      child.stdin.end(opts.input);
    }
    child.on("close", (code, signal) => {
      let error = spawnError;
      if (!error && code !== 0) {
        error = new Error(code === null ? "signal: " + (signal ?? "killed") : "exit status " + code);
      }
      resolve({ stdout: Buffer.concat(out), stderr: Buffer.concat(err), code, error });
    });
  });
}

/** An AbortSignal that fires after ms, or when parent does. */
export function timeoutSignal(ms: number, parent?: AbortSignal): AbortSignal {
  const t = AbortSignal.timeout(ms);
  return parent ? AbortSignal.any([parent, t]) : t;
}

/**
 * Finds an executable on PATH (with PATHEXT on Windows; the current
 * folder isn't searched). Returns undefined when there is none.
 */
export function lookPath(name: string): string | undefined {
  const win = isWindows();
  const exts = win
    ? (process.env.PATHEXT || ".COM;.EXE;.BAT;.CMD").split(";").filter(Boolean).map((e) => e.toLowerCase())
    : [""];
  const candidates = (base: string): string[] => {
    if (!win) return [base];
    const list: string[] = [];
    const ext = path.extname(base).toLowerCase();
    if (ext !== "") list.push(base);
    for (const e of exts) list.push(base + e);
    return list;
  };
  const check = (p: string): boolean => {
    try {
      const st = fs.statSync(p);
      if (st.isDirectory()) return false;
      if (!win) fs.accessSync(p, fs.constants.X_OK);
      return true;
    } catch {
      return false;
    }
  };
  if (name.includes("/") || (win && name.includes("\\"))) {
    return candidates(name).find(check);
  }
  for (const dir of (process.env.PATH || process.env.Path || "").split(path.delimiter)) {
    if (!dir) continue;
    const found = candidates(path.join(dir, name)).find(check);
    if (found) return found;
  }
  return undefined;
}
