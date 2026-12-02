import { useEffect, useState } from "react";
import { FolderPlus, PanelLeft, PanelRight, Plus } from "lucide-react";
import { IconButton } from "@/components/common/icon-button";
import { ProjectSidebar } from "@/components/sidebar/project-sidebar";
import { Button } from "@/components/ui/button";
import { GroupView } from "@/components/workspace/group-view";
import { ForgeView } from "@/components/forge/forge-view";
import { useAddWorkspace } from "@/components/sidebar/project-sidebar";
import { storage } from "@/lib/storage";
import { cn } from "@/lib/utils";
import { useApp } from "@/stores/app-store";
import { useLayout } from "@/stores/layout-store";
import { shortcutLabel } from "@/lib/shortcuts";
import { useActiveGroup, useGroups } from "@/stores/group-store";
import type { ForgeKind } from "@/lib/tabs";
import { useQuickLink } from "@/hooks/use-quick-link";
import {
  WINDOW_CONTROLS_WIDTH,
  dragStyle,
  noDragStyle,
  onTitleBarDoubleClick,
  useCustomTitleBar,
  useMacTitleBar,
  MAC_TITLE_BAR_HEIGHT,
  MAC_TRAFFIC_LIGHTS_WIDTH,
} from "./window-controls";

const WIDTH_KEY = "harness.sidebarWidth";
const MIN_WIDTH = 200;
const MAX_WIDTH = 480;
/** Dragging the sidebar narrower than this closes it. */
const CLOSE_WIDTH = 120;

const clampWidth = (w: number) => Math.min(MAX_WIDTH, Math.max(MIN_WIDTH, w));

/** The sidebar's width: saved after a drag, and animated when it opens or closes. */
function useSidebar() {
  const open = useLayout((s) => s.sidebarOpen);
  const setOpen = useLayout((s) => s.setSidebarOpen);
  const [width, setWidth] = useState(() => clampWidth(Number(storage.get(WIDTH_KEY)) || 260));
  const [dragging, setDragging] = useState(false);

  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const target = e.currentTarget;
    target.setPointerCapture(e.pointerId);
    const startX = e.clientX;
    const startWidth = open ? width : 0;
    let latest = width;
    setDragging(true);
    const move = (ev: PointerEvent) => {
      const w = startWidth + ev.clientX - startX;
      if (w < CLOSE_WIDTH) {
        if (useLayout.getState().sidebarOpen) setOpen(false);
        return;
      }
      if (!useLayout.getState().sidebarOpen) setOpen(true);
      latest = clampWidth(w);
      setWidth(latest);
    };
    const up = () => {
      target.removeEventListener("pointermove", move);
      target.removeEventListener("pointerup", up);
      target.removeEventListener("pointercancel", up);
      setDragging(false);
      storage.set(WIDTH_KEY, String(latest));
    };
    target.addEventListener("pointermove", move);
    target.addEventListener("pointerup", up);
    target.addEventListener("pointercancel", up);
  };

  return { open, width, dragging, onPointerDown };
}

/** Workspaces and groups on the left; the active group's chat in the middle and its panel on the right. */
export function AppShell() {
  const sidebar = useSidebar();

  // Keep group layouts in step with the backend's projects and sessions.
  const tree = useApp((s) => s.tree);
  useEffect(() => useGroups.getState().sync(tree), [tree]);
  useQuickLink();

  return (
    <div className="app-backdrop flex h-full">
      {/* The sidebar keeps its width while it slides shut, so its contents don't reflow. */}
      <div
        className={cn("relative h-full shrink-0 overflow-hidden", !sidebar.dragging && "sidebar-anim")}
        style={{ width: sidebar.open ? sidebar.width : 0 }}
        inert={!sidebar.open}
      >
        <div className="h-full" style={{ width: sidebar.width }}>
          <ProjectSidebar />
        </div>
      </div>
      <div
        onPointerDown={sidebar.onPointerDown}
        className="relative z-10 -mx-1 h-full w-2 shrink-0 cursor-col-resize"
        style={noDragStyle}
      />
      {/* The main card fills the window beside the sidebar, under its own header. */}
      <div className="relative flex h-full min-w-[320px] flex-1 flex-col">
        <div className="main-card flex min-h-0 flex-1 flex-col">
          <TopBar />
          {/* 1px taller and wider than the card, so the panes' bottom and right borders fall off its edges. */}
          <div className="relative -mr-px -mb-px min-h-0 flex-1 overflow-hidden">
            <GroupStack />
            <ForgeWindow />
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * Every group opened this run stays mounted (hidden when inactive) so its terminals and
 * pages keep running; groups are first mounted when shown.
 */
function GroupStack() {
  const groups = useGroups((s) => s.groups);
  const activeId = useGroups((s) => s.activeId);
  const covered = useLayout((s) => !!s.forgeView);
  const [visited, setVisited] = useState<string[]>([]);

  useEffect(() => {
    setVisited((v) => {
      const alive = v.filter((id) => groups.some((g) => g.id === id));
      const next = activeId && !alive.includes(activeId) ? [...alive, activeId] : alive;
      return next.length === v.length && next.every((id, i) => id === v[i]) ? v : next;
    });
  }, [groups, activeId]);

  const active = groups.find((g) => g.id === activeId);
  // The active group counts as mounted right away.
  const mounted = activeId && !visited.includes(activeId) ? [...visited, activeId] : visited;

  return (
    <div className={cn("relative h-full overflow-hidden", covered && "layer-hidden")}>
      {mounted.map((id) => {
        const group = groups.find((g) => g.id === id);
        if (!group) return null;
        return (
          <div key={id} className={cn("absolute inset-0", id !== activeId && "layer-hidden")}>
            <GroupView group={group} active={id === activeId} />
          </div>
        );
      })}
      {!active && <EmptyState />}
    </div>
  );
}

/**
 * Issues, boards, merge requests or todos opened from the sidebar, over the groups (which stay
 * mounted underneath). Each view stays mounted once opened, keeping its filters.
 */
function ForgeWindow() {
  const view = useLayout((s) => s.forgeView);
  const projectId = useActiveGroup()?.projectId;
  const [opened, setOpened] = useState<ForgeKind[]>([]);
  useEffect(() => {
    if (view && !opened.includes(view)) setOpened((o) => [...o, view]);
  }, [view, opened]);
  const shown = view && !opened.includes(view) ? [...opened, view] : opened;
  return (
    <>
      {shown.map((kind) => (
        <div key={kind} className={cn("pane-card pane-card-focused absolute inset-0 overflow-hidden", kind !== view && "layer-hidden")}>
          <ForgeView kind={kind} projectId={projectId} active={kind === view} />
        </div>
      ))}
    </>
  );
}

function EmptyState() {
  const tree = useApp((s) => s.tree);
  const addWorkspace = useAddWorkspace();
  const newGroup = useGroups((s) => s.newGroup);
  const latest = tree[tree.length - 1]?.project;

  return (
    <div className="pane-card pane-card-focused flex h-full items-center justify-center gap-2">
      <Button variant="outline" onClick={() => void addWorkspace()}>
        <FolderPlus /> Add workspace
      </Button>
      {latest && (
        <Button variant="ghost" onClick={() => void newGroup(latest.id)}>
          <Plus /> New group in {latest.name}
        </Button>
      )}
    </div>
  );
}

/**
 * The main card's header, which is also the window's title bar there: draggable, with the
 * sidebar and panel toggles on the right. With the sidebar shut on macOS, the traffic lights
 * sit at its left.
 */
function TopBar() {
  const toggleSidebar = useLayout((s) => s.toggleSidebar);
  const sidebarOpen = useLayout((s) => s.sidebarOpen);
  const togglePanel = useLayout((s) => s.togglePanel);
  const panelOpen = useLayout((s) => s.panelOpen);
  const isMac = useMacTitleBar();
  const customControls = useCustomTitleBar();
  return (
    <header
      onDoubleClick={onTitleBarDoubleClick}
      // The room for the traffic lights eases in step with the sidebar's width.
      className="sidebar-pad-anim flex h-10 shrink-0 items-center justify-end gap-0.5 bg-(--pane-focused) px-1.5"
      style={{
        ...dragStyle,
        height: isMac ? MAC_TITLE_BAR_HEIGHT : undefined,
        paddingLeft: isMac && !sidebarOpen ? MAC_TRAFFIC_LIGHTS_WIDTH : undefined,
        paddingRight: customControls ? WINDOW_CONTROLS_WIDTH : undefined,
      }}
    >
      <IconButton label={`${sidebarOpen ? "Hide" : "Show"} sidebar (${shortcutLabel("toggleSidebar")})`} onClick={toggleSidebar} style={noDragStyle}>
        <PanelLeft />
      </IconButton>
      <IconButton label={`${panelOpen ? "Hide" : "Show"} panel (${shortcutLabel("togglePanel")})`} onClick={togglePanel} style={noDragStyle}>
        <PanelRight />
      </IconButton>
    </header>
  );
}
