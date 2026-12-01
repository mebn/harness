import { randomUUID } from "node:crypto";
import { safeStorage } from "electron";
import type {
  ForgeAccount,
  ForgeBoard,
  ForgeDetail,
  ForgeItem,
  ForgeKind,
  ForgeList,
  ForgeQuery,
  ForgeRef,
  ForgeTodo,
  WorkspaceRepo,
} from "@shared/forge";
import type { Client } from "../forge/client";
import { GitHub } from "../forge/github";
import { GitLab } from "../forge/gitlab";
import { readTimeout, Repo } from "../gitx/gitx";
import { envForPath } from "../platform";
import type { Store } from "../store/store";

const accountsKey = "forge.accounts";

/** An account as stored: its token encrypted with the OS keychain when it can be. */
interface SavedAccount extends ForgeAccount {
  token: string;
  encrypted: boolean;
}

/** "git@host:group/repo.git", "https://host/group/repo", "ssh://git@host:22/group/repo.git" -> host and path. */
export function parseRemote(url: string): { host: string; repo: string } | null {
  const u = url.trim();
  let m = /^[\w.-]+@([^:/]+):(?!\/)(.+?)(?:\.git)?\/?$/.exec(u);
  if (!m) m = /^(?:https?|ssh|git):\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/(.+?)(?:\.git)?\/?$/.exec(u);
  if (!m) return null;
  return { host: m[1].toLowerCase(), repo: m[2].replace(/^\/+/, "") };
}

/** Normalizes what someone types as a server: "https://gitlab.example.com/" -> "gitlab.example.com". */
function cleanHost(host: string, kind: ForgeKind): string {
  const h = host
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/\/.*$/, "")
    .toLowerCase();
  return h || (kind === "github" ? "github.com" : "gitlab.com");
}

/**
 * GitHub and GitLab accounts (several of each, any server) and what the issue, board, merge
 * request and todo views read from them.
 */
export class ForgeService {
  private clients = new Map<string, Client>();

  constructor(private store: Store) {}

  private saved(): SavedAccount[] {
    try {
      return this.store.getJSON<SavedAccount[]>(accountsKey) ?? [];
    } catch {
      return [];
    }
  }

  private save(list: SavedAccount[]) {
    this.store.setJSON(accountsKey, list);
  }

  private token(a: SavedAccount): string {
    return a.encrypted ? safeStorage.decryptString(Buffer.from(a.token, "base64")) : a.token;
  }

  private client(a: { id: string; kind: ForgeKind; host: string }, token: string): Client {
    return a.kind === "github" ? new GitHub(a.id, a.host, token) : new GitLab(a.id, a.host, token);
  }

  private clientFor(accountId: string): Client {
    let c = this.clients.get(accountId);
    if (c) return c;
    const a = this.saved().find((x) => x.id === accountId);
    if (!a) throw new Error("That account is no longer connected");
    c = this.client(a, this.token(a));
    this.clients.set(accountId, c);
    return c;
  }

  private label(a: ForgeAccount) {
    return `${a.login}@${a.host}`;
  }

  Accounts(): ForgeAccount[] {
    return this.saved().map(({ token: _t, encrypted: _e, ...a }) => a);
  }

  /** Checks the token with the server, then connects the account (or refreshes it if already connected). */
  async AddAccount(kind: ForgeKind, host: string, token: string): Promise<ForgeAccount> {
    const t = token.trim();
    if (!t) throw new Error("Enter a token");
    const h = cleanHost(host, kind);
    const id = randomUUID();
    const me = await this.client({ id, kind, host: h }, t).me();
    const list = this.saved();
    const existing = list.find((a) => a.kind === kind && a.host === h && a.login === me.login);
    const encrypted = safeStorage.isEncryptionAvailable();
    const account: SavedAccount = {
      id: existing?.id ?? id,
      kind,
      host: h,
      login: me.login,
      name: me.name,
      avatarUrl: me.avatarUrl,
      token: encrypted ? safeStorage.encryptString(t).toString("base64") : t,
      encrypted,
    };
    this.save(existing ? list.map((a) => (a.id === existing.id ? account : a)) : [...list, account]);
    this.clients.delete(account.id);
    const { token: _t, encrypted: _e, ...out } = account;
    return out;
  }

  RemoveAccount(id: string): void {
    this.save(this.saved().filter((a) => a.id !== id));
    this.clients.delete(id);
  }

  /** The repository a workspace's remote (origin, else the first) points at, and an account for its host. */
  async WorkspaceRepo(projectId: string): Promise<WorkspaceRepo | null> {
    const proj = this.store.project(projectId);
    const git = new Repo(proj.path, envForPath(proj.path));
    let url = "";
    try {
      url = await git.text(undefined, readTimeout, "remote", "get-url", "origin");
    } catch {
      try {
        const first = (await git.text(undefined, readTimeout, "remote")).split(/\r?\n/).find(Boolean);
        if (first) url = await git.text(undefined, readTimeout, "remote", "get-url", first);
      } catch {
        return null;
      }
    }
    const parsed = parseRemote(url);
    if (!parsed) return null;
    const accounts = this.saved();
    // An SSH alias ("github.com-work") still matches its server.
    const match =
      accounts.find((a) => a.host === parsed.host) ?? accounts.find((a) => parsed.host.startsWith(a.host) || a.host.startsWith(parsed.host));
    const kind: ForgeKind | undefined = match?.kind ?? (parsed.host.includes("github") ? "github" : parsed.host.includes("gitlab") ? "gitlab" : undefined);
    return { host: match?.host ?? parsed.host, repo: parsed.repo, accountId: match?.id ?? "", kind };
  }

  /** Runs fn for one account, or every account; failures are reported instead of failing the list. */
  private async each<T>(accountId: string | undefined, fn: (c: Client, a: ForgeAccount) => Promise<T[]>): Promise<ForgeList<T>> {
    const accounts = this.Accounts().filter((a) => !accountId || a.id === accountId);
    const items: T[] = [];
    const errors: string[] = [];
    await Promise.all(
      accounts.map(async (a) => {
        try {
          items.push(...(await fn(this.clientFor(a.id), a)));
        } catch (err) {
          errors.push(`${this.label(a)}: ${err instanceof Error ? err.message : String(err)}`);
        }
      }),
    );
    return { items, errors };
  }

  async List(q: ForgeQuery): Promise<ForgeList<ForgeItem>> {
    if (q.scope === "repo" && (!q.accountId || !q.repo)) throw new Error("No repository");
    const res = await this.each(q.accountId, (c) => c.list(q));
    res.items.sort((a, b) => b.updatedAt - a.updatedAt);
    return res;
  }

  Detail(ref: ForgeRef): Promise<ForgeDetail> {
    return this.clientFor(ref.accountId).detail(ref);
  }

  Boards(accountId: string, repo: string): Promise<ForgeBoard[]> {
    return this.clientFor(accountId).boards(repo);
  }

  async Todos(accountId?: string): Promise<ForgeList<ForgeTodo>> {
    const res = await this.each(accountId, (c) => c.todos());
    res.items.sort((a, b) => b.updatedAt - a.updatedAt);
    return res;
  }

  Comment(ref: ForgeRef, body: string): Promise<void> {
    return this.clientFor(ref.accountId).comment(ref, body);
  }

  SetOpen(ref: ForgeRef, open: boolean): Promise<void> {
    return this.clientFor(ref.accountId).setOpen(ref, open);
  }
}
