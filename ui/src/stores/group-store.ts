import { create } from "zustand";
import { useMemo } from "react";
import type { ForgeRef, ProjectTree, Session } from "@/lib/backend";
import { ProjectService } from "@/lib/backend";
import { projectLastUsed, sessionState, strongest, type ActivityState } from "@/lib/session-state";
import { storage } from "@/lib/storage";
import { uid, type PanelKind, type Tab } from "@/lib/tabs";
import { findSession, useApp } from "./app-store";
import { useLayout } from "./layout-store";
import { useSort, type SortState } from "./sort-store";

const KEY = "harness.groups.v2";
const SAVE_DELAY_MS = 250;

/**
 * A group: one chat, always shown in the middle, and the tabs of the panel on the right.
 * Listed in the sidebar under its workspace.
 */
export type Group = {
  id: string;
  projectId: string;
  /** The group's chat; it lives as long as the group. */
  sessionId: string;
  /** Set when renamed; otherwise the title comes from the chat. */
  title?: string;
  createdAt: number;
  /** The right panel's tabs. */
  tabs: Tab[];
  /** The panel tab shown; null shows the choices for a new tab. */
  activeTab: string | null;
  /**
   * The Claude Code worktree (.claude/worktrees/<name>) the group works in; unset = the
   * workspace folder. Its chat, terminals, files and changes all use it.
   */
  worktree?: string;
};

type Saved = { groups: Group[]; activeId: string | null };

function load(): Saved | null {
  try {
    const raw = storage.get(KEY);
    if (!raw) return null;
    const data = JSON.parse(raw) as Partial<Saved>;
    const groups = (Array.isArray(data.groups) ? data.groups : []).filter(
      (g) => g && g.id && g.projectId && g.sessionId && Array.isArray(g.tabs),
    );
    return { groups, activeId: data.activeId ?? null };
  } catch {
    return null;
  }
}

function makeGroup(session: Session, createdAt = Date.now()): Group {
  return {
    id: uid("group"),
    projectId: session.projectId,
    sessionId: session.id,
    createdAt,
    tabs: [],
    activeTab: null,
    worktree: session.worktree || undefined,
  };
}

/** Creates a panel tab of a kind. */
function createTab(kind: PanelKind, projectId: string): Tab {
  if (kind === "terminal") {
    const { tree, system } = useApp.getState();
    const project = tree.find((n) => n.project.id === projectId)?.project;
    return { id: uid("tab"), kind, admin: !!project && canElevate(project, system.os) && project.runAsAdmin };
  }
  return { id: uid("tab"), kind };
}

/** Whether terminals of a workspace can run as administrator (Windows folders only). */
export function canElevate(project: { env: string }, os: string): boolean {
  return os === "windows" && project.env !== "wsl";
}

/** A chat closed before anything was sent leaves no history behind. */
function discardIfEmpty(sessionId: string) {
  const { messages, deleteSession } = useApp.getState();
  if (messages[sessionId]?.length === 0) void deleteSession(sessionId);
}

/** Most recent of the group's creation and its chat's activity. */
export function groupActivity(g: Group, tree: ProjectTree[]): number {
  const s = findSession(tree, g.sessionId);
  return s && s.updatedAt > g.createdAt ? s.updatedAt : g.createdAt;
}

/** The state of a group's chat (what its sidebar row shows). */
export function groupState(g: Group, tree: ProjectTree[], running: Record<string, boolean>, seen: Record<string, number>) {
  const s = findSession(tree, g.sessionId);
  return s ? sessionState(s, !!running[s.id], seen[s.id]) : "idle";
}

/** A group's name for sorting: its own title, else its chat's. */
function groupName(g: Group, tree: ProjectTree[]): string {
  return g.title || findSession(tree, g.sessionId)?.title || "";
}

// Status sort: finished turns first, then ones waiting for you, failed, working, and idle last.
const STATUS_RANK: Record<ActivityState, number> = { finished: 0, waiting: 1, error: 2, working: 3, idle: 4 };

/** What sidebarOrder needs besides the tree and groups; defaults to the stores' current state. */
export type SortView = {
  sort: Pick<SortState, "mode" | "projects" | "groups">;
  running: Record<string, boolean>;
  seen: Record<string, number>;
};

function currentView(): SortView {
  const { running, seen } = useApp.getState();
  return { sort: useSort.getState(), running, seen };
}

/** Position in a manual order; items not in it (added since) come first. */
function manualCompare(order: string[], a: string, b: string): number | undefined {
  const ia = order.indexOf(a);
  const ib = order.indexOf(b);
  if (ia === -1 && ib === -1) return undefined;
  if (ia === -1) return -1;
  if (ib === -1) return 1;
  return ia - ib;
}

/** Workspaces and each one's groups in sidebar order, by the chosen sort. Ties go to the most recent. */
export function sidebarOrder(tree: ProjectTree[], groups: Group[], view: SortView = currentView()) {
  const { sort, running, seen } = view;
  const nameCmp = (a: string, b: string) => a.localeCompare(b, undefined, { sensitivity: "base", numeric: true });
  const projState = (node: ProjectTree) =>
    strongest((node.sessions ?? []).map((x) => sessionState(x, !!running[x.id], seen[x.id])));

  const compareProjects = (a: ProjectTree, b: ProjectTree): number => {
    const recent = projectLastUsed(b) - projectLastUsed(a);
    switch (sort.mode) {
      case "status":
        return STATUS_RANK[projState(a)] - STATUS_RANK[projState(b)] || recent;
      case "name":
        return nameCmp(a.project.name, b.project.name) || recent;
      case "manual":
        return manualCompare(sort.projects, a.project.id, b.project.id) ?? recent;
      default:
        return recent;
    }
  };
  const compareGroups = (projectId: string) => (a: Group, b: Group): number => {
    const recent = groupActivity(b, tree) - groupActivity(a, tree);
    switch (sort.mode) {
      case "status":
        return STATUS_RANK[groupState(a, tree, running, seen)] - STATUS_RANK[groupState(b, tree, running, seen)] || recent;
      case "name":
        return nameCmp(groupName(a, tree), groupName(b, tree)) || recent;
      case "manual":
        return manualCompare(sort.groups[projectId] ?? [], a.id, b.id) ?? recent;
      default:
        return recent;
    }
  };

  return [...tree].sort(compareProjects).map((node) => ({
    node,
    groups: groups.filter((g) => g.projectId === node.project.id).sort(compareGroups(node.project.id)),
  }));
}

/** The sidebar's current order as ids: workspaces, and each one's groups. */
function shownOrder() {
  const shown = sidebarOrder(useApp.getState().tree, useGroups.getState().groups);
  return {
    projects: shown.map((x) => x.node.project.id),
    groups: Object.fromEntries(shown.map((x) => [x.node.project.id, x.groups.map((g) => g.id)])),
  };
}

/** `ids` with `id` placed at `index` among the others. */
function placed(ids: string[], id: string, index: number): string[] {
  const rest = ids.filter((x) => x !== id);
  rest.splice(Math.max(0, Math.min(index, rest.length)), 0, id);
  return rest;
}

/**
 * Puts a group at `index` among its workspace's other groups. Everything else stays where it
 * is on screen; the sidebar switches to manual order unless the sort already puts it there.
 */
export function moveGroupTo(groupId: string, index: number) {
  const g = useGroups.getState().groups.find((x) => x.id === groupId);
  if (!g) return;
  const order = shownOrder();
  const ids = order.groups[g.projectId] ?? [];
  const next = placed(ids, groupId, index);
  if (next.every((id, i) => id === ids[i])) return;
  useSort.getState().setManual({ projects: order.projects, groups: { ...order.groups, [g.projectId]: next } });
}

/** Puts a workspace at `index` among the others, switching the sidebar to manual order. */
export function moveProjectTo(projectId: string, index: number) {
  const order = shownOrder();
  const next = placed(order.projects, projectId, index);
  if (next.every((id, i) => id === order.projects[i])) return;
  useSort.getState().setManual({ projects: next, groups: order.groups });
}

/** Sidebar order as it is now (reactive): what the sidebar renders and ⌘1–9 counts. */
export function useSidebarOrder() {
  const tree = useApp((s) => s.tree);
  const running = useApp((s) => s.running);
  const seen = useApp((s) => s.seen);
  const groups = useGroups((s) => s.groups);
  const sort = useSort();
  return useMemo(() => sidebarOrder(tree, groups, { sort, running, seen }), [tree, groups, sort, running, seen]);
}

type GroupState = {
  groups: Group[];
  activeId: string | null;
  /** False until the first sync with the project tree (nothing is saved before that). */
  synced: boolean;

  /** Reconciles with the backend: every chat gets a group on first run, deleted ones go. */
  sync: (tree: ProjectTree[]) => void;

  activate: (groupId: string) => void;
  /** Shows a group and, if given, brings one of its panel tabs to the front. */
  reveal: (groupId: string, tabId?: string) => void;
  /** A new group with a new chat. */
  newGroup: (projectId: string, worktree?: string) => Promise<void>;
  /** Moves a group into a worktree (or back to the workspace folder); its chat moves too until it has started. */
  setWorktree: (groupId: string, worktree: string | undefined) => Promise<void>;
  closeGroup: (groupId: string) => void;
  renameGroup: (groupId: string, title: string) => void;
  /** Opens a chat's group, giving it one if it has none. */
  openChat: (session: Session) => void;
  /** Gives a chat started elsewhere (the quick chat) a group, without switching to it. */
  adoptChat: (session: Session) => void;
  goToGroup: (index: number) => void;
  cycleGroup: (delta: number) => void;

  selectTab: (groupId: string, tabId: string) => void;
  /** Steps through the active group's panel tabs. */
  cycleTab: (delta: number) => void;
  /** Opens the panel's new-tab choices (number keys pick one). */
  showNewTab: (groupId: string) => void;
  /** Adds a panel tab of a kind and shows it. */
  addTab: (groupId: string, kind: PanelKind) => void;
  closeTab: (groupId: string, tabId: string) => void;
  /** Puts a panel tab at `index` among the group's other tabs. */
  moveTab: (groupId: string, tabId: string, index: number) => void;
  setTabUrl: (groupId: string, tabId: string, url: string) => void;
  /**
   * Shows a browser tab for the chat's agent: the one it used last, or the group's latest, or
   * (fresh, or when there's none) a new one at url.
   */
  openBrowser: (sessionId: string, url: string, fresh: boolean) => void;
  /** Starts a terminal tab's shell again, as administrator or not. */
  restartTerminal: (groupId: string, tabId: string, admin: boolean) => void;
  /** Shows a workspace file in a panel tab, scrolled to `line`: its existing tab if open. */
  openFile: (groupId: string, path: string, line?: number) => void;
  /** Opens a chat's subagent in a panel tab, or brings its tab to the front. */
  openAgent: (groupId: string, sessionId: string, agentId: string, title: string) => void;
  /** Opens an issue or merge request in a panel tab, or brings its tab to the front. */
  openItem: (groupId: string, ref: ForgeRef, title: string) => void;
};

export const useGroups = create<GroupState>((set, get) => {
  const edit = (groupId: string, fn: (g: Group) => Group) =>
    set({ groups: get().groups.map((g) => (g.id === groupId ? fn(g) : g)) });
  const active = () => get().groups.find((g) => g.id === get().activeId);
  const showPanel = () => useLayout.getState().setPanelOpen(true);

  /** Adds a tab (or updates the existing one `match` finds) and shows it in the panel. */
  const placeTab = (groupId: string, tab: Tab, match?: (t: Tab) => boolean, update?: (t: Tab) => Tab) => {
    edit(groupId, (g) => {
      const existing = match && g.tabs.find(match);
      if (existing) {
        return { ...g, tabs: update ? g.tabs.map((t) => (t.id === existing.id ? update(t) : t)) : g.tabs, activeTab: existing.id };
      }
      return { ...g, tabs: [...g.tabs, tab], activeTab: tab.id };
    });
    showPanel();
  };

  const saved = load();

  return {
    groups: saved?.groups ?? [],
    activeId: saved?.activeId ?? null,
    synced: false,

    sync: (tree) => {
      let { groups, activeId } = get();
      const sessions = tree.flatMap((n) => n.sessions ?? []);

      // First run: every existing chat gets a group.
      if (!get().synced && !saved) {
        groups = sessions.map((s) => makeGroup(s, s.updatedAt));
      }

      // Drop groups of removed workspaces and deleted chats.
      const projects = new Set(tree.map((n) => n.project.id));
      const ids = new Set(sessions.map((s) => s.id));
      groups = groups.filter((g) => projects.has(g.projectId) && ids.has(g.sessionId));

      if (!groups.some((g) => g.id === activeId)) {
        activeId = [...groups].sort((a, b) => groupActivity(b, tree) - groupActivity(a, tree))[0]?.id ?? null;
      }
      set({ groups, activeId, synced: true });
    },

    activate: (groupId) => set({ activeId: groupId }),

    reveal: (groupId, tabId) => {
      const g = get().groups.find((x) => x.id === groupId);
      if (!g) return;
      set({ activeId: groupId });
      // Showing a group leaves a full-window view (issues, boards…).
      useLayout.getState().setForgeView(null);
      if (tabId) get().selectTab(groupId, tabId);
      // Make sure the group is visible in the sidebar.
      const node = useApp.getState().tree.find((n) => n.project.id === g.projectId);
      if (node && !node.project.expanded) void useApp.getState().toggleProject(g.projectId);
    },

    newGroup: async (projectId, worktree) => {
      const session = await useApp.getState().newSession(projectId, worktree);
      const g = makeGroup(session);
      set({ groups: [...get().groups, g] });
      get().reveal(g.id);
    },

    setWorktree: async (groupId, worktree) => {
      const g = get().groups.find((x) => x.id === groupId);
      if (!g || (g.worktree ?? "") === (worktree ?? "")) return;
      edit(groupId, (x) => ({ ...x, worktree: worktree || undefined }));
      const { tree, refreshTree } = useApp.getState();
      const session = findSession(tree, g.sessionId);
      if (!session || session.started) return;
      await ProjectService.SetSessionWorktree(session.id, worktree ?? "").catch(() => {});
      await refreshTree();
    },

    closeGroup: (groupId) => {
      const g = get().groups.find((x) => x.id === groupId);
      if (!g) return;
      discardIfEmpty(g.sessionId);
      const groups = get().groups.filter((x) => x.id !== groupId);
      let activeId = get().activeId;
      if (activeId === groupId) {
        // Prefer another group of the same workspace.
        const tree = useApp.getState().tree;
        const next = [...groups].sort(
          (a, b) =>
            Number(b.projectId === g.projectId) - Number(a.projectId === g.projectId) ||
            groupActivity(b, tree) - groupActivity(a, tree),
        )[0];
        activeId = next?.id ?? null;
      }
      set({ groups, activeId });
    },

    renameGroup: (groupId, title) => edit(groupId, (g) => ({ ...g, title })),

    openChat: (session) => {
      const existing = get().groups.find((g) => g.sessionId === session.id);
      if (existing) return get().reveal(existing.id);
      const g = makeGroup(session);
      set({ groups: [...get().groups, g] });
      get().reveal(g.id);
    },

    adoptChat: (session) => {
      if (get().groups.some((g) => g.sessionId === session.id)) return;
      set({ groups: [...get().groups, makeGroup(session)] });
    },

    goToGroup: (index) => {
      const list = sidebarOrder(useApp.getState().tree, get().groups).flatMap((x) => x.groups);
      const g = list[index];
      if (g) get().reveal(g.id);
    },

    cycleGroup: (delta) => {
      const list = sidebarOrder(useApp.getState().tree, get().groups).flatMap((x) => x.groups);
      if (list.length === 0) return;
      const i = list.findIndex((g) => g.id === get().activeId);
      get().reveal(list[(i + delta + list.length) % list.length].id);
    },

    selectTab: (groupId, tabId) => {
      edit(groupId, (g) => (g.tabs.some((t) => t.id === tabId) ? { ...g, activeTab: tabId } : g));
      showPanel();
    },

    cycleTab: (delta) => {
      const g = active();
      if (!g || g.tabs.length === 0) return;
      const i = g.tabs.findIndex((t) => t.id === g.activeTab);
      get().selectTab(g.id, g.tabs[(i + delta + g.tabs.length) % g.tabs.length].id);
    },

    showNewTab: (groupId) => {
      edit(groupId, (g) => ({ ...g, activeTab: null }));
      showPanel();
    },

    addTab: (groupId, kind) => {
      const g = get().groups.find((x) => x.id === groupId);
      if (g) placeTab(groupId, createTab(kind, g.projectId));
    },

    closeTab: (groupId, tabId) =>
      edit(groupId, (g) => {
        const i = g.tabs.findIndex((t) => t.id === tabId);
        if (i < 0) return g;
        const tabs = g.tabs.filter((t) => t.id !== tabId);
        // The tab beside the closed one comes to the front.
        const activeTab = g.activeTab === tabId ? (tabs[Math.min(i, tabs.length - 1)]?.id ?? null) : g.activeTab;
        return { ...g, tabs, activeTab };
      }),

    moveTab: (groupId, tabId, index) =>
      edit(groupId, (g) => {
        const tab = g.tabs.find((t) => t.id === tabId);
        if (!tab) return g;
        const tabs = g.tabs.filter((t) => t.id !== tabId);
        tabs.splice(Math.max(0, Math.min(index, tabs.length)), 0, tab);
        return { ...g, tabs };
      }),

    setTabUrl: (groupId, tabId, url) =>
      edit(groupId, (g) => ({ ...g, tabs: g.tabs.map((t) => (t.id === tabId ? { ...t, url } : t)) })),

    openBrowser: (sessionId, url, fresh) => {
      const g = get().groups.find((x) => x.sessionId === sessionId);
      if (!g) return;
      const active = g.tabs.find((t) => t.id === g.activeTab && t.kind === "browser");
      const existing = fresh ? undefined : (active ?? g.tabs.findLast((t) => t.kind === "browser"));
      if (existing) {
        // Showing it mounts its page, which then registers.
        if (!existing.url) get().setTabUrl(g.id, existing.id, url);
        get().selectTab(g.id, existing.id);
        return;
      }
      placeTab(g.id, { id: uid("tab"), kind: "browser", url });
    },

    restartTerminal: (groupId, tabId, admin) =>
      edit(groupId, (g) => ({
        ...g,
        tabs: g.tabs.map((t) => (t.id === tabId ? { ...t, admin, restarts: (t.restarts ?? 0) + 1 } : t)),
      })),

    openFile: (groupId, path, line) =>
      placeTab(
        groupId,
        { id: uid("tab"), kind: "file", path, line },
        (t) => t.kind === "file" && t.path === path,
        (t) => ({ ...t, line, reveals: (t.reveals ?? 0) + 1 }),
      ),

    openAgent: (groupId, sessionId, agentId, title) =>
      placeTab(
        groupId,
        { id: uid("tab"), kind: "agent", sessionId, agentId, title },
        (t) => t.kind === "agent" && t.sessionId === sessionId && t.agentId === agentId,
      ),

    openItem: (groupId, ref, title) => {
      const r: ForgeRef = { accountId: ref.accountId, repo: ref.repo, number: ref.number, type: ref.type };
      placeTab(
        groupId,
        { id: uid("tab"), kind: "item", ref: r, title },
        (t) => t.kind === "item" && !!t.ref && t.ref.accountId === r.accountId && t.ref.repo === r.repo && t.ref.number === r.number && t.ref.type === r.type,
      );
    },
  };
});

// Save (debounced) once reconciled with the backend.
const persist = () => {
  const { groups, activeId, synced } = useGroups.getState();
  if (synced) storage.set(KEY, JSON.stringify({ groups, activeId } satisfies Saved));
};
let saveTimer: ReturnType<typeof setTimeout> | undefined;
useGroups.subscribe((s, prev) => {
  if (!s.synced || (s.groups === prev.groups && s.activeId === prev.activeId)) return;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(persist, SAVE_DELAY_MS);
});
window.addEventListener("beforeunload", persist);

export function useActiveGroup(): Group | undefined {
  return useGroups((s) => s.groups.find((g) => g.id === s.activeId));
}

export function useActiveProject() {
  const projectId = useActiveGroup()?.projectId;
  return useApp((s) => s.tree.find((n) => n.project.id === projectId)?.project);
}
