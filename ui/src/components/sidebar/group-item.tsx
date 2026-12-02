import { useState } from "react";
import { GitBranch, MoreHorizontal } from "lucide-react";
import { InlineEdit } from "@/components/common/inline-edit";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useGroupTitle } from "@/components/workspace/tab-meta";
import { requestCloseGroup } from "@/lib/close-guard";
import { shortcutLabel } from "@/lib/shortcuts";
import { timeAgo, useNow } from "@/lib/time";
import { cn } from "@/lib/utils";
import { useApp } from "@/stores/app-store";
import { groupActivity, groupState, sidebarOrder, useGroups, type Group } from "@/stores/group-store";
import { useLayout } from "@/stores/layout-store";
import { ActivityIndicator, STATE_TEXT } from "./activity-indicator";
import { HoverSwap } from "./hover-swap";

/** A group in the sidebar, on one line: name (with its worktree's icon), activity and last use. */
type Props = {
  group: Group;
  /** Being dragged to a new position. */
  dragging?: boolean;
};

export function GroupItem({ group, dragging }: Props) {
  const [editingByMenu, setEditing] = useState(false);
  // The ⋯ menu; right-clicking the row opens it too.
  const [menuOpen, setMenuOpen] = useState(false);
  const renamingGroup = useLayout((s) => s.renamingGroup);
  const setRenamingGroup = useLayout((s) => s.setRenamingGroup);
  const editing = editingByMenu || renamingGroup === group.id;
  const stopEditing = () => {
    setEditing(false);
    if (renamingGroup === group.id) setRenamingGroup(null);
  };

  // A full-window view (issues, boards…) covers the session, so none shows as current.
  const covered = useLayout((s) => s.forgeView !== null);
  const active = useGroups((s) => s.activeId === group.id) && !covered;
  const reveal = useGroups((s) => s.reveal);
  const renameGroup = useGroups((s) => s.renameGroup);
  const renameSession = useApp((s) => s.renameSession);
  const title = useGroupTitle(group);
  const state = useApp((s) => groupState(group, s.tree, s.running, s.seen));
  const lastActive = useApp((s) => groupActivity(group, s.tree));
  const now = useNow();

  // ⌘/Ctrl held: show this group's number for ⌘/Ctrl+1–9.
  const modHeld = useLayout((s) => s.modHeld);
  const number = useGroups((s) => {
    if (!modHeld) return 0;
    const list = sidebarOrder(useApp.getState().tree, s.groups).flatMap((x) => x.groups);
    const i = list.findIndex((g) => g.id === group.id);
    return i >= 0 && i < 9 ? i + 1 : 0;
  });

  // A group named after its chat renames the chat, so search and history agree.
  const rename = (value: string) => {
    if (!group.title) void renameSession(group.sessionId, value);
    else renameGroup(group.id, value);
  };

  return (
    <div
      data-flip-key={group.id}
      data-group-row={group.id}
      data-project={group.projectId}
      className={cn("relative rounded-lg", dragging && "z-20 bg-(--pane-focused) shadow-lg ring-1 ring-sidebar-border")}
    >
      <div
        role="button"
        onClick={() => reveal(group.id)}
        onContextMenu={(e) => {
          e.preventDefault();
          setMenuOpen(true);
        }}
        onDoubleClick={() => setEditing(true)}
        className={cn(
          "group flex h-8 cursor-default items-center gap-1.5 rounded-lg px-2 text-[13px] text-sidebar-foreground/80 transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground",
          active && "bg-sidebar-accent text-sidebar-accent-foreground shadow-[0_1px_2px_rgb(0_0_0/0.05)]",
        )}
      >
        {group.worktree && (
          <span title={`Worktree: ${group.worktree}`} className="shrink-0 text-muted-foreground/70">
            <GitBranch className="size-3.5" />
          </span>
        )}
        {editing ? (
          <InlineEdit
            value={title}
            onSubmit={(v) => {
              stopEditing();
              rename(v);
            }}
            onCancel={stopEditing}
          />
        ) : (
          <span className={cn("min-w-0 flex-1 truncate", STATE_TEXT[state])}>{title}</span>
        )}
        {/* Activity sits on the right so titles stay flush with the workspace header. */}
        <ActivityIndicator state={state} />
        {number > 0 ? (
          <kbd className="rounded border bg-background/70 px-1 font-sans text-[10px] text-muted-foreground">{number}</kbd>
        ) : (
          <HoverSwap idle={timeAgo(lastActive, now)}>
            <DropdownMenu open={menuOpen} onOpenChange={setMenuOpen}>
              <DropdownMenuTrigger asChild onClick={(e) => e.stopPropagation()}>
                <button aria-label="Group options" className="rounded p-0.5 text-muted-foreground hover:text-foreground">
                  <MoreHorizontal className="size-3.5" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" className="w-52" onClick={(e) => e.stopPropagation()}>
                <DropdownMenuItem onSelect={() => setEditing(true)}>
                  Rename
                  <DropdownMenuShortcut>{shortcutLabel("renameGroup")}</DropdownMenuShortcut>
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={() => void requestCloseGroup(group.id)}>Close group</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </HoverSwap>
        )}
      </div>
    </div>
  );
}
