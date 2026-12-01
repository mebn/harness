import { useEffect, useMemo, useRef, useState } from "react";
import { FolderPlus, PanelLeft, PanelRight, Plus } from "lucide-react";
import { IconButton } from "@/components/common/icon-button";
import { ProjectSidebar } from "@/components/sidebar/project-sidebar";
import { Button } from "@/components/ui/button";
import { GroupView } from "@/components/workspace/group-view";
import { ForgeView } from "@/components/forge/forge-view";
import { Breadcrumb } from "./breadcrumb";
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

type Peek = { shown: boolean; show: () => void; hide: () => void };

/** Whether the closed sidebar is peeking out, floating, after the pointer reached the window's left edge. */
function usePeek(open: boolean): Peek {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (open) setShown(false);
  }, [open]);
  return useMemo(() => ({ shown, show: () => setShown(true), hide: () => setShown(false) }), [shown]);
}

/**
 * The sidebar over the content while it's closed: it slides in when the pointer reaches the
 * window's left edge and out once the pointer moves away (not while one of its menus is open).
 */
function FloatingSidebar({ width, peek }: { width: number; peek: Peek }) {
  const ref = useRef<HTMLDivElement>(null);
  const isMac = useMacTitleBar();

  useEffect(() => {
    if (!peek.shown) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const move = (e: PointerEvent) => {
      const rect = ref.current?.getBoundingClientRect();
      const inside = rect && e.clientX <= rect.right + 16;
      const menuOpen = !!document.querySelector("[role=menu], [role=dialog]");
      if (inside || menuOpen) {
        clearTimeout(timer);
        timer = undefined;
      } else if (!timer) {
        timer = setTimeout(peek.hide, 250);
      }
    };
    document.addEventListener("pointermove", move);
    return () => {
      document.removeEventListener("pointermove", move);
      clearTimeout(timer);
    };
  }, [peek.shown, peek.hide]);

  return (
    <div
      ref={ref}
      inert={!peek.shown}
      className={cn(
        "app-backdrop fixed bottom-2 left-2 z-40 overflow-hidden rounded-xl border shadow-xl transition-[translate,opacity] duration-200 ease-[cubic-bezier(0.2,0,0,1)]",
        !peek.shown && "pointer-events-none -translate-x-[calc(100%+1rem)] opacity-0",
      )}
      style={{ width, top: isMac ? MAC_TITLE_BAR_HEIGHT : 44 }}
    >
      <ProjectSidebar floating />
    </div>
  );
}

/** Workspaces and groups on the left; the active group's chat in the middle and its panel on the right. */
export function AppShell() {
  const sidebar = useSidebar();
  const peek = usePeek(sidebar.open);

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
        onPointerEnter={() => !sidebar.open && peek.show()}
        className="relative z-10 -mx-1 h-full w-2 shrink-0 cursor-col-resize"
        style={noDragStyle}
      />
      {!sidebar.open && <FloatingSidebar width={sidebar.width} peek={peek} />}
      <div className="flex h-full min-w-[320px] flex-1 flex-col border-l border-(--pane-border)">
        <TopBar />
        {/* 1px taller than the window, so the cards' bottom border falls off its edge. */}
        <div className="relative -mb-px min-h-0 flex-1 overflow-hidden">
          <GroupStack />
          <ForgeWindow />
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

function TopBar() {
  const toggleSidebar = useLayout((s) => s.toggleSidebar);
  const sidebarOpen = useLayout((s) => s.sidebarOpen);
  const togglePanel = useLayout((s) => s.togglePanel);
  const panelOpen = useLayout((s) => s.panelOpen);
  const isMac = useMacTitleBar();
  const customControls = useCustomTitleBar();
  return (
    // Part of the window's title bar, with a line under it across the chat and the panel:
    // draggable, and padded around OS/window controls.
    <header
      onDoubleClick={onTitleBarDoubleClick}
      // The room left for the traffic lights eases in step with the sidebar's width, so the
      // header's buttons never pass under them while it opens or closes.
      className="sidebar-pad-anim flex h-11 shrink-0 items-center gap-1 border-b border-(--pane-border) bg-(--titlebar) px-1"
      style={{
        ...dragStyle,
        height: isMac ? MAC_TITLE_BAR_HEIGHT : undefined,
        paddingLeft: isMac && !sidebarOpen ? MAC_TRAFFIC_LIGHTS_WIDTH : undefined,
        paddingRight: customControls ? WINDOW_CONTROLS_WIDTH : undefined,
      }}
    >
      <IconButton label={`Toggle sidebar (${shortcutLabel("toggleSidebar")})`} onClick={toggleSidebar} style={noDragStyle}>
        <PanelLeft />
      </IconButton>
      <Breadcrumb />
      <IconButton
        label={`${panelOpen ? "Hide" : "Show"} panel (${shortcutLabel("togglePanel")})`}
        onClick={togglePanel}
        className="ml-auto"
        style={noDragStyle}
      >
        <PanelRight />
      </IconButton>
    </header>
  );
}
