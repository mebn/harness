import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import type { AgentAccount, AgentInstall, NewChatDefaults } from "@shared/agents";
import { command, directCommand, EnvNative, EnvWSL, hasWSL, lookPath, run } from "../platform";
import type { Registry } from "../provider";
import type { Store } from "../store/store";
import {
  accountDir,
  accountEnv,
  accountVars,
  addAccount,
  applyAccounts,
  listAccounts,
  loadAccounts,
  removeAccount,
  renameAccount,
} from "./accounts";
import { hasOption } from "./projects";
import { terminalEnv, type TerminalService } from "./terminal";

export type { AgentAccount, AgentInstall, NewChatDefaults } from "@shared/agents";

/** An agent CLI Harness can find, update and sign in to. */
export interface agentCLI {
  id: string;
  name: string;
  /** Arguments that update it in place. */
  update: string[];
  /** Arguments that sign in (interactive). */
  login: string[];
  /** Arguments that print the sign-in state, or undefined when the CLI has none. */
  status?: string[];
}

export const agentCLIs: agentCLI[] = [
  { id: "claude", name: "Claude Code", update: ["update"], login: ["auth", "login"], status: ["auth", "status", "--json"] },
  { id: "codex", name: "Codex", update: ["update"], login: ["login"], status: ["login", "status"] },
  // Copilot has no status command; its config file names the signed-in user.
  { id: "copilot", name: "GitHub Copilot", update: ["update"], login: ["login"] },
];

export function findCLI(id: string): agentCLI | undefined {
  return agentCLIs.find((c) => c.id === id);
}

const newChatDefaultsKey = "newChatDefaults";

/**
 * Finds the agent CLIs installed natively and in WSL, updates them and signs in (in a
 * terminal, as those are interactive), keeps each CLI's accounts, and the defaults for new
 * chats.
 */
export class AgentService {
  /** Makes the saved accounts providers in providers. */
  constructor(
    readonly store: Store,
    readonly providers: Registry,
    private terms: TerminalService,
    /** Holds the accounts' config directories. */
    readonly dataDir: string,
  ) {
    applyAccounts(this, loadAccounts(this));
  }

  /** Looks for every agent CLI natively and, on Windows, in WSL's default distro. */
  async Installs(): Promise<AgentInstall[]> {
    const signal = AbortSignal.timeout(45_000);
    const native = Promise.all(agentCLIs.map((c) => nativeInstall(signal, c)));
    let wsl: Promise<AgentInstall[]> | undefined;
    if (hasWSL()) {
      wsl = wslInstalls(signal).catch((err: Error) =>
        agentCLIs.map((c) => install(c, EnvWSL, "WSL", { error: err.message })),
      );
    }
    const out = await native;
    if (wsl) out.push(...(await wsl));
    return out;
  }

  /**
   * Starts the CLI's update or login command in a terminal and returns the terminal's id,
   * which works with TerminalService's Write, Resize and Close. Its output streams as
   * term:data and term:exit tells when it's done.
   */
  Run(tool: string, env: string, action: string, cols: number, rows: number): string {
    return this.run(tool, env, "", action, cols, rows);
  }

  /** Signs in to one of a CLI's other accounts (action "login"), like Run. */
  RunAccount(id: string, action: string, cols: number, rows: number): string {
    const x = loadAccounts(this).accounts.find((y) => y.id === id);
    if (!x) throw new Error("no such account");
    return this.run(x.tool, accountEnv(x.tool), accountDir(this, id), action, cols, rows);
  }

  private run(tool: string, env: string, dir: string, action: string, cols: number, rows: number): string {
    const c = findCLI(tool);
    if (!c) throw new Error("unknown agent CLI: " + tool);
    let args: string[];
    switch (action) {
      case "update":
        args = c.update;
        break;
      case "login":
        args = c.login;
        break;
      default:
        throw new Error("unknown action: " + action);
    }
    let e = EnvNative;
    if (env === EnvWSL) {
      if (!hasWSL()) throw new Error("WSL isn't available");
      e = EnvWSL;
    }
    const vars = dir !== "" ? accountVars(terminalEnv(), e, c.id, dir) : undefined;
    return this.terms.startCommand(e, c.id, args, vars, cols, rows);
  }

  /** Every CLI's accounts, its own sign-in first, checked for whom each is signed in as. */
  Accounts(): Promise<AgentAccount[]> {
    return listAccounts(this);
  }

  /** Adds an account to a CLI, with a config directory of its own (signed in by RunAccount). */
  AddAccount(tool: string): AgentAccount {
    return addAccount(this, tool);
  }

  /** Names an account ("" goes back to whom it's signed in as); id "" is the CLI's own sign-in. */
  RenameAccount(tool: string, id: string, name: string): void {
    renameAccount(this, tool, id, name);
  }

  /** Forgets an account and deletes its config directory; its chats move to the CLI's own sign-in. */
  RemoveAccount(id: string): void {
    removeAccount(this, id);
  }

  /** Returns what new chats start with. */
  NewChatDefaults(): NewChatDefaults {
    return loadNewChatDefaults(this.store, this.providers);
  }

  /** Saves what new chats start with; an empty provider means "like the last chat". */
  SetNewChatDefaults(d: NewChatDefaults): NewChatDefaults {
    d = { provider: d?.provider ?? "", model: d?.model ?? "", effort: d?.effort ?? "" };
    if (d.provider !== "") {
      const p = this.providers.get(d.provider);
      if (!p) throw new Error("unknown provider: " + d.provider);
      const info = p.info();
      if (!hasOption(info.models, d.model)) d.model = info.defaultModel;
      if (!hasOption(info.efforts, d.effort)) d.effort = info.defaultEffort;
    } else {
      d = { provider: "", model: "", effort: "" };
    }
    this.store.setJSON(newChatDefaultsKey, d);
    return d;
  }
}

/** Reads the saved defaults, dropping a provider that no longer exists. */
export function loadNewChatDefaults(s: Store, r: Registry): NewChatDefaults {
  const none: NewChatDefaults = { provider: "", model: "", effort: "" };
  let d: Partial<NewChatDefaults> | undefined;
  try {
    d = s.getJSON<NewChatDefaults>(newChatDefaultsKey);
  } catch {
    return none;
  }
  if (!d || !d.provider) return none;
  if (!r.get(d.provider)) return none;
  return { provider: d.provider, model: d.model ?? "", effort: d.effort ?? "" };
}

// ---- detection ----

const versionRe = /\d+\.\d+\.\d+[\w.-]*/;

/**
 * Reads `--version` output: the first version is the installed one, and a line like
 * Copilot's "Update available: 1.0.115" names a newer one.
 */
export function parseVersion(out: string): { version: string; latest: string } {
  let version = "";
  let latest = "";
  for (const line of out.trim().split("\n")) {
    let v = versionRe.exec(line)?.[0] ?? "";
    if (v.endsWith(".")) v = v.slice(0, -1);
    if (v === "") continue;
    if (version === "") version = v;
    else if (line.toLowerCase().includes("available")) latest = v;
  }
  return { version, latest };
}

const copilotLoginRe = /"login"\s*:\s*"([^"]+)"/;

/** Reads a CLI's sign-in state from its status command (or, for Copilot, its config). */
export function parseStatus(tool: string, out: string, exitErr: boolean): { signedIn: string; account: string } {
  out = out.trim();
  switch (tool) {
    case "claude": {
      const i = out.indexOf("{");
      if (i >= 0) {
        let st: unknown;
        try {
          st = JSON.parse(out.slice(i));
        } catch {
          break;
        }
        if (st === null || typeof st !== "object" || Array.isArray(st)) break;
        const o = st as { loggedIn?: unknown; authMethod?: unknown; email?: unknown };
        if (o.loggedIn !== true) return { signedIn: "no", account: "" };
        const parts = [o.email, o.authMethod].filter((x): x is string => typeof x === "string" && x !== "");
        return { signedIn: "yes", account: parts.join(" · ").trim() };
      }
      break;
    }
    case "codex": {
      if (out === "") return { signedIn: "", account: "" };
      if (exitErr || out.toLowerCase().includes("not logged in")) return { signedIn: "no", account: "" };
      const prefix = "Logged in using ";
      if (out.startsWith(prefix)) return { signedIn: "yes", account: out.slice(prefix.length).split("\n", 1)[0].trim() };
      return { signedIn: "yes", account: "" };
    }
    case "copilot": {
      const m = copilotLoginRe.exec(out);
      if (m) return { signedIn: "yes", account: m[1] };
      if (out !== "") return { signedIn: "no", account: "" };
      break;
    }
  }
  return { signedIn: "", account: "" };
}

function nativePlace(): string {
  switch (process.platform) {
    case "win32":
      return "Windows";
    case "darwin":
      return "macOS";
  }
  return "Linux";
}

function install(c: agentCLI, env: string, place: string, more: Partial<AgentInstall> = {}): AgentInstall {
  return {
    tool: c.id,
    name: c.name,
    env,
    place,
    installed: false,
    path: "",
    version: "",
    latest: "",
    signedIn: "",
    account: "",
    error: "",
    ...more,
  };
}

/** Finds one CLI on this machine's PATH and asks it for its version and sign-in. */
async function nativeInstall(signal: AbortSignal, c: agentCLI): Promise<AgentInstall> {
  const inst = install(c, EnvNative, nativePlace());
  const p = lookPath(c.id);
  if (!p) return inst;
  inst.installed = true;
  inst.path = p;
  const exec = async (...args: string[]) => {
    const r = await run(directCommand(signal, EnvNative, "", p, ...args), { combined: true });
    return { out: r.stdout.toString(), failed: r.error !== undefined };
  };
  await Promise.all([
    (async () => {
      const { out } = await exec("--version");
      ({ version: inst.version, latest: inst.latest } = parseVersion(out));
    })(),
    (async () => {
      if (c.status) {
        const { out, failed } = await exec(...c.status);
        ({ signedIn: inst.signedIn, account: inst.account } = parseStatus(c.id, out, failed));
      } else if (c.id === "copilot") {
        let data = "";
        try {
          data = await fs.readFile(path.join(os.homedir(), ".copilot", "config.json"), "utf8");
        } catch {
          // not signed in, or never run
        }
        ({ signedIn: inst.signedIn, account: inst.account } = parseStatus(c.id, data, false));
      }
    })(),
  ]);
  return inst;
}

/**
 * Prints, for each CLI, marker lines that survive whatever the login shell prints first (a
 * message of the day, nvm notices). CLIs found under /mnt are Windows ones reached through
 * interop, not installs in the distro.
 */
const wslScript = `
echo "@@distro $WSL_DISTRO_NAME"
for t in claude codex copilot; do
  p=$(command -v "$t" 2>/dev/null)
  case "$p" in /mnt/*|"") echo "@@missing $t"; continue;; esac
  echo "@@path $t $p"
  echo "@@version $t $("$p" --version 2>/dev/null | head -n 3 | tr '\\n' '\\036')"
  case "$t" in
    claude) s=$("$p" auth status --json 2>/dev/null); rc=$?;;
    codex) s=$("$p" login status 2>&1); rc=$?;;
    copilot) s=$(cat "$HOME/.copilot/config.json" 2>/dev/null); rc=0;;
  esac
  echo "@@status $t $rc $(printf '%s' "$s" | tr '\\n' ' ')"
done
`;

/** Finds the CLIs inside WSL's default distro, in one login shell. */
async function wslInstalls(signal: AbortSignal): Promise<AgentInstall[]> {
  const r = await run(command(signal, EnvWSL, "~", "sh", "-c", wslScript));
  if (r.error && r.stdout.length === 0) throw new Error("couldn't run a shell in WSL: " + r.error.message);
  return parseWSL(r.stdout.toString());
}

/** Splits s at the first sep. */
function cut(s: string, sep: string): [string, string] {
  const i = s.indexOf(sep);
  return i < 0 ? [s, ""] : [s.slice(0, i), s.slice(i + sep.length)];
}

export function parseWSL(out: string): AgentInstall[] {
  let place = "WSL";
  const list = agentCLIs.map((c) => install(c, EnvWSL, ""));
  const byTool = new Map(list.map((x) => [x.tool, x]));
  for (let line of out.split("\n")) {
    line = line.replace(/\r+$/, "");
    const i = line.indexOf("@@");
    if (i < 0) continue;
    const [kind, rest0] = cut(line.slice(i + 2), " ");
    if (kind === "distro") {
      const d = rest0.trim();
      if (d !== "") place = "WSL (" + d + ")";
      continue;
    }
    const [tool, rest] = cut(rest0, " ");
    const inst = byTool.get(tool);
    if (!inst) continue;
    switch (kind) {
      case "path":
        inst.installed = true;
        inst.path = rest.trim();
        break;
      case "version":
        ({ version: inst.version, latest: inst.latest } = parseVersion(rest.replaceAll("\x1e", "\n")));
        break;
      case "status": {
        const [rc, s] = cut(rest, " ");
        ({ signedIn: inst.signedIn, account: inst.account } = parseStatus(tool, s, rc !== "0"));
        break;
      }
    }
  }
  for (const x of list) x.place = place;
  return list;
}
