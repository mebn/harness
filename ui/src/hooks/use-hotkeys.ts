import { useEffect } from "react";
import { PANEL_KINDS, sizeKind, type ContentKind } from "@/lib/tabs";
import { requestCloseTab } from "@/lib/close-guard";
import { findShortcut, isMac, useShortcuts, type ShortcutId } from "@/lib/shortcuts";
import { closeInTab } from "@/lib/tab-close";
import { useGroups } from "@/stores/group-store";
import { useLayout } from "@/stores/layout-store";
import { useSettings } from "@/stores/settings-store";

/** How long ⌘/Ctrl must be held alone before the sidebar shows group numbers. */
const MOD_HINT_DELAY_MS = 350;

/** What has the keyboard: a panel tab (by its content) or else the chat. */
function focusedKind(): ContentKind {
  const groups = useGroups.getState();
  const group = groups.groups.find((g) => g.id === groups.activeId);
  const tabId = document.activeElement?.closest<HTMLElement>("[data-tab-content]")?.dataset.tabContent;
  const tab = tabId ? group?.tabs.find((t) => t.id === tabId) : undefined;
  return tab ? sizeKind(tab.kind) : "chat";
}

function run(id: ShortcutId, index: number) {
  const layout = useLayout.getState();
  const groups = useGroups.getState();
  const group = groups.groups.find((g) => g.id === groups.activeId);
  // Tab shortcuts act on the panel's shown tab, and only while the panel is open.
  const tabId = layout.panelOpen ? group?.activeTab : null;

  switch (id) {
    case "zoomIn":
      return useSettings.getState().zoom(focusedKind(), 1);
    case "zoomOut":
      return useSettings.getState().zoom(focusedKind(), -1);
    case "zoomReset":
      return useSettings.getState().resetFontSize(focusedKind());
    case "togglePanel":
      return layout.togglePanel();
    // A new tab (opening the panel) shows 1–8 to choose what goes in it. Focus leaves any text field (the chat's
    // input), or the number keys would type there instead of picking.
    case "newTab":
      if (!group) return;
      (document.activeElement as HTMLElement | null)?.blur();
      return groups.showNewTab(group.id);
    case "newGroup":
      if (group) return void groups.newGroup(group.projectId, group.worktree);
      return layout.setPickWorkspace(true);
    case "newGroupIn":
      return layout.setPickWorkspace(true);
    case "closeTab":
      // The tab may close something of its own first (a file open in the explorer).
      if (!group || !tabId || closeInTab(tabId)) return;
      return void requestCloseTab(group.id, tabId);
    case "nextTab":
      return groups.cycleTab(1);
    case "prevTab":
      return groups.cycleTab(-1);
    case "goToGroup":
      return groups.goToGroup(index);
    case "nextGroup":
      return groups.cycleGroup(1);
    case "prevGroup":
      return groups.cycleGroup(-1);
    case "renameGroup":
      return group && layout.setRenamingGroup(group.id);
    case "search":
      return layout.setSearchOpen(!layout.searchOpen);
    case "findFile":
      return layout.setFileSearch(layout.fileSearch === "files" ? null : "files");
    case "findInFiles":
      return layout.setFileSearch(layout.fileSearch === "text" ? null : "text");
    case "toggleSidebar":
      return layout.toggleSidebar();
    case "settings":
      return layout.setSettingsOpen(true);
    case "shortcuts":
      return layout.setSettingsOpen(true, "shortcuts");
  }
}

function isTextEntry(el: Element | null): boolean {
  if (!el) return false;
  if (el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) return true;
  if (el instanceof HTMLInputElement) return !["button", "checkbox", "radio", "submit", "reset", "file"].includes(el.type);
  return (el as HTMLElement).isContentEditable || !!el.closest(".xterm");
}

/** 1–8 typed while the panel shows the new-tab choices picks one. */
function pickNewTab(e: KeyboardEvent): boolean {
  if (e.metaKey || e.ctrlKey || e.altKey || e.shiftKey) return false;
  const digit = /^(?:Digit|Numpad)([1-9])$/.exec(e.code);
  const kind = digit && PANEL_KINDS[Number(digit[1]) - 1];
  if (!kind || document.querySelector("[role=dialog]") || !useLayout.getState().panelOpen) return false;
  // Typing anywhere (the chat's input, a rename) keeps its keys.
  if (isTextEntry(document.activeElement)) return false;
  const groups = useGroups.getState();
  const group = groups.groups.find((g) => g.id === groups.activeId);
  if (!group || group.activeTab !== null) return false;
  groups.addTab(group.id, kind);
  return true;
}

/** Plain Ctrl+letter shortcuts that win over a focused terminal. */
const EVERYWHERE: ShortcutId[] = ["newGroup", "newTab", "closeTab"];

/** Global shortcuts. Capture phase so they work even when a terminal has focus. */
export function useHotkeys() {
  useEffect(() => {
    let hintTimer: ReturnType<typeof setTimeout> | undefined;
    const clearHint = () => {
      clearTimeout(hintTimer);
      useLayout.getState().setModHeld(false);
    };

    const onKeyDown = (e: KeyboardEvent) => {
      // A modifier held on its own shows the group numbers after a moment.
      const modKey = isMac ? e.key === "Meta" : e.key === "Control";
      if (modKey && !e.shiftKey && !e.altKey) {
        clearTimeout(hintTimer);
        hintTimer = setTimeout(() => useLayout.getState().setModHeld(true), MOD_HINT_DELAY_MS);
        return;
      }
      clearHint();

      if (useShortcuts.getState().recording) return;
      if (pickNewTab(e)) {
        e.preventDefault();
        e.stopPropagation();
        return;
      }
      const hit = findShortcut(e);
      if (!hit) return;
      // Plain Ctrl+letter belongs to a focused terminal (Ctrl+D ends input, Ctrl+C interrupts),
      // except the browser-like ones (new group, new tab, close tab), which work everywhere.
      const plainCtrlLetter = !isMac && e.ctrlKey && !e.shiftKey && !e.altKey && !e.metaKey && /^Key[A-Z]$/.test(e.code);
      if (plainCtrlLetter && !EVERYWHERE.includes(hit.id) && document.activeElement?.closest(".xterm")) return;
      // Leave dialogs (search, settings) their own keys, except the ones that toggle them.
      if (document.querySelector("[role=dialog]") && !["search", "settings", "shortcuts"].includes(hit.id)) return;
      e.preventDefault();
      e.stopPropagation();
      run(hit.id, hit.index);
    };

    window.addEventListener("keydown", onKeyDown, { capture: true });
    window.addEventListener("keyup", clearHint, { capture: true });
    window.addEventListener("blur", clearHint);
    return () => {
      window.removeEventListener("keydown", onKeyDown, { capture: true });
      window.removeEventListener("keyup", clearHint, { capture: true });
      window.removeEventListener("blur", clearHint);
    };
  }, []);
}
