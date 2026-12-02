import { useState } from "react";
import { ArrowDownUp, Check, FolderPlus, Search, Settings, SquarePen, type LucideIcon } from "lucide-react";
import { KIND_META } from "@/components/workspace/tab-meta";
import { FORGE_KINDS } from "@/lib/tabs";
import { IconButton } from "@/components/common/icon-button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import {
  SIDEBAR_TOP,
  MAC_TITLE_BAR_HEIGHT,
  dragStyle,
  onTitleBarDoubleClick,
  useMacTitleBar,
} from "@/components/layout/window-controls";
import { useShortcutLabel } from "@/lib/shortcuts";
import { cn } from "@/lib/utils";
import { useApp } from "@/stores/app-store";
import { useLayout } from "@/stores/layout-store";
import { moveProjectTo, useGroups, useSidebarOrder } from "@/stores/group-store";
import { SORT_LABELS, useSort, type SortMode } from "@/stores/sort-store";
import { ProjectItem } from "./project-item";
import { useLiveReorder } from "@/hooks/use-live-reorder";

const RECENT_LIMIT = 5;

/** Adds a workspace from the folder picker and opens a group in it. */
export function useAddWorkspace() {
  const addProject = useApp((s) => s.addProject);
  const newGroup = useGroups((s) => s.newGroup);
  return async () => {
    const id = await addProject();
    if (id) await newGroup(id);
  };
}

export function ProjectSidebar() {
  const addWorkspace = useAddWorkspace();
  const isMac = useMacTitleBar();
  const setSearchOpen = useLayout((s) => s.setSearchOpen);
  const setSettingsOpen = useLayout((s) => s.setSettingsOpen);
  const forgeView = useLayout((s) => s.forgeView);
  const setForgeView = useLayout((s) => s.setForgeView);
  const [showAll, setShowAll] = useState(false);
  const order = useSidebarOrder();
  // A workspace with no open sessions isn't listed (the workspace picker still has it).
  const sorted = order.filter((x) => x.groups.length > 0);
  const visible = showAll ? sorted : sorted.slice(0, RECENT_LIMIT);
  const byId = new Map(visible.map((x) => [x.node.project.id, x]));

  // Drag a workspace by its header row; the list reorders live.
  const reorder = useLiveReorder({
    ids: visible.map((x) => x.node.project.id),
    pick: (target) => {
      // Only the header row; group rows inside reorder their own list.
      if (target.closest("button, input, [role=menu]") || !target.closest("[data-project-header]")) return null;
      return target.closest<HTMLElement>("[data-flip-key]")?.dataset.flipKey ?? null;
    },
    onDrop: moveProjectTo,
  });

  const newGroupHere = () => {
    const { groups, activeId, newGroup } = useGroups.getState();
    const projectId = groups.find((g) => g.id === activeId)?.projectId ?? order[0]?.node.project.id;
    if (projectId) void newGroup(projectId);
    else void addWorkspace();
  };

  return (
    <aside className="group/sidebar flex h-full flex-col text-sidebar-foreground">
      {/* On macOS the traffic lights sit in a strip at the top, which drags the window like the
          card's header beside it. */}
      {isMac && <div className="shrink-0" style={{ ...dragStyle, height: MAC_TITLE_BAR_HEIGHT }} onDoubleClick={onTitleBarDoubleClick} />}

      {/* New chat and Search. */}
      <div className="flex shrink-0 items-center gap-1.5 px-2" style={{ marginTop: isMac ? 0 : SIDEBAR_TOP }}>
        <TopButton label="New chat" shortcut="newGroup" onClick={newGroupHere} className="@container min-w-0 flex-1 px-2.5">
          {/* Too narrow for its label (a slim sidebar), the button is just the icon. */}
          <span className="flex items-center gap-2">
            <SquarePen />
            <span className="hidden whitespace-nowrap @[6rem]:inline">New chat</span>
          </span>
        </TopButton>
        <TopButton label="Search" shortcut="search" onClick={() => setSearchOpen(true)} className="w-8">
          <Search />
        </TopButton>
      </div>

      <nav className="flex shrink-0 flex-col gap-px px-2 pt-3">
        {/* GitHub/GitLab, full window. */}
        {FORGE_KINDS.map((kind) => (
          <NavRow
            key={kind}
            icon={KIND_META[kind].icon}
            label={KIND_META[kind].label}
            active={forgeView === kind}
            onClick={() => setForgeView(forgeView === kind ? null : kind)}
          />
        ))}
      </nav>

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div ref={reorder.listRef} onPointerDown={reorder.onPointerDown} className="relative flex flex-col gap-3 px-2 pt-3 pb-3">
          {reorder.order.map((id) => {
            const item = byId.get(id);
            if (!item) return null;
            return <ProjectItem key={id} node={item.node} groups={item.groups} dragging={reorder.dragId === id} />;
          })}
          {sorted.length > RECENT_LIMIT && (
            <button
              onClick={() => setShowAll((v) => !v)}
              className="flex h-7 items-center rounded-md pl-2 text-xs text-muted-foreground hover:text-sidebar-foreground"
            >
              {showAll ? "Show fewer" : `Show all ${sorted.length}`}
            </button>
          )}
          {order.length === 0 && (
            <button
              onClick={() => void addWorkspace()}
              className="flex h-16 flex-col items-center justify-center gap-1 rounded-lg border border-dashed border-sidebar-border text-xs text-muted-foreground hover:bg-sidebar-accent hover:text-sidebar-accent-foreground"
            >
              <FolderPlus className="size-4" />
              Add a workspace
            </button>
          )}
        </div>
      </div>

      <footer className="flex h-10 shrink-0 items-center gap-1 px-2">
        <SortMenu />
        <IconButton label="Add workspace" onClick={() => void addWorkspace()}>
          <FolderPlus />
        </IconButton>
        <div className="flex-1" />
        <IconButton label={`Settings (${useShortcutLabel("settings")})`} onClick={() => setSettingsOpen(true)}>
          <Settings />
        </IconButton>
      </footer>
    </aside>
  );
}

/** A raised button in the sidebar's top row, with its name and shortcut in a tooltip. */
function TopButton({
  label,
  shortcut,
  onClick,
  className,
  children,
}: {
  label: string;
  shortcut: Parameters<typeof useShortcutLabel>[0];
  onClick: () => void;
  className?: string;
  children: React.ReactNode;
}) {
  const keys = useShortcutLabel(shortcut);
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          onClick={onClick}
          aria-label={label}
          className={cn(
            "sidebar-raised flex h-8 shrink-0 items-center justify-center rounded-[10px] text-[13px] font-medium text-sidebar-foreground transition-[background-color,scale] duration-150 active:scale-[0.97] [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-muted-foreground",
            className,
          )}
        >
          {children}
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom">{keys ? `${label} (${keys})` : label}</TooltipContent>
    </Tooltip>
  );
}

/** An app-wide view at the top of the sidebar, with its shortcut on hover. */
function NavRow({
  icon: Icon,
  label,
  shortcut,
  active,
  onClick,
}: {
  icon: LucideIcon;
  label: string;
  shortcut?: Parameters<typeof useShortcutLabel>[0];
  active?: boolean;
  onClick: () => void;
}) {
  const keys = useShortcutLabel(shortcut);
  return (
    <button
      onClick={onClick}
      className={cn(
        "group/nav flex h-8 items-center gap-2 rounded-lg px-2 text-[13px] text-sidebar-foreground/85 transition-colors hover:bg-sidebar-accent hover:text-sidebar-accent-foreground",
        active && "bg-sidebar-accent text-sidebar-accent-foreground shadow-[0_1px_2px_rgb(0_0_0/0.05)]",
      )}
    >
      <Icon className={cn("size-4 text-muted-foreground group-hover/nav:text-sidebar-accent-foreground", active && "text-sidebar-accent-foreground")} />
      <span className="flex-1 text-left">{label}</span>
      {keys && <span className="text-[11px] text-muted-foreground/70 opacity-0 transition-opacity group-hover/nav:opacity-100">{keys}</span>}
    </button>
  );
}

const SORT_HINTS: Record<SortMode, string> = {
  recent: "Latest activity first",
  status: "Finished first, then waiting, failed, working",
  name: "Alphabetical",
  manual: "The order you drag them into",
};

/** Picks how workspaces and groups are ordered; dragging one switches to manual. */
function SortMenu() {
  const mode = useSort((s) => s.mode);
  const setMode = useSort((s) => s.setMode);
  return (
    <DropdownMenu>
      <Tooltip>
        <TooltipTrigger asChild>
          <DropdownMenuTrigger
            aria-label="Sort"
            className="flex size-7 items-center justify-center rounded-md text-muted-foreground outline-none hover:bg-sidebar-accent hover:text-foreground data-[state=open]:bg-sidebar-accent"
          >
            <ArrowDownUp className="size-4" />
          </DropdownMenuTrigger>
        </TooltipTrigger>
        <TooltipContent side="bottom">Sort: {SORT_LABELS[mode]}</TooltipContent>
      </Tooltip>
      <DropdownMenuContent align="end" className="w-60">
        <DropdownMenuLabel className="text-xs font-normal text-muted-foreground">Sort by</DropdownMenuLabel>
        {(Object.keys(SORT_LABELS) as SortMode[]).map((m) => (
          <DropdownMenuItem key={m} onSelect={() => setMode(m)} className="items-start">
            <Check className={cn("mt-0.5", m !== mode && "invisible")} />
            <span className="flex flex-col">
              <span>{SORT_LABELS[m]}</span>
              <span className="text-[11px] text-muted-foreground">{SORT_HINTS[m]}</span>
            </span>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
