import { randomBytes, randomUUID } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { AgentAccount } from "@shared/agents";
import {
  addEnv,
  command,
  directCommand,
  environ,
  EnvNative,
  EnvWSL,
  hasWSL,
  lookPath,
  run,
  timeoutSignal,
  type Cmd,
  type Env,
} from "../platform";
import { accountProviderId, configDirVar, type Account, type Registry } from "../provider";
import type { Store } from "../store/store";
import { agentCLIs, findCLI, parseStatus } from "./agents";

export type { AgentAccount } from "@shared/agents";

/** What the account functions work with: the AgentService's store, providers and data folder. */
export interface AccountsHost {
  readonly store: Store;
  readonly providers: Registry;
  /** Holds the accounts' config directories. */
  readonly dataDir: string;
}

/** An account as stored; defaults (id "") keep only their name and email. */
interface SavedAccount {
  id: string;
  tool: string;
  name: string;
  email: string;
}

interface SavedAccounts {
  accounts: SavedAccount[] | null;
  /** By tool. */
  defaults: Record<string, SavedAccount> | null;
}

const accountsKey = "accounts";

function emptyAccount(): SavedAccount {
  return { id: "", tool: "", name: "", email: "" };
}

export function loadAccounts(a: AccountsHost): { accounts: SavedAccount[]; defaults: Record<string, SavedAccount> } {
  let s: SavedAccounts | undefined;
  try {
    s = a.store.getJSON<SavedAccounts>(accountsKey);
  } catch {
    s = undefined;
  }
  const accounts = (s?.accounts ?? []).map((x) => ({ ...emptyAccount(), ...x }));
  const defaults: Record<string, SavedAccount> = {};
  for (const [tool, x] of Object.entries(s?.defaults ?? {})) defaults[tool] = { ...emptyAccount(), ...x };
  return { accounts, defaults };
}

/** Stores the accounts and makes them the providers chats can pick. */
function saveAccounts(a: AccountsHost, s: SavedAccounts): void {
  applyAccounts(a, s);
  a.store.setJSON(accountsKey, s);
}

export function applyAccounts(a: AccountsHost, s: SavedAccounts): void {
  const accounts: Account[] = (s.accounts ?? []).map((x) => ({
    id: x.id,
    tool: x.tool,
    label: accountLabel(x),
    dir: accountDir(a, x.id),
  }));
  const defaults: Record<string, string> = {};
  for (const [tool, x] of Object.entries(s.defaults ?? {})) defaults[tool] = accountLabel(x);
  a.providers.setAccounts(accounts, defaults);
}

function accountLabel(x: SavedAccount): string {
  return x.name !== "" ? x.name : x.email;
}

export function accountDir(a: AccountsHost, id: string): string {
  return path.join(a.dataDir, "accounts", id);
}

/** Lists every CLI's accounts, its own sign-in first, and checks whom each is signed in as. */
export async function listAccounts(a: AccountsHost): Promise<AgentAccount[]> {
  let s = loadAccounts(a);
  const out: AgentAccount[] = [];
  for (const c of agentCLIs) {
    const d = s.defaults[c.id] ?? emptyAccount();
    out.push({ id: "", provider: c.id, tool: c.id, no: 1, name: d.name, email: d.email, signedIn: "", dir: "" });
    let no = 1;
    for (const x of s.accounts) {
      if (x.tool !== c.id) continue;
      no++;
      out.push({
        id: x.id,
        provider: accountProviderId(x),
        tool: x.tool,
        no,
        name: x.name,
        email: x.email,
        signedIn: "",
        dir: accountDir(a, x.id),
      });
    }
  }

  const signal = AbortSignal.timeout(30_000);
  await Promise.all(
    out.map(async (x) => {
      const st = await accountStatus(signal, x.tool, x.dir);
      x.signedIn = st.signedIn;
      if (st.email !== "") x.email = st.email;
    }),
  );

  // Remember whom each is signed in as, for the model picker.
  s = loadAccounts(a);
  let changed = false;
  for (const x of out) {
    if (x.email === "") continue;
    if (x.id === "") {
      const d = s.defaults[x.tool] ?? emptyAccount();
      if (d.email !== x.email) {
        d.email = x.email;
        changed = true;
        s.defaults[x.tool] = d;
      }
      continue;
    }
    for (const y of s.accounts) {
      if (y.id === x.id && y.email !== x.email) {
        y.email = x.email;
        changed = true;
      }
    }
  }
  if (changed) {
    try {
      saveAccounts(a, s);
    } catch (e) {
      console.error("accounts:", e);
    }
  }
  return out;
}

/**
 * Adds an account to a CLI, with a config directory of its own. It isn't signed in until
 * Run's "login" runs for it.
 */
export function addAccount(a: AccountsHost, tool: string): AgentAccount {
  if (!findCLI(tool)) throw new Error("unknown agent CLI: " + tool);
  const id = randomBytes(4).toString("hex");
  const dir = accountDir(a, id);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const s = loadAccounts(a);
  s.accounts.push({ id, tool, name: "", email: "" });
  saveAccounts(a, s);
  let no = 1;
  for (const x of s.accounts) if (x.tool === tool) no++;
  return { id, provider: accountProviderId({ id, tool }), tool, no, name: "", email: "", signedIn: "", dir };
}

/**
 * Names an account ("" goes back to whom it's signed in as). The CLI's own sign-in is named
 * with its tool and id "".
 */
export function renameAccount(a: AccountsHost, tool: string, id: string, name: string): void {
  name = name.trim();
  const s = loadAccounts(a);
  if (id === "") {
    const d = s.defaults[tool] ?? emptyAccount();
    d.name = name;
    s.defaults[tool] = d;
    saveAccounts(a, s);
    return;
  }
  const x = s.accounts.find((y) => y.id === id);
  if (!x) throw new Error("no such account");
  x.name = name;
  saveAccounts(a, s);
}

/**
 * Forgets an account and deletes its config directory (its sign-in and the CLI's history for
 * it). Chats that used it move to the CLI's own sign-in, in a new conversation (the old one
 * was kept in that directory).
 */
export function removeAccount(a: AccountsHost, id: string): void {
  if (id === "") throw new Error("the CLI's own sign-in can't be removed");
  const s = loadAccounts(a);
  const removed = s.accounts.find((x) => x.id === id);
  if (!removed) throw new Error("no such account");
  s.accounts = s.accounts.filter((x) => x.id !== id);
  saveAccounts(a, s);
  try {
    for (const sess of a.store.sessionsWithProvider(accountProviderId(removed))) {
      sess.provider = removed.tool;
      sess.providerSessionId = randomUUID();
      sess.started = false;
      sess.forkFrom = "";
      sess.resumeAt = "";
      sess.lastUuid = "";
      try {
        a.store.updateSession(sess);
      } catch (e) {
        console.error(`accounts: moving chat ${sess.id}:`, e);
      }
    }
  } catch {
    // listing failed: nothing to move
  }
  try {
    fs.rmSync(accountDir(a, id), { recursive: true, force: true });
  } catch (e) {
    console.error(`accounts: removing ${id}:`, e);
  }
}

/**
 * Where an account's CLI runs to sign in and report it: natively when it's installed,
 * otherwise in WSL. An account's directory is shared by both.
 */
export function accountEnv(tool: string): Env {
  if (lookPath(tool) === undefined && hasWSL()) return EnvWSL;
  return EnvNative;
}

/** The environment that runs a CLI as the account in dir ("" = its default). */
export function accountVars(base: string[] | undefined, env: Env, tool: string, dir: string): string[] | undefined {
  if (dir === "") return base;
  return addEnv(base ?? environ(), env, configDirVar(tool), dir, true);
}

/** Asks a CLI whether the account in dir ("" = its default) is signed in, and as whom. */
async function accountStatus(signal: AbortSignal, tool: string, dir: string): Promise<{ signedIn: string; email: string }> {
  const env = accountEnv(tool);
  const c = findCLI(tool);
  let out = "";
  let failed = false;
  if (c?.status) {
    let name = tool;
    if (env === EnvNative) {
      const p = lookPath(tool);
      if (!p) return { signedIn: "", email: "" };
      name = p;
    }
    const cmd: Cmd =
      env === EnvWSL ? command(signal, env, "~", name, ...c.status) : directCommand(signal, env, "", name, ...c.status);
    cmd.env = accountVars(undefined, env, tool, dir);
    const r = await run(cmd, { combined: true });
    out = r.stdout.toString();
    failed = r.error !== undefined;
  } else if (tool === "copilot") {
    out = await readConfig(env, dir, ".copilot", "config.json");
  }
  const st = parseStatus(tool, out, failed);
  if (st.signedIn !== "yes") return { signedIn: st.signedIn, email: "" };
  let email = "";
  switch (tool) {
    case "claude": {
      // "email · method"; only an email names the account.
      const i = st.account.indexOf(" · ");
      const first = i < 0 ? st.account : st.account.slice(0, i);
      if (first.includes("@")) email = first;
      break;
    }
    case "codex":
      email = codexEmail(await readConfig(env, dir, ".codex", "auth.json"));
      break;
    case "copilot":
      email = st.account;
      break;
  }
  return { signedIn: st.signedIn, email };
}

/**
 * Reads a file in a CLI's config directory: dir, or the default one in the home folder (in
 * WSL's when env is WSL).
 */
async function readConfig(env: Env, dir: string, home: string, name: string): Promise<string> {
  if (dir !== "") {
    try {
      return await fs.promises.readFile(path.join(dir, name), "utf8");
    } catch {
      return "";
    }
  }
  if (env === EnvWSL) {
    const cmd = directCommand(timeoutSignal(10_000), env, "~", "sh", "-c", `cat "$HOME/${home}/${name}" 2>/dev/null`);
    return (await run(cmd)).stdout.toString();
  }
  try {
    return await fs.promises.readFile(path.join(os.homedir(), home, name), "utf8");
  } catch {
    return "";
  }
}

/** Reads the email from the id token in Codex's auth.json, when signed in with ChatGPT. */
export function codexEmail(authJSON: string): string {
  let auth: { tokens?: { id_token?: unknown } };
  try {
    auth = JSON.parse(authJSON);
  } catch {
    return "";
  }
  const token = typeof auth?.tokens?.id_token === "string" ? auth.tokens.id_token : "";
  const parts = token.split(".");
  if (parts.length < 2) return "";
  try {
    const claims = JSON.parse(Buffer.from(parts[1].replace(/=+$/, ""), "base64url").toString("utf8"));
    return typeof claims?.email === "string" ? claims.email : "";
  } catch {
    return "";
  }
}
