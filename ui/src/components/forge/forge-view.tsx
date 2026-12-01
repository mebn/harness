import { useEffect, useMemo, useState } from "react";
import { Check, ChevronDown, ExternalLink, Loader2, RefreshCw, Search } from "lucide-react";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Browser, ForgeService, type ForgeItem, type ForgeRef, type ForgeTodo, type WorkspaceRepo } from "@/lib/backend";
import type { ForgeKind } from "@/lib/tabs";
import { timeAgo, useNow } from "@/lib/time";
import { cn } from "@/lib/utils";
import { useApp } from "@/stores/app-store";
import { refKey, sendToAgent, useForge } from "@/stores/forge-store";
import { useGroups } from "@/stores/group-store";
import { ItemView } from "./item-view";
import { ActionButton, ConnectPrompt, Empty, Errors, ItemRow, SendButton, StateIcon, useLoad } from "./parts";

/** Where a list's items come from: a workspace's repository, or yours across accounts. */
type SourceId = `repo:${string}` | "assigned" | "created" | "review";
type RepoSource = { projectId: string; name: string; repo: WorkspaceRepo };

type Props = {
  kind: ForgeKind;
  /** The workspace it belongs to: a panel tab's, or the active group's in a full window. */
  projectId?: string;
  /** In a group's panel: items open as tabs of this group. Unset: a full window, items open beside the list. */
  groupId?: string;
  /** Shown: loads only once it is. */
  active: boolean;
};

/**
 * Issues, boards, merge requests or todos from the connected GitHub and GitLab accounts: as a
 * panel tab, or full-window from the sidebar.
 */
export function ForgeView(props: Props) {
  const loaded = useForge((s) => s.loaded);
  const accounts = useForge((s) => s.accounts);
  useEffect(() => {
    if (!loaded) void useForge.getState().loadAccounts();
  }, [loaded]);
  if (!loaded) return <Spinner />;
  if (accounts.length === 0) return <ConnectPrompt />;
  return <Connected {...props} />;
}

function Spinner() {
  return (
    <div className="flex h-32 items-center justify-center">
      <Loader2 className="size-4 animate-spin text-muted-foreground" />
    </div>
  );
}

/** Workspaces whose remote is on a connected account (each repository once), current first. */
function useRepoSources(projectId: string | undefined, all: boolean): RepoSource[] {
  const tree = useApp((s) => s.tree);
  const repos = useForge((s) => s.repos);
  const ids = useMemo(() => {
    const list = all ? tree.map((n) => n.project.id) : projectId ? [projectId] : [];
    return projectId && list.includes(projectId) ? [projectId, ...list.filter((x) => x !== projectId)] : list;
  }, [tree, projectId, all]);
  useEffect(() => {
    for (const id of ids) void useForge.getState().repoOf(id);
  }, [ids]);
  return useMemo(() => {
    const seen = new Set<string>();
    const out: RepoSource[] = [];
    for (const id of ids) {
      const repo = repos[id];
      if (!repo?.accountId) continue;
      const key = `${repo.accountId}:${repo.repo.toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ projectId: id, name: tree.find((n) => n.project.id === id)?.project.name ?? "", repo });
    }
    return out;
  }, [ids, repos, tree]);
}

function Connected({ kind, projectId, groupId, active }: Props) {
  const full = !groupId;
  const sources = useRepoSources(projectId, full);
  const repos = useForge((s) => s.repos);
  // Until the workspace's repository is known, the default can't be picked.
  const pending = !!projectId && !(projectId in repos);
  const [choice, setChoice] = useState<SourceId | null>(null);
  const fallback: SourceId = sources[0] && (sources[0].projectId === projectId || kind === "boards") ? `repo:${sources[0].projectId}` : kind === "mrs" ? "review" : "assigned";
  const source: SourceId = choice && (choice.startsWith("repo:") ? sources.some((s) => `repo:${s.projectId}` === choice) : kind !== "boards") ? choice : fallback;
  const repoSource = source.startsWith("repo:") ? sources.find((s) => `repo:${s.projectId}` === source) : undefined;
  const [selected, setSelected] = useState<ForgeRef | null>(null);

  // Items open as panel tabs of the group, or beside the list in a full window.
  const open = (ref: ForgeRef, title: string) => {
    if (groupId) useGroups.getState().openItem(groupId, ref, title);
    else setSelected(ref);
  };
  // From a panel tab, chats start in that tab's workspace; from a full window, in the repository's.
  const send = (ref: ForgeRef) => sendToAgent(ref, groupId ? projectId : undefined);

  const [visited, setVisited] = useState(active);
  useEffect(() => {
    if (active) setVisited(true);
  }, [active]);
  if (!visited || pending) return <Spinner />;

  let body: React.ReactNode;
  if (kind === "todo") body = <TodoList open={open} send={send} selected={selected} />;
  else if (kind === "boards")
    body = repoSource ? (
      <Boards key={source} source={repoSource} open={open} send={send} selected={selected} sourcePicker={<SourcePicker kind={kind} sources={sources} value={source} onChange={setChoice} />} />
    ) : (
      <Empty>No workspace's git remote is on a connected account.</Empty>
    );
  else
    body = (
      <ItemList
        type={kind === "mrs" ? "mr" : "issue"}
        source={source}
        repoSource={repoSource}
        open={open}
        send={send}
        selected={selected}
        sourcePicker={<SourcePicker kind={kind} sources={sources} value={source} onChange={setChoice} />}
      />
    );

  if (!full) return <div className="h-full">{body}</div>;
  return (
    <div className="flex h-full">
      <div className={cn("flex h-full min-w-0 flex-col", selected ? "w-[44%] max-w-[560px] min-w-[320px] border-r" : "flex-1")}>{body}</div>
      {selected && (
        <div className="min-w-0 flex-1">
          <ItemView key={refKey(selected)} itemRef={selected} />
        </div>
      )}
    </div>
  );
}

const SCOPE_LABELS: Record<Exclude<SourceId, `repo:${string}`>, string> = {
  assigned: "Assigned to me",
  created: "Created by me",
  review: "Review requests",
};

function SourcePicker({
  kind,
  sources,
  value,
  onChange,
}: {
  kind: ForgeKind;
  sources: RepoSource[];
  value: SourceId;
  onChange: (id: SourceId) => void;
}) {
  const current = value.startsWith("repo:") ? sources.find((s) => `repo:${s.projectId}` === value)?.repo.repo : SCOPE_LABELS[value as keyof typeof SCOPE_LABELS];
  const scopes = kind === "boards" ? [] : kind === "mrs" ? (["review", "assigned", "created"] as const) : (["assigned", "created"] as const);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger className="flex h-7 max-w-64 min-w-0 items-center gap-1 rounded-md px-2 text-xs font-medium outline-none hover:bg-foreground/[0.06] data-[state=open]:bg-foreground/[0.06]">
        <span className="truncate">{current}</span>
        <ChevronDown className="size-3 shrink-0 opacity-60" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-64">
        {sources.length > 0 && <DropdownMenuLabel className="text-[11px] font-normal text-muted-foreground">Workspaces</DropdownMenuLabel>}
        {sources.map((s) => (
          <DropdownMenuItem key={s.projectId} onSelect={() => onChange(`repo:${s.projectId}`)} className="text-xs">
            <Check className={cn("size-3.5", value !== `repo:${s.projectId}` && "invisible")} />
            <span className="flex min-w-0 flex-col">
              <span className="truncate">{s.repo.repo}</span>
              <span className="truncate text-[11px] text-muted-foreground">
                {s.name} · {s.repo.host}
              </span>
            </span>
          </DropdownMenuItem>
        ))}
        {sources.length > 0 && scopes.length > 0 && <DropdownMenuSeparator />}
        {scopes.map((id) => (
          <DropdownMenuItem key={id} onSelect={() => onChange(id)} className="text-xs">
            <Check className={cn("size-3.5", value !== id && "invisible")} />
            {SCOPE_LABELS[id]}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function Toolbar({ children }: { children: React.ReactNode }) {
  return <div className="flex shrink-0 flex-wrap items-center gap-1 border-b px-2 py-1.5">{children}</div>;
}

function StateTabs<T extends string>({ value, options, onChange }: { value: T; options: [T, string][]; onChange: (v: T) => void }) {
  return (
    <div className="flex h-7 items-center rounded-md bg-foreground/[0.05] p-0.5">
      {options.map(([v, label]) => (
        <button
          key={v}
          onClick={() => onChange(v)}
          className={cn(
            "h-6 rounded-[5px] px-2 text-[11px] text-muted-foreground hover:text-foreground",
            v === value && "bg-(--pane-focused) font-medium text-foreground shadow-sm",
          )}
        >
          {label}
        </button>
      ))}
    </div>
  );
}

function SearchBox({ value, onChange }: { value: string; onChange: (v: string) => void }) {
  const [text, setText] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => text !== value && onChange(text), 400);
    return () => clearTimeout(t);
  }, [text, value, onChange]);
  return (
    <label className="flex h-7 min-w-28 flex-1 items-center gap-1.5 rounded-md px-2 text-xs text-muted-foreground focus-within:bg-foreground/[0.05] hover:bg-foreground/[0.03]">
      <Search className="size-3.5 shrink-0" />
      <input
        value={text}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => e.key === "Enter" && onChange(text)}
        placeholder="Search"
        className="min-w-0 flex-1 bg-transparent text-foreground outline-none placeholder:text-muted-foreground"
      />
    </label>
  );
}

type Opener = {
  open: (ref: ForgeRef, title: string) => void;
  send: (ref: ForgeRef) => Promise<void>;
  selected: ForgeRef | null;
};

function ItemList({
  type,
  source,
  repoSource,
  open,
  send,
  selected,
  sourcePicker,
}: Opener & { type: "issue" | "mr"; source: SourceId; repoSource?: RepoSource; sourcePicker: React.ReactNode }) {
  const [state, setState] = useState<"open" | "closed" | "all">("open");
  const [search, setSearch] = useState("");
  const scope = repoSource ? "repo" : (source as "assigned" | "created" | "review");
  const { data, error, loading, reload } = useLoad(
    () =>
      ForgeService.List({
        accountId: repoSource?.repo.accountId,
        repo: repoSource?.repo.repo,
        scope,
        type,
        state,
        search,
      }),
    [source, repoSource?.repo.accountId, repoSource?.repo.repo, type, state, search],
  );
  const items = data?.items ?? [];
  const selectedKey = selected && refKey(selected);

  return (
    <div className="flex h-full flex-col">
      <Toolbar>
        {sourcePicker}
        <StateTabs value={state} onChange={setState} options={[["open", "Open"], ["closed", "Closed"], ["all", "All"]]} />
        <SearchBox value={search} onChange={setSearch} />
        <ActionButton label="Refresh" onClick={reload}>
          <RefreshCw className={loading ? "animate-spin" : undefined} />
        </ActionButton>
      </Toolbar>
      <div className="min-h-0 flex-1 overflow-y-auto py-1.5">
        <Errors errors={[...(error ? [error] : []), ...(data?.errors ?? [])]} />
        {loading && !data ? (
          <Spinner />
        ) : items.length === 0 ? (
          !error && <Empty>{type === "mr" ? "No merge requests" : "No issues"}</Empty>
        ) : (
          <div className="flex flex-col px-1.5">
            {items.map((item) => (
              <ItemRow
                key={refKey(item)}
                item={item}
                showRepo={!repoSource}
                selected={selectedKey === refKey(item)}
                onOpen={() => open(item, item.title)}
                onSend={() => send(item)}
              />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function Boards({ source, open, send, selected, sourcePicker }: Opener & { source: RepoSource; sourcePicker: React.ReactNode }) {
  const { accountId, repo } = source.repo;
  const { data, error, loading, reload } = useLoad(() => ForgeService.Boards(accountId, repo), [accountId, repo]);
  const [boardId, setBoardId] = useState<string | null>(null);
  const board = data?.find((b) => b.id === boardId) ?? data?.[0];
  const selectedKey = selected && refKey(selected);

  return (
    <div className="flex h-full flex-col">
      <Toolbar>
        {sourcePicker}
        {data && data.length > 1 && (
          <DropdownMenu>
            <DropdownMenuTrigger className="flex h-7 min-w-0 items-center gap-1 rounded-md px-2 text-xs outline-none hover:bg-foreground/[0.06] data-[state=open]:bg-foreground/[0.06]">
              <span className="truncate">{board?.name}</span>
              <ChevronDown className="size-3 shrink-0 opacity-60" />
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="w-56">
              {data.map((b) => (
                <DropdownMenuItem key={b.id} onSelect={() => setBoardId(b.id)} className="text-xs">
                  <Check className={cn("size-3.5", b.id !== board?.id && "invisible")} />
                  {b.name}
                </DropdownMenuItem>
              ))}
            </DropdownMenuContent>
          </DropdownMenu>
        )}
        <div className="flex-1" />
        <ActionButton label="Refresh" onClick={reload}>
          <RefreshCw className={loading ? "animate-spin" : undefined} />
        </ActionButton>
      </Toolbar>
      <Errors errors={error ? [error] : []} />
      {loading && !data ? (
        <Spinner />
      ) : !board ? (
        !error && <Empty>No boards</Empty>
      ) : (
        <div className="flex min-h-0 flex-1 gap-2 overflow-x-auto p-2">
          {board.columns.map((col) => (
            <div key={col.name} className="flex w-64 shrink-0 flex-col rounded-lg bg-foreground/[0.03]">
              <div className="flex h-8 shrink-0 items-center gap-1.5 px-2.5 text-xs font-medium">
                <span className="size-2 rounded-full bg-muted-foreground/40" style={col.color ? { backgroundColor: col.color } : undefined} />
                <span className="min-w-0 flex-1 truncate">{col.name}</span>
                <span className="text-muted-foreground">{col.items.length}</span>
              </div>
              <div className="flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto px-1.5 pb-1.5">
                {col.items.map((item) => (
                  <Card key={refKey(item)} item={item} selected={selectedKey === refKey(item)} open={open} send={send} />
                ))}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

function Card({ item, selected, open, send }: { item: ForgeItem; selected: boolean } & Pick<Opener, "open" | "send">) {
  return (
    <div
      role="button"
      onClick={() => open(item, item.title)}
      className={cn(
        "group/card flex cursor-default flex-col gap-1.5 rounded-md border bg-(--pane-focused) p-2 shadow-xs hover:border-ring/40",
        selected && "border-ring/60",
      )}
    >
      <div className="flex gap-1.5">
        <StateIcon item={item} className="mt-px size-3.5" />
        <span className="min-w-0 flex-1 text-xs leading-snug break-words">{item.title}</span>
      </div>
      <div className="flex items-center gap-1 text-[11px] text-muted-foreground">
        <span className="min-w-0 flex-1 truncate">#{item.number}</span>
        <div className="flex items-center opacity-0 group-hover/card:opacity-100">
          <SendButton compact onSend={() => send(item)} />
          <ActionButton label="Open in browser" onClick={() => Browser.openUrl(item.url)}>
            <ExternalLink />
          </ActionButton>
        </div>
      </div>
    </div>
  );
}

function TodoList({ open, send, selected }: Opener) {
  const { data, error, loading, reload } = useLoad(() => ForgeService.Todos(), []);
  const now = useNow();
  const items = data?.items ?? [];
  const selectedKey = selected && refKey(selected);
  const openTodo = (t: ForgeTodo) => (t.ref ? open(t.ref, t.title) : Browser.openUrl(t.url));

  return (
    <div className="flex h-full flex-col">
      <Toolbar>
        <span className="px-2 text-xs font-medium">Waiting on you</span>
        <div className="flex-1" />
        <ActionButton label="Refresh" onClick={reload}>
          <RefreshCw className={loading ? "animate-spin" : undefined} />
        </ActionButton>
      </Toolbar>
      <div className="min-h-0 flex-1 overflow-y-auto py-1.5">
        <Errors errors={[...(error ? [error] : []), ...(data?.errors ?? [])]} />
        {loading && !data ? (
          <Spinner />
        ) : items.length === 0 ? (
          !error && <Empty>Nothing waiting on you</Empty>
        ) : (
          <div className="flex flex-col px-1.5">
            {items.map((t) => (
              <div
                key={`${t.accountId}:${t.id}`}
                role="button"
                onClick={() => openTodo(t)}
                className={cn(
                  "group/row flex cursor-default gap-2.5 rounded-lg px-2.5 py-2 hover:bg-foreground/[0.04]",
                  t.ref && selectedKey === refKey(t.ref) && "bg-foreground/[0.07]",
                )}
              >
                {t.ref ? <StateIcon item={{ type: t.ref.type, state: "open", draft: false }} className="mt-0.5" /> : <span className="size-4" />}
                <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                  <span className="text-[13px] leading-snug font-medium break-words">{t.title}</span>
                  <span className="truncate text-[11px] text-muted-foreground">
                    <span className="font-medium text-foreground/80">{t.reason}</span> · {t.repo}
                    {t.ref && `${t.ref.type === "mr" && t.kind === "gitlab" ? "!" : "#"}${t.ref.number}`} · {timeAgo(t.updatedAt, now)}
                  </span>
                </div>
                <div className="hidden shrink-0 items-start gap-0.5 group-hover/row:flex">
                  {t.ref && <SendButton compact onSend={() => send(t.ref!)} />}
                  <ActionButton label="Open in browser" onClick={() => Browser.openUrl(t.url)}>
                    <ExternalLink />
                  </ActionButton>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
