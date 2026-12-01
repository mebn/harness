import {
  Bot,
  CircleDot,
  File,
  FolderTree,
  GitCompare,
  GitPullRequest,
  Globe,
  ListTodo,
  MessageSquare,
  SquareKanban,
  SquareTerminal,
  Ticket,
  type LucideIcon,
} from "lucide-react";
import { hostLabel } from "@/components/panel/browser-view";
import type { ContentKind, Tab, TabKind } from "@/lib/tabs";
import { findSession, useApp } from "@/stores/app-store";
import type { Group } from "@/stores/group-store";

export const KIND_META: Record<TabKind | ContentKind, { label: string; icon: LucideIcon }> = {
  chat: { label: "Chat", icon: MessageSquare },
  terminal: { label: "Terminal", icon: SquareTerminal },
  browser: { label: "Browser", icon: Globe },
  changes: { label: "Changes", icon: GitCompare },
  files: { label: "Files", icon: FolderTree },
  file: { label: "File", icon: File },
  agent: { label: "Subagent", icon: Bot },
  issues: { label: "Issues", icon: CircleDot },
  boards: { label: "Boards", icon: SquareKanban },
  mrs: { label: "Merge requests", icon: GitPullRequest },
  todo: { label: "Todo", icon: ListTodo },
  item: { label: "Issue", icon: Ticket },
};

export function TabIcon({ kind, className }: { kind: TabKind | ContentKind; className?: string }) {
  const Icon = KIND_META[kind].icon;
  return <Icon className={className} />;
}

/** What a panel tab is called in the tab strip. */
export function useTabLabel(tab: Tab): string {
  if (tab.kind === "browser" && tab.url) return hostLabel(tab.url);
  if (tab.kind === "terminal" && tab.admin) return "Terminal (Admin)";
  if (tab.kind === "file" && tab.path) return tab.path.split("/").pop()!;
  if (tab.kind === "agent" && tab.title) return tab.title;
  if (tab.kind === "item" && tab.ref) return `${tab.ref.type === "mr" ? "!" : "#"}${tab.ref.number} ${tab.title ?? ""}`.trim();
  return KIND_META[tab.kind].label;
}

/** A group's name: its own title if renamed, else its chat's. */
export function useGroupTitle(g: Group | undefined): string {
  const chatTitle = useApp((s) => (g ? findSession(s.tree, g.sessionId)?.title : undefined));
  if (!g) return "";
  return g.title || chatTitle || "New chat";
}
