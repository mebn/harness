import { useState } from "react";
import { ExternalLink, Loader2, RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Browser, ForgeService, type ForgeRef } from "@/lib/backend";
import { timeAgo, useNow } from "@/lib/time";
import { itemNumber, sendToAgent } from "@/stores/forge-store";
import { useLayout } from "@/stores/layout-store";
import { ActionButton, Avatar, Body, Errors, LabelChip, SendButton, StateBadge, useLoad } from "./parts";

/**
 * One issue or merge request: description, discussion, a comment box, and starting a chat on
 * it. `projectId` is the workspace a chat starts in (else the one for its repository).
 */
export function ItemView({ itemRef, projectId }: { itemRef: ForgeRef; projectId?: string }) {
  const { accountId, repo, number, type } = itemRef;
  const { data: item, error, loading, reload } = useLoad(() => ForgeService.Detail({ accountId, repo, number, type }), [accountId, repo, number, type]);
  const now = useNow();
  const [comment, setComment] = useState("");
  const [busy, setBusy] = useState(false);

  const act = async (fn: () => Promise<void>) => {
    setBusy(true);
    try {
      await fn();
      reload();
    } catch (err) {
      useLayout.getState().notify(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  if (!item) {
    return (
      <div className="flex h-full items-center justify-center p-4">
        {loading ? <Loader2 className="size-4 animate-spin text-muted-foreground" /> : <Errors errors={[error ?? "Not found"]} />}
      </div>
    );
  }

  const ref = { accountId, repo, number, type };
  return (
    <div className="flex h-full flex-col overflow-y-auto">
      <div className="flex flex-col gap-2.5 border-b px-4 pt-3 pb-3">
        <div className="flex items-start gap-2">
          <h2 className="min-w-0 flex-1 text-base leading-snug font-semibold break-words select-text">
            {item.title} <span className="font-normal text-muted-foreground">{itemNumber(item)}</span>
          </h2>
          <ActionButton label="Refresh" onClick={reload}>
            <RefreshCw className={loading ? "animate-spin" : undefined} />
          </ActionButton>
          <ActionButton label="Open in browser" onClick={() => Browser.openUrl(item.url)}>
            <ExternalLink />
          </ActionButton>
        </div>
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5 text-xs text-muted-foreground">
          <StateBadge item={item} />
          <span>
            {item.repo} · opened {timeAgo(item.createdAt, now)} by {item.author.login}
          </span>
          {item.type === "mr" && item.sourceBranch && (
            <span className="rounded bg-muted px-1.5 font-mono text-[11px]">
              {item.sourceBranch} → {item.targetBranch}
            </span>
          )}
        </div>
        {(item.labels.length > 0 || item.assignees.length > 0) && (
          <div className="flex flex-wrap items-center gap-1.5">
            {item.labels.map((l) => (
              <LabelChip key={l.name} label={l} />
            ))}
            {item.assignees.map((u) => (
              <span key={u.login} className="flex items-center gap-1 text-[11px] text-muted-foreground">
                <Avatar user={u} className="size-4" /> {u.login}
              </span>
            ))}
          </div>
        )}
        <div className="flex flex-wrap items-center gap-1.5">
          <SendButton onSend={() => sendToAgent(item, projectId)} />
          {item.state !== "merged" && (
            <Button
              size="sm"
              variant="outline"
              disabled={busy}
              className="h-7 text-xs"
              onClick={() => void act(() => ForgeService.SetOpen(ref, item.state !== "open"))}
            >
              {item.state === "open" ? "Close" : "Reopen"}
            </Button>
          )}
        </div>
      </div>

      <div className="flex flex-col gap-4 px-4 py-3">
        <Comment login={item.author.login} avatar={item.author.avatarUrl} at={timeAgo(item.createdAt, now)} text={item.body} />
        {item.discussion.map((c) => (
          <Comment key={c.id} login={c.author.login} avatar={c.author.avatarUrl} at={timeAgo(c.createdAt, now)} text={c.body} />
        ))}
        <div className="flex flex-col gap-2">
          <Textarea
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            placeholder="Leave a comment"
            className="min-h-20 text-[13px]"
            onKeyDown={(e) => {
              if (e.key === "Enter" && (e.metaKey || e.ctrlKey) && comment.trim()) {
                e.preventDefault();
                void act(async () => {
                  await ForgeService.Comment(ref, comment.trim());
                  setComment("");
                });
              }
            }}
          />
          <div className="flex justify-end">
            <Button
              size="sm"
              variant="outline"
              disabled={busy || !comment.trim()}
              className="h-7 text-xs"
              onClick={() =>
                void act(async () => {
                  await ForgeService.Comment(ref, comment.trim());
                  setComment("");
                })
              }
            >
              Comment
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}

function Comment({ login, avatar, at, text }: { login: string; avatar: string; at: string; text: string }) {
  return (
    <div className="flex gap-2.5">
      <Avatar user={{ login, avatarUrl: avatar }} className="mt-0.5 size-6" />
      <div className="min-w-0 flex-1 rounded-lg border">
        <div className="border-b bg-muted/40 px-3 py-1.5 text-xs text-muted-foreground">
          <span className="font-medium text-foreground">{login}</span> · {at}
        </div>
        <div className="px-3 py-2">
          <Body text={text} />
        </div>
      </div>
    </div>
  );
}
