import { TerminalService } from "@/lib/backend";
import type { Tab } from "@/lib/tabs";
import { findSession, useApp } from "@/stores/app-store";
import { useGroups } from "@/stores/group-store";
import { useLayout } from "@/stores/layout-store";

/** Each terminal tab's shell, so closing can check for a running command. */
const terminals = new Map<string, string>();

/** Records a terminal tab's shell id; returns the cleanup. */
export function trackTerminal(tabId: string, terminalId: string): () => void {
  terminals.set(tabId, terminalId);
  return () => {
    if (terminals.get(tabId) === terminalId) terminals.delete(tabId);
  };
}

/** What closing would cut off: a chat still working and terminal commands. */
async function busyWith(tabs: Tab[], sessionId?: string): Promise<string[]> {
  const { running, tree } = useApp.getState();
  const lines: string[] = [];
  if (sessionId && running[sessionId]) {
    lines.push(`The agent is still working in “${findSession(tree, sessionId)?.title || "Chat"}”.`);
  }
  const shells = tabs.flatMap((t) => (t.kind === "terminal" && terminals.has(t.id) ? [terminals.get(t.id)!] : []));
  if (shells.length > 0) {
    const busy = (await TerminalService.Busy(shells).catch(() => null)) ?? [];
    if (busy.length === 1) lines.push("A command is still running in a terminal.");
    else if (busy.length > 1) lines.push(`Commands are still running in ${busy.length} terminals.`);
  }
  return lines;
}

/** Closes, asking first if anything is still running. */
async function guard(lines: Promise<string[]>, what: "tab" | "group", close: () => void) {
  const busy = await lines;
  if (busy.length > 0) {
    const yes = await useLayout.getState().ask({ title: `Close ${what}?`, message: busy, action: `Close ${what}` });
    if (!yes) return;
  }
  close();
}

export function requestCloseTab(groupId: string, tabId: string) {
  const g = useGroups.getState().groups.find((x) => x.id === groupId);
  const tab = g?.tabs.find((t) => t.id === tabId);
  if (tab) return guard(busyWith([tab]), "tab", () => useGroups.getState().closeTab(groupId, tabId));
}

export function requestCloseGroup(groupId: string) {
  const g = useGroups.getState().groups.find((x) => x.id === groupId);
  if (g) return guard(busyWith(g.tabs, g.sessionId), "group", () => useGroups.getState().closeGroup(groupId));
}
