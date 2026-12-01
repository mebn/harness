import { useEffect, useState } from "react";
import { Loader2, Trash2 } from "lucide-react";
import { Avatar } from "@/components/forge/parts";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Browser, type ForgeKind } from "@/lib/backend";
import { cn } from "@/lib/utils";
import { useForge } from "@/stores/forge-store";
import { List, Section } from "./parts";

const DEFAULT_HOST: Record<ForgeKind, string> = { github: "github.com", gitlab: "gitlab.com" };

/** Where to make a token with the scopes the views need. */
function tokenUrl(kind: ForgeKind, host: string): string {
  const h = host.trim().replace(/^https?:\/\//, "").replace(/\/.*$/, "") || DEFAULT_HOST[kind];
  return kind === "github"
    ? `https://${h}/settings/tokens/new?description=Harness&scopes=repo,read:org,read:project,notifications`
    : `https://${h}/-/user_settings/personal_access_tokens?name=Harness&scopes=api`;
}

/** GitHub and GitLab accounts for the issue, board, merge request and todo views. */
export function ConnectionsSettings() {
  const accounts = useForge((s) => s.accounts);
  const loaded = useForge((s) => s.loaded);
  const [kind, setKind] = useState<ForgeKind>("github");
  const [host, setHost] = useState(DEFAULT_HOST.github);
  const [token, setToken] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    void useForge.getState().loadAccounts();
  }, []);

  const pickKind = (k: ForgeKind) => {
    setKind(k);
    if (host === DEFAULT_HOST[kind] || !host.trim()) setHost(DEFAULT_HOST[k]);
  };

  const add = async () => {
    setBusy(true);
    setError("");
    try {
      await useForge.getState().addAccount(kind, host, token);
      setToken("");
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-8">
      <Section title="Accounts">
        {!loaded ? (
          <Loader2 className="size-4 animate-spin text-muted-foreground" />
        ) : accounts.length === 0 ? (
          <p className="text-xs text-muted-foreground">No accounts yet. Add one below; you can add several, on any server.</p>
        ) : (
          <List>
            {accounts.map((a) => (
              <div key={a.id} className="flex min-h-11 items-center gap-2.5 px-3 py-2">
                <Avatar user={{ login: a.login, avatarUrl: a.avatarUrl }} className="size-6" />
                <div className="flex min-w-0 flex-1 flex-col">
                  <span className="truncate text-sm">
                    {a.name || a.login} <span className="text-muted-foreground">@{a.login}</span>
                  </span>
                  <span className="truncate text-xs text-muted-foreground">
                    {a.kind === "github" ? "GitHub" : "GitLab"} · {a.host}
                  </span>
                </div>
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={`Remove ${a.login}`}
                  className="size-7 text-muted-foreground hover:text-destructive"
                  onClick={() => void useForge.getState().removeAccount(a.id)}
                >
                  <Trash2 className="size-4" />
                </Button>
              </div>
            ))}
          </List>
        )}
      </Section>

      <Section title="Add an account">
        <div className="flex flex-col gap-3">
          <div className="flex h-8 w-fit items-center rounded-md bg-muted p-0.5">
            {(["github", "gitlab"] as const).map((k) => (
              <button
                key={k}
                onClick={() => pickKind(k)}
                className={cn("h-7 rounded-[5px] px-3 text-xs text-muted-foreground", k === kind && "bg-background font-medium text-foreground shadow-sm")}
              >
                {k === "github" ? "GitHub" : "GitLab"}
              </button>
            ))}
          </div>
          <label className="flex flex-col gap-1 text-xs text-muted-foreground">
            Server
            <Input value={host} onChange={(e) => setHost(e.target.value)} placeholder={DEFAULT_HOST[kind]} className="h-8 text-sm" />
          </label>
          <label className="flex flex-col gap-1 text-xs text-muted-foreground">
            Personal access token
            <Input
              type="password"
              value={token}
              onChange={(e) => setToken(e.target.value)}
              onKeyDown={(e) => e.key === "Enter" && token.trim() && void add()}
              placeholder={kind === "github" ? "ghp_…" : "glpat-…"}
              className="h-8 font-mono text-sm"
              autoComplete="off"
            />
          </label>
          <p className="text-xs text-muted-foreground">
            {kind === "github"
              ? "Needs the repo scope; read:project for Projects boards and notifications for your todos. "
              : "Needs the api scope (read_api to only read). "}
            <button className="underline underline-offset-2 hover:text-foreground" onClick={() => Browser.openUrl(tokenUrl(kind, host))}>
              Create a token
            </button>
            . It is stored encrypted on this computer.
          </p>
          {error && <p className="text-xs break-words text-destructive">{error}</p>}
          <div>
            <Button size="sm" onClick={() => void add()} disabled={busy || !token.trim()}>
              {busy && <Loader2 className="animate-spin" />}
              Add account
            </Button>
          </div>
        </div>
      </Section>
    </div>
  );
}
