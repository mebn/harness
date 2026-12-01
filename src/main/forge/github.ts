// GitHub (github.com or GitHub Enterprise Server): REST for lists and details, GraphQL for
// Projects (the boards).
import type { ForgeBoard, ForgeBoardColumn, ForgeDetail, ForgeItem, ForgeLabel, ForgeQuery, ForgeRef, ForgeTodo, ForgeUser } from "@shared/forge";
import type { Client, Me } from "./client";
import { HttpError, ms, request } from "./http";

/* eslint-disable @typescript-eslint/no-explicit-any */
type J = any;

const user = (u: J): ForgeUser => ({ login: u?.login ?? "ghost", avatarUrl: u?.avatar_url ?? u?.avatarUrl ?? "" });
const label = (l: J): ForgeLabel => (typeof l === "string" ? { name: l, color: "" } : { name: l?.name ?? "", color: l?.color ? `#${l.color}` : "" });

/** "https://api.github.com/repos/owner/name" -> "owner/name". */
const repoOf = (apiUrl: string) => apiUrl.split("/repos/")[1] ?? "";

// Project field option colors, as GitHub names them.
const OPTION_COLORS: Record<string, string> = {
  GRAY: "#8b949e",
  BLUE: "#4493f8",
  GREEN: "#3fb950",
  YELLOW: "#d29922",
  ORANGE: "#db6d28",
  RED: "#f85149",
  PINK: "#db61a2",
  PURPLE: "#ab7df8",
};

const ITEM_FIELDS = `number title state url createdAt updatedAt author { login avatarUrl } repository { nameWithOwner }
  labels(first: 10) { nodes { name color } } assignees(first: 5) { nodes { login avatarUrl } } comments { totalCount }`;

const BOARDS_QUERY = `query($owner: String!, $name: String!) {
  repository(owner: $owner, name: $name) {
    projectsV2(first: 10, orderBy: { field: UPDATED_AT, direction: DESC }) {
      nodes {
        id title
        field(name: "Status") { ... on ProjectV2SingleSelectField { options { name color } } }
        items(first: 100) {
          nodes {
            fieldValueByName(name: "Status") { ... on ProjectV2ItemFieldSingleSelectValue { name } }
            content {
              __typename
              ... on Issue { ${ITEM_FIELDS} }
              ... on PullRequest { ${ITEM_FIELDS} isDraft headRefName baseRefName }
            }
          }
        }
      }
    }
  }
}`;

export class GitHub implements Client {
  private api: string;
  private graphql: string;
  private headers: Record<string, string>;

  constructor(
    private accountId: string,
    host: string,
    token: string,
  ) {
    const dotCom = host === "github.com";
    this.api = dotCom ? "https://api.github.com" : `https://${host}/api/v3`;
    this.graphql = dotCom ? "https://api.github.com/graphql" : `https://${host}/api/graphql`;
    this.headers = {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
    };
  }

  private get<T = J>(path: string): Promise<T> {
    return request<T>(this.api + path, this.headers);
  }

  async me(): Promise<Me> {
    const u = await this.get("/user");
    return { login: u.login, name: u.name ?? u.login, avatarUrl: u.avatar_url ?? "" };
  }

  /** A search result or an issue/pull as REST returns it. */
  private item(x: J, repo?: string): ForgeItem {
    const isPr = !!x.pull_request || x.head !== undefined;
    const merged = !!(x.pull_request?.merged_at ?? x.merged_at);
    return {
      accountId: this.accountId,
      kind: "github",
      repo: repo ?? repoOf(x.repository_url ?? ""),
      number: x.number,
      type: isPr ? "mr" : "issue",
      title: x.title ?? "",
      state: merged ? "merged" : x.state === "closed" ? "closed" : "open",
      draft: !!x.draft,
      author: user(x.user),
      assignees: (x.assignees ?? []).map(user),
      labels: (x.labels ?? []).map(label),
      comments: x.comments ?? 0,
      url: x.html_url ?? "",
      createdAt: ms(x.created_at),
      updatedAt: ms(x.updated_at),
      sourceBranch: x.head?.ref,
      targetBranch: x.base?.ref,
    };
  }

  private async search(q: string, perPage = 50): Promise<ForgeItem[]> {
    const res = await this.get(`/search/issues?q=${encodeURIComponent(q)}&sort=updated&order=desc&per_page=${perPage}`);
    return (res.items ?? []).map((x: J) => this.item(x));
  }

  list(q: ForgeQuery): Promise<ForgeItem[]> {
    const parts = [q.type === "mr" ? "is:pr" : "is:issue", "archived:false"];
    if (q.state !== "all") parts.push(`is:${q.state}`);
    if (q.scope === "repo") parts.push(`repo:${q.repo}`);
    else if (q.scope === "assigned") parts.push("assignee:@me");
    else if (q.scope === "created") parts.push("author:@me");
    else if (q.scope === "review") parts.push("review-requested:@me");
    if (q.search?.trim()) parts.push(q.search.trim());
    return this.search(parts.join(" "));
  }

  async detail(ref: ForgeRef): Promise<ForgeDetail> {
    const base = `/repos/${ref.repo}`;
    const [issue, comments, pull] = await Promise.all([
      this.get(`${base}/issues/${ref.number}`),
      this.get<J[]>(`${base}/issues/${ref.number}/comments?per_page=100`),
      ref.type === "mr" ? this.get(`${base}/pulls/${ref.number}`) : Promise.resolve(undefined),
    ]);
    const it = this.item(pull ? { ...issue, ...pull, pull_request: { merged_at: pull.merged_at } } : issue, ref.repo);
    return {
      ...it,
      body: issue.body ?? "",
      discussion: (comments ?? []).map((c) => ({ id: String(c.id), author: user(c.user), body: c.body ?? "", createdAt: ms(c.created_at) })),
    };
  }

  async comment(ref: ForgeRef, body: string): Promise<void> {
    await request(`${this.api}/repos/${ref.repo}/issues/${ref.number}/comments`, this.headers, { method: "POST", body: { body } });
  }

  async setOpen(ref: ForgeRef, open: boolean): Promise<void> {
    await request(`${this.api}/repos/${ref.repo}/issues/${ref.number}`, this.headers, {
      method: "PATCH",
      body: { state: open ? "open" : "closed" },
    });
  }

  /** The repository's Projects, columns by Status; without any, open / in progress / closed issues. */
  async boards(repo: string): Promise<ForgeBoard[]> {
    const [owner, name] = repo.split("/");
    let projects: J[] = [];
    try {
      const res = await request<J>(this.graphql, this.headers, { method: "POST", body: { query: BOARDS_QUERY, variables: { owner, name } } });
      projects = res?.data?.repository?.projectsV2?.nodes ?? [];
    } catch (err) {
      // Tokens without the project scope can't read Projects; fall back below.
      if (!(err instanceof HttpError)) throw err;
    }
    const boards: ForgeBoard[] = projects.filter(Boolean).map((p) => {
      const options: J[] = p.field?.options ?? [];
      const columns: ForgeBoardColumn[] = options.map((o) => ({ name: o.name, color: OPTION_COLORS[o.color] ?? "", items: [] }));
      const none: ForgeBoardColumn = { name: "No status", color: "", items: [] };
      for (const node of p.items?.nodes ?? []) {
        const c = node?.content;
        if (!c || (c.__typename !== "Issue" && c.__typename !== "PullRequest")) continue;
        const item = this.graphItem(c);
        const status = node.fieldValueByName?.name;
        (columns.find((col) => col.name === status) ?? none).items.push(item);
      }
      return { id: p.id, name: p.title, columns: none.items.length ? [none, ...columns] : columns };
    });
    if (boards.length) return boards;

    const [open, closed] = await Promise.all([this.search(`repo:${repo} is:issue is:open`, 100), this.search(`repo:${repo} is:issue is:closed`, 20)]);
    return [
      {
        id: "default",
        name: "Issues",
        columns: [
          { name: "Open", color: "#3fb950", items: open.filter((i) => i.assignees.length === 0) },
          { name: "In progress", color: "#d29922", items: open.filter((i) => i.assignees.length > 0) },
          { name: "Closed", color: "#ab7df8", items: closed },
        ],
      },
    ];
  }

  private graphItem(c: J): ForgeItem {
    const isPr = c.__typename === "PullRequest";
    return {
      accountId: this.accountId,
      kind: "github",
      repo: c.repository?.nameWithOwner ?? "",
      number: c.number,
      type: isPr ? "mr" : "issue",
      title: c.title ?? "",
      state: c.state === "MERGED" ? "merged" : c.state === "CLOSED" ? "closed" : "open",
      draft: !!c.isDraft,
      author: user(c.author),
      assignees: (c.assignees?.nodes ?? []).map(user),
      labels: (c.labels?.nodes ?? []).map(label),
      comments: c.comments?.totalCount ?? 0,
      url: c.url ?? "",
      createdAt: ms(c.createdAt),
      updatedAt: ms(c.updatedAt),
      sourceBranch: c.headRefName,
      targetBranch: c.baseRefName,
    };
  }

  /** Review requests, then unread notifications (tokens without that scope just skip them). */
  async todos(): Promise<ForgeTodo[]> {
    const [reviews, notes] = await Promise.all([
      this.search("is:pr is:open archived:false review-requested:@me"),
      this.get<J[]>("/notifications?per_page=50").catch(() => [] as J[]),
    ]);
    const out: ForgeTodo[] = reviews.map((r) => ({
      id: `review:${r.repo}#${r.number}`,
      accountId: this.accountId,
      kind: "github",
      reason: "Review requested",
      title: r.title,
      repo: r.repo,
      url: r.url,
      updatedAt: r.updatedAt,
      ref: { accountId: this.accountId, repo: r.repo, number: r.number, type: "mr" },
    }));
    const seen = new Set(out.map((t) => t.id.slice("review:".length)));
    for (const n of notes ?? []) {
      const repo = n.repository?.full_name ?? "";
      const api: string = n.subject?.url ?? "";
      const m = /\/(issues|pulls)\/(\d+)$/.exec(api);
      const ref: ForgeRef | undefined = m
        ? { accountId: this.accountId, repo, number: Number(m[2]), type: m[1] === "pulls" ? "mr" : "issue" }
        : undefined;
      if (ref && seen.has(`${repo}#${ref.number}`)) continue;
      const web = ref ? `${n.repository?.html_url}/${ref.type === "mr" ? "pull" : "issues"}/${ref.number}` : (n.repository?.html_url ?? "");
      out.push({
        id: `note:${n.id}`,
        accountId: this.accountId,
        kind: "github",
        reason: NOTIFICATION_REASONS[n.reason] ?? String(n.reason ?? "").replace(/_/g, " "),
        title: n.subject?.title ?? "",
        repo,
        url: web,
        updatedAt: ms(n.updated_at),
        ref,
      });
    }
    return out;
  }
}

const NOTIFICATION_REASONS: Record<string, string> = {
  assign: "Assigned",
  author: "Activity on yours",
  comment: "New comment",
  ci_activity: "CI activity",
  invitation: "Invitation",
  manual: "Subscribed",
  mention: "Mentioned",
  review_requested: "Review requested",
  security_alert: "Security alert",
  state_change: "State changed",
  subscribed: "Watching",
  team_mention: "Team mentioned",
};
