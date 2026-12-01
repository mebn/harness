import { useEffect, useState, type ReactNode } from "react";
import {
  Bot,
  CircleCheck,
  CircleDot,
  ExternalLink,
  GitMerge,
  GitPullRequest,
  GitPullRequestClosed,
  GitPullRequestDraft,
  Loader2,
  MessageSquare,
  Plug,
} from "lucide-react";
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { Browser, type ForgeItem, type ForgeLabel, type ForgeUser } from "@/lib/backend";
import { timeAgo, useNow } from "@/lib/time";
import { cn } from "@/lib/utils";
import { itemNumber } from "@/stores/forge-store";
import { useLayout } from "@/stores/layout-store";

/** Loads data when `deps` change; `reload` asks again. Keeps the last data while reloading. */
export function useLoad<T>(fn: (() => Promise<T>) | null, deps: unknown[]) {
  const [state, setState] = useState<{ data?: T; error?: string; loading: boolean }>({ loading: !!fn });
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!fn) {
      setState({ loading: false });
      return;
    }
    let live = true;
    setState((s) => ({ ...s, loading: true, error: undefined }));
    fn().then(
      (data) => live && setState({ data, loading: false }),
      (err: unknown) => live && setState({ error: err instanceof Error ? err.message : String(err), loading: false }),
    );
    return () => {
      live = false;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [...deps, n]);
  return { ...state, reload: () => setN((x) => x + 1) };
}

/** An issue's or merge request's state, as its icon. */
export function StateIcon({ item, className }: { item: Pick<ForgeItem, "type" | "state" | "draft">; className?: string }) {
  const c = cn("size-4 shrink-0", className);
  if (item.type === "issue") {
    return item.state === "open" ? <CircleDot className={cn(c, "text-emerald-500")} /> : <CircleCheck className={cn(c, "text-violet-500")} />;
  }
  if (item.state === "merged") return <GitMerge className={cn(c, "text-violet-500")} />;
  if (item.state === "closed") return <GitPullRequestClosed className={cn(c, "text-red-500")} />;
  if (item.draft) return <GitPullRequestDraft className={cn(c, "text-muted-foreground")} />;
  return <GitPullRequest className={cn(c, "text-emerald-500")} />;
}

export function StateBadge({ item }: { item: Pick<ForgeItem, "type" | "state" | "draft"> }) {
  const text = item.state === "open" ? (item.draft ? "Draft" : "Open") : item.state === "merged" ? "Merged" : "Closed";
  const tone =
    item.state === "open" && !item.draft
      ? "bg-emerald-500/15 text-emerald-600 dark:text-emerald-400"
      : item.state === "open"
        ? "bg-muted text-muted-foreground"
        : item.state === "merged" || item.type === "issue"
          ? "bg-violet-500/15 text-violet-600 dark:text-violet-400"
          : "bg-red-500/15 text-red-600 dark:text-red-400";
  return (
    <span className={cn("inline-flex h-6 items-center gap-1 rounded-full px-2 text-xs font-medium", tone)}>
      <StateIcon item={item} className="size-3.5 text-current" />
      {text}
    </span>
  );
}

export function LabelChip({ label }: { label: ForgeLabel }) {
  return (
    <span
      className="inline-flex h-[18px] max-w-40 items-center truncate rounded-full border px-1.5 text-[11px] leading-none"
      style={label.color ? { borderColor: `${label.color}99`, backgroundColor: `${label.color}26` } : undefined}
    >
      {label.name}
    </span>
  );
}

export function Avatar({ user, className }: { user: ForgeUser; className?: string }) {
  return user.avatarUrl ? (
    <img src={user.avatarUrl} alt="" title={user.login} className={cn("size-5 shrink-0 rounded-full bg-muted", className)} />
  ) : (
    <span
      title={user.login}
      className={cn("flex size-5 shrink-0 items-center justify-center rounded-full bg-muted text-[10px] uppercase", className)}
    >
      {user.login.slice(0, 1)}
    </span>
  );
}

/** A small icon button with a tooltip. */
export function ActionButton({
  label,
  onClick,
  children,
  className,
}: {
  label: string;
  onClick: () => void;
  children: ReactNode;
  className?: string;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          aria-label={label}
          onClick={(e) => {
            e.stopPropagation();
            onClick();
          }}
          className={cn(
            "flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-foreground/[0.07] hover:text-foreground [&_svg]:size-3.5",
            className,
          )}
        >
          {children}
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom">{label}</TooltipContent>
    </Tooltip>
  );
}

/** Starts a chat on an item; spins while it starts. */
export function SendButton({ onSend, compact }: { onSend: () => Promise<void>; compact?: boolean }) {
  const [busy, setBusy] = useState(false);
  const run = async () => {
    if (busy) return;
    setBusy(true);
    try {
      await onSend();
    } catch (err) {
      useLayout.getState().notify(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };
  if (compact) {
    return (
      <ActionButton label="Send to agent" onClick={() => void run()}>
        {busy ? <Loader2 className="animate-spin" /> : <Bot />}
      </ActionButton>
    );
  }
  return (
    <Button size="sm" onClick={() => void run()} disabled={busy} className="h-7 gap-1.5 text-xs">
      {busy ? <Loader2 className="size-3.5 animate-spin" /> : <Bot className="size-3.5" />}
      Send to agent
    </Button>
  );
}

/** One issue or merge request in a list. */
export function ItemRow({
  item,
  selected,
  showRepo,
  onOpen,
  onSend,
}: {
  item: ForgeItem;
  selected?: boolean;
  showRepo?: boolean;
  onOpen: () => void;
  onSend: () => Promise<void>;
}) {
  const now = useNow();
  return (
    <div
      role="button"
      onClick={onOpen}
      className={cn(
        "group/row flex cursor-default gap-2.5 rounded-lg px-2.5 py-2 hover:bg-foreground/[0.04]",
        selected && "bg-foreground/[0.07] hover:bg-foreground/[0.07]",
      )}
    >
      <StateIcon item={item} className="mt-0.5" />
      <div className="flex min-w-0 flex-1 flex-col gap-1">
        <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 gap-y-1">
          <span className="min-w-0 text-[13px] leading-snug font-medium break-words">{item.title}</span>
          {item.labels.map((l) => (
            <LabelChip key={l.name} label={l} />
          ))}
        </div>
        <div className="flex min-w-0 items-center gap-1 text-[11px] text-muted-foreground">
          <span className="truncate">
            {showRepo && <span>{item.repo}</span>}
            {itemNumber(item)} · {item.author.login} · updated {timeAgo(item.updatedAt, now)}
            {item.type === "mr" && item.sourceBranch && ` · ${item.sourceBranch}`}
          </span>
          {item.comments > 0 && (
            <span className="flex shrink-0 items-center gap-0.5">
              · <MessageSquare className="size-3" /> {item.comments}
            </span>
          )}
        </div>
      </div>
      <div className="flex shrink-0 items-start gap-0.5">
        <div className="flex -space-x-1.5 pt-0.5 group-hover/row:hidden">
          {item.assignees.slice(0, 3).map((u) => (
            <Avatar key={u.login} user={u} className="ring-2 ring-(--pane-focused)" />
          ))}
        </div>
        <div className="hidden items-center gap-0.5 group-hover/row:flex">
          <SendButton compact onSend={onSend} />
          <ActionButton label="Open in browser" onClick={() => Browser.openUrl(item.url)}>
            <ExternalLink />
          </ActionButton>
        </div>
      </div>
    </div>
  );
}

const linkComponents: Components = {
  a: ({ href, children }) => (
    <a
      href={href}
      onClick={(e) => {
        e.preventDefault();
        if (href) Browser.openUrl(href);
      }}
    >
      {children}
    </a>
  ),
  img: ({ src, alt }) => (typeof src === "string" ? <img src={src} alt={alt ?? ""} className="max-h-80 max-w-full rounded-md border" /> : null),
};
const remarkPlugins = [remarkGfm];

/** Issue and comment text (GitHub/GitLab Markdown). */
export function Body({ text }: { text: string }) {
  if (!text.trim()) return <p className="text-xs text-muted-foreground italic">No description.</p>;
  return (
    <div className="prose-chat text-[13px] select-text [&_table]:my-2 [&_td]:border [&_td]:px-2 [&_th]:border [&_th]:px-2">
      <Markdown remarkPlugins={remarkPlugins} components={linkComponents}>
        {text}
      </Markdown>
    </div>
  );
}

/** Shown in place of a view until a GitHub or GitLab account is connected. */
export function ConnectPrompt() {
  return (
    <div className="flex h-full flex-col items-center justify-center gap-3 p-6 text-center">
      <Plug className="size-6 text-muted-foreground" />
      <div className="flex flex-col gap-1">
        <p className="text-sm font-medium">Connect GitHub or GitLab</p>
        <p className="max-w-72 text-xs text-muted-foreground">
          Add an account with a personal access token to see issues, boards, merge requests and your todos.
        </p>
      </div>
      <Button size="sm" variant="outline" onClick={() => useLayout.getState().setSettingsOpen(true, "connections")}>
        Add account
      </Button>
    </div>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="flex h-32 items-center justify-center px-4 text-center text-xs text-muted-foreground">{children}</div>;
}

export function Errors({ errors }: { errors: string[] }) {
  if (!errors.length) return null;
  return (
    <div className="mx-2 mb-1 flex flex-col gap-0.5 rounded-md bg-destructive/10 px-2.5 py-1.5 text-[11px] text-destructive">
      {errors.map((e) => (
        <span key={e} className="break-words">
          {e}
        </span>
      ))}
    </div>
  );
}
