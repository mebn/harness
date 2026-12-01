import fs from "node:fs";
import path from "node:path";
import { command, EnvNative, EnvWSL, isWindows, lookPath, normalize, shellCommand, type Cmd, type Env } from "./platform";

/** Explains how to make administrator terminals and chats possible. */
export const ErrNoElevation = new Error(
  "running as administrator needs sudo for Windows (Settings › System › " +
    "For developers › Enable sudo, set to Inline) or gsudo (winget install gerardog.gsudo)",
);

/**
 * Returns a Windows shell that runs as administrator inside the same terminal. An elevated
 * process can't simply be started in our pseudo-terminal, so this goes through sudo for
 * Windows in inline mode, or gsudo: both show the UAC prompt and then attach the elevated
 * shell to the current console. Throws ErrNoElevation when neither is available.
 */
export function adminShellCommand(dir: string): { name: string; args: string[] } {
  const shell = shellCommand(EnvNative, dir);
  return adminCommand(dir, shell.name, ...shell.args);
}

/**
 * command for an agent CLI, run as administrator when admin is set (native Windows only; WSL
 * commands ignore it). Its stdin and stdout stay pipes to this process.
 */
export function agentCommand(
  signal: AbortSignal | undefined,
  env: Env,
  dir: string,
  admin: boolean,
  name: string,
  ...args: string[]
): Cmd {
  if (!admin || normalize(env) === EnvWSL) return command(signal, env, dir, name, ...args);
  const wrapped = adminCommand(dir, name, ...args);
  let a = wrapped.args;
  // The agent needs the environment set on cmd (its config directory, for one); sudo for
  // Windows passes it on only when asked (gsudo does by default).
  if (path.basename(wrapped.name).toLowerCase() === "sudo.exe") a = ["--preserve-env", ...a];
  return { path: wrapped.name, args: a, dir, signal };
}

/**
 * Wraps a native Windows command so it runs as administrator in dir, after a UAC prompt,
 * keeping the caller's console or pipes for its input and output.
 */
export function adminCommand(dir: string, name: string, ...args: string[]): { name: string; args: string[] } {
  if (!isWindows()) throw new Error("running as administrator is only available on Windows");
  const found = lookPath(name);
  if (found) name = found; // the elevated side may not search the same PATH
  const sudo = path.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "sudo.exe");
  if (fs.existsSync(sudo)) return { name: sudo, args: ["--inline", "--chdir", dir, name, ...args] };
  const gsudo = lookPath("gsudo");
  if (gsudo) return { name: gsudo, args: [name, ...args] }; // gsudo keeps the working directory
  throw ErrNoElevation;
}
