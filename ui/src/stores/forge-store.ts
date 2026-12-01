import { create } from "zustand";
import { ForgeService, type ForgeAccount, type ForgeDetail, type ForgeItem, type ForgeRef, type WorkspaceRepo } from "@/lib/backend";
import { useApp } from "./app-store";
import { useGroups } from "./group-store";
import { useLayout } from "./layout-store";

type ForgeState = {
  accounts: ForgeAccount[];
  /** False until the accounts have been loaded once. */
  loaded: boolean;
  /** Each workspace's repository (null: none, or no git remote), by project id, once looked up. */
  repos: Record<string, WorkspaceRepo | null>;
  loadAccounts: () => Promise<void>;
  addAccount: (kind: ForgeAccount["kind"], host: string, token: string) => Promise<void>;
  removeAccount: (id: string) => Promise<void>;
  /** Looks up a workspace's repository (cached; `fresh` asks again). */
  repoOf: (projectId: string, fresh?: boolean) => Promise<WorkspaceRepo | null>;
};

export const useForge = create<ForgeState>((set, get) => ({
  accounts: [],
  loaded: false,
  repos: {},

  loadAccounts: async () => {
    const accounts = (await ForgeService.Accounts()) ?? [];
    set({ accounts, loaded: true });
  },

  addAccount: async (kind, host, token) => {
    await ForgeService.AddAccount(kind, host, token);
    // Workspaces on that server can now be matched.
    set({ repos: {} });
    await get().loadAccounts();
  },

  removeAccount: async (id) => {
    await ForgeService.RemoveAccount(id);
    set({ repos: {} });
    await get().loadAccounts();
  },

  repoOf: async (projectId, fresh) => {
    if (!fresh && projectId in get().repos) return get().repos[projectId];
    let repo: WorkspaceRepo | null = null;
    try {
      repo = await ForgeService.WorkspaceRepo(projectId);
    } catch {
      repo = null;
    }
    set({ repos: { ...get().repos, [projectId]: repo } });
    return repo;
  },
}));

export const refKey = (r: ForgeRef) => `${r.accountId}:${r.repo}:${r.type}:${r.number}`;

/** "#12" for issues, "!12" (GitLab) or "#12" (GitHub) for merge requests. */
export function itemNumber(item: Pick<ForgeItem, "number" | "type" | "kind">): string {
  return `${item.type === "mr" && item.kind === "gitlab" ? "!" : "#"}${item.number}`;
}

/** The workspace whose remote is the item's repository, if one is. */
async function workspaceFor(ref: ForgeRef): Promise<string | undefined> {
  const { tree } = useApp.getState();
  const repos = await Promise.all(tree.map((n) => useForge.getState().repoOf(n.project.id)));
  const i = repos.findIndex((r) => r && r.accountId === ref.accountId && r.repo.toLowerCase() === ref.repo.toLowerCase());
  return i >= 0 ? tree[i].project.id : undefined;
}

const MAX_BODY = 8000;

/** What a new chat is told about an issue or merge request. */
function promptFor(item: ForgeDetail): string {
  let body = item.body.trim();
  if (body.length > MAX_BODY) body = `${body.slice(0, MAX_BODY)}\n\n…(truncated, see the link for the rest)`;
  const what = item.type === "mr" ? (item.kind === "gitlab" ? "merge request" : "pull request") : "issue";
  const lines = [
    item.type === "mr" ? `Look at ${what} ${item.repo}${itemNumber(item)}: ${item.title}` : `Work on ${what} ${item.repo}${itemNumber(item)}: ${item.title}`,
    item.url,
  ];
  if (item.type === "mr" && item.sourceBranch) lines.push(`Branch: ${item.sourceBranch} → ${item.targetBranch}`);
  if (body) lines.push("", body);
  return lines.join("\n");
}

/**
 * Starts a new chat on an issue or merge request: in `projectId` (the workspace it was sent
 * from), else the workspace whose repository it belongs to, else the active one. The chat is
 * told about it and the issue opens beside it in the panel.
 */
export async function sendToAgent(ref: ForgeRef, projectId?: string): Promise<void> {
  const item = await ForgeService.Detail({ accountId: ref.accountId, repo: ref.repo, number: ref.number, type: ref.type });
  const groups = useGroups.getState();
  const active = groups.groups.find((g) => g.id === groups.activeId);
  const target = projectId ?? (await workspaceFor(item)) ?? active?.projectId ?? useApp.getState().tree[0]?.project.id;
  if (!target) {
    useLayout.getState().notify("Add a workspace first");
    return;
  }
  const prompt = promptFor(item);
  // Keep the worktree when sending from a group in that worktree's workspace.
  await groups.newGroup(target, active?.projectId === target ? active.worktree : undefined);
  const g = useGroups.getState().groups.find((x) => x.id === useGroups.getState().activeId);
  if (!g) return;
  useLayout.getState().setForgeView(null);
  useGroups.getState().openItem(g.id, item, item.title);
  await useApp.getState().send(g.sessionId, prompt);
}
