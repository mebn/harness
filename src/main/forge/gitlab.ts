// GitLab (gitlab.com or self-managed), REST API v4.
import type { ForgeBoard, ForgeDetail, ForgeItem, ForgeLabel, ForgeQuery, ForgeRef, ForgeTodo, ForgeUser } from "@shared/forge";
import type { Client, Me } from "./client";
import { ms, request } from "./http";

/* eslint-disable @typescript-eslint/no-explicit-any */
type J = any;

const user = (u: J): ForgeUser => ({ login: u?.username ?? "ghost", avatarUrl: u?.avatar_url ?? "" });
const label = (l: J): ForgeLabel => (typeof l === "string" ? { name: l, color: "" } : { name: l?.name ?? "", color: l?.color ?? "" });

/** "group/sub/project#12" or "group/project!5" -> its project path. */
const repoOf = (x: J) => String(x?.references?.full ?? "").replace(/[#!]\d+$/, "");

const TODO_ACTIONS: Record<string, string> = {
  assigned: "Assigned",
  mentioned: "Mentioned",
  build_failed: "Pipeline failed",
  marked: "Added as a to-do",
  approval_required: "Approval required",
  unmergeable: "Can't be merged",
  directly_addressed: "Mentioned",
  merge_train_removed: "Removed from merge train",
  review_requested: "Review requested",
  member_access_requested: "Access requested",
  review_submitted: "Review submitted",
};

export class GitLab implements Client {
  private api: string;
  private headers: Record<string, string>;
  private login = "";

  constructor(
    private accountId: string,
    host: string,
    token: string,
  ) {
    this.api = `https://${host}/api/v4`;
    this.headers = { "PRIVATE-TOKEN": token };
  }

  private get<T = J>(path: string): Promise<T> {
    return request<T>(this.api + path, this.headers);
  }

  private project(repo: string) {
    return `/projects/${encodeURIComponent(repo)}`;
  }

  private kindPath(type: ForgeRef["type"]) {
    return type === "mr" ? "merge_requests" : "issues";
  }

  async me(): Promise<Me> {
    const u = await this.get("/user");
    this.login = u.username;
    return { login: u.username, name: u.name ?? u.username, avatarUrl: u.avatar_url ?? "" };
  }

  private item(x: J, type: ForgeRef["type"], repo?: string): ForgeItem {
    return {
      accountId: this.accountId,
      kind: "gitlab",
      repo: repo ?? repoOf(x),
      number: x.iid,
      type,
      title: x.title ?? "",
      state: x.state === "merged" ? "merged" : x.state === "opened" ? "open" : "closed",
      draft: !!(x.draft ?? x.work_in_progress),
      author: user(x.author),
      assignees: (x.assignees ?? (x.assignee ? [x.assignee] : [])).map(user),
      labels: (x.labels ?? []).map(label),
      comments: x.user_notes_count ?? 0,
      url: x.web_url ?? "",
      createdAt: ms(x.created_at),
      updatedAt: ms(x.updated_at),
      sourceBranch: x.source_branch,
      targetBranch: x.target_branch,
    };
  }

  async list(q: ForgeQuery): Promise<ForgeItem[]> {
    const kind = this.kindPath(q.type);
    const params = new URLSearchParams({ per_page: "50", order_by: "updated_at", sort: "desc", with_labels_details: "true" });
    // Closed merge requests include merged ones, as on GitHub.
    params.set("state", q.state === "open" ? "opened" : q.state === "closed" && q.type === "issue" ? "closed" : "all");
    if (q.search?.trim()) params.set("search", q.search.trim());
    let path: string;
    if (q.scope === "repo") {
      path = `${this.project(q.repo ?? "")}/${kind}`;
    } else {
      path = `/${kind}`;
      if (q.scope === "review") {
        if (!this.login) await this.me();
        params.set("reviewer_username", this.login);
        params.set("scope", "all");
      } else {
        params.set("scope", q.scope === "assigned" ? "assigned_to_me" : "created_by_me");
      }
    }
    const res = await this.get<J[]>(`${path}?${params}`);
    let items = (res ?? []).map((x) => this.item(x, q.type, q.scope === "repo" ? q.repo : undefined));
    if (q.state === "closed" && q.type === "mr") items = items.filter((i) => i.state !== "open");
    return items;
  }

  async detail(ref: ForgeRef): Promise<ForgeDetail> {
    const base = `${this.project(ref.repo)}/${this.kindPath(ref.type)}/${ref.number}`;
    const [x, notes] = await Promise.all([this.get(base), this.get<J[]>(`${base}/notes?sort=asc&order_by=created_at&per_page=100`)]);
    return {
      ...this.item(x, ref.type, ref.repo),
      body: x.description ?? "",
      discussion: (notes ?? [])
        .filter((n) => !n.system)
        .map((n) => ({ id: String(n.id), author: user(n.author), body: n.body ?? "", createdAt: ms(n.created_at) })),
    };
  }

  async comment(ref: ForgeRef, body: string): Promise<void> {
    await request(`${this.api}${this.project(ref.repo)}/${this.kindPath(ref.type)}/${ref.number}/notes`, this.headers, {
      method: "POST",
      body: { body },
    });
  }

  async setOpen(ref: ForgeRef, open: boolean): Promise<void> {
    await request(`${this.api}${this.project(ref.repo)}/${this.kindPath(ref.type)}/${ref.number}`, this.headers, {
      method: "PUT",
      body: { state_event: open ? "reopen" : "close" },
    });
  }

  /** The project's issue boards: Open, one column per label list, Closed. */
  async boards(repo: string): Promise<ForgeBoard[]> {
    const p = this.project(repo);
    const common = "per_page=100&order_by=updated_at&with_labels_details=true";
    const [boards, open, closed] = await Promise.all([
      this.get<J[]>(`${p}/boards`).catch(() => [] as J[]),
      this.get<J[]>(`${p}/issues?state=opened&${common}`),
      this.get<J[]>(`${p}/issues?state=closed&${common.replace("100", "20")}`),
    ]);
    const openItems = (open ?? []).map((x) => this.item(x, "issue", repo));
    const closedItems = (closed ?? []).map((x) => this.item(x, "issue", repo));
    const list = boards?.length ? boards : [{ id: "default", name: "Issues", lists: [] }];
    return list.map((b) => {
      const lists: J[] = [...(b.lists ?? [])].filter((l) => l.label).sort((a, c) => (a.position ?? 0) - (c.position ?? 0));
      const names = new Set(lists.map((l) => l.label.name));
      return {
        id: String(b.id),
        name: b.name || "Development",
        columns: [
          { name: "Open", color: "", items: openItems.filter((i) => !i.labels.some((l) => names.has(l.name))) },
          ...lists.map((l) => ({
            name: l.label.name,
            color: l.label.color ?? "",
            items: openItems.filter((i) => i.labels.some((x) => x.name === l.label.name)),
          })),
          { name: "Closed", color: "", items: closedItems },
        ],
      };
    });
  }

  async todos(): Promise<ForgeTodo[]> {
    const res = await this.get<J[]>("/todos?state=pending&per_page=50");
    return (res ?? []).map((t) => {
      const type = t.target_type === "MergeRequest" ? "mr" : t.target_type === "Issue" ? "issue" : undefined;
      const repo = t.project?.path_with_namespace ?? "";
      return {
        id: `todo:${t.id}`,
        accountId: this.accountId,
        kind: "gitlab",
        reason: TODO_ACTIONS[t.action_name] ?? String(t.action_name ?? "").replace(/_/g, " "),
        title: t.target?.title ?? t.body ?? "",
        repo,
        url: t.target_url ?? t.target?.web_url ?? "",
        updatedAt: ms(t.updated_at),
        ref: type && t.target?.iid ? { accountId: this.accountId, repo, number: t.target.iid, type } : undefined,
      } satisfies ForgeTodo;
    });
  }
}
