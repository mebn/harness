import { memo, useEffect, useRef, useState } from "react";
import { Plus, RotateCw, ShieldCheck, ShieldOff, X } from "lucide-react";
import { AgentTab } from "@/components/chat/agent-view";
import { useLiveReorder } from "@/hooks/use-live-reorder";
import { ChatView } from "@/components/chat/chat-view";
import { ForgeView } from "@/components/forge/forge-view";
import { ItemView } from "@/components/forge/item-view";
import { BrowserView } from "@/components/panel/browser-view";
import { FileExplorer, FileTab } from "@/components/panel/file-explorer";
import { GitChanges } from "@/components/panel/git-changes";
import { TerminalView } from "@/components/panel/terminal-view";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuShortcut,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { requestCloseTab } from "@/lib/close-guard";
import { shortcutLabel } from "@/lib/shortcuts";
import { sizeKind, type ContentKind, type Tab } from "@/lib/tabs";
import { cn } from "@/lib/utils";
import { useApp } from "@/stores/app-store";
import { canElevate, useGroups, type Group } from "@/stores/group-store";
import { useLayout } from "@/stores/layout-store";
import { FONT_META, fontSize, uiScale, useSettings } from "@/stores/settings-store";
import { KindPicker } from "./kind-picker";
import { TabIcon, useTabLabel } from "./tab-meta";

/** Height of the panel's tab strip. */
const HEADER = 40;
/**
 * The panel can be dragged wide until the chat is this narrow: still usable, with its messages,
 * input and the model and branch row under it.
 */
const CHAT_MIN = 420;

/**
 * One group: its chat in the middle and, when open, the panel on the right with the group's
 * tabs. Every tab stays mounted while the group is (hidden when not shown, and while the panel
 * is shut), so terminals and pages keep running.
 */
export function GroupView({ group, active }: { group: Group; active: boolean }) {
  const panelOpen = useLayout((s) => s.panelOpen);

  // Opening the panel puts the keyboard in its terminal, when a terminal is the tab shown.
  const wasOpen = useRef(panelOpen);
  useEffect(() => {
    const opened = panelOpen && !wasOpen.current;
    wasOpen.current = panelOpen;
    if (!opened || !active || !group.activeTab) return;
    requestAnimationFrame(() => {
      document
        .querySelector<HTMLTextAreaElement>(`[data-tab-content="${CSS.escape(group.activeTab!)}"] .xterm-helper-textarea`)
        ?.focus();
    });
  }, [panelOpen, active, group.activeTab]);
  const fontSizes = useSettings((s) => s.fontSizes);
  const ui = useSettings((s) => uiScale(s.uiFontSize));

  return (
    <div className="flex h-full">
      <div className="pane-card pane-card-focused relative min-w-0 flex-1" data-chat-area>
        <Scaled kind="chat" size={fontSize("chat", fontSizes)} uiScale={ui}>
          <ChatView sessionId={group.sessionId} groupId={group.id} visible={active} />
        </Scaled>
      </div>
      <Panel group={group} active={active && panelOpen} hidden={!panelOpen} />
    </div>
  );
}

/** Content sized by its text-size setting. It is rem-sized too, so the UI's own scale is divided back out. */
function Scaled({ kind, size, uiScale, children }: { kind: ContentKind; size: number; uiScale: number; children: React.ReactNode }) {
  return (
    <div className="h-full w-full" style={{ zoom: size / FONT_META[kind].base / uiScale }}>
      {children}
    </div>
  );
}

function Panel({ group, active, hidden }: { group: Group; active: boolean; hidden: boolean }) {
  const width = useLayout((s) => s.panelWidth);
  const panel = useRef<HTMLDivElement>(null);
  const [resizing, setResizing] = useState(false);
  const fontSizes = useSettings((s) => s.fontSizes);
  const ui = useSettings((s) => uiScale(s.uiFontSize));
  // A tab starts once it has been shown, then stays mounted.
  const started = useRef(new Set<string>());
  const picking = group.activeTab === null || !group.tabs.some((t) => t.id === group.activeTab);

  // Dragging the panel's left edge resizes it, almost all the way left: the chat keeps CHAT_MIN.
  const onPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (e.button !== 0) return;
    e.preventDefault();
    const target = e.currentTarget;
    target.setPointerCapture(e.pointerId);
    const right = panel.current?.getBoundingClientRect().right ?? window.innerWidth;
    const row = panel.current?.parentElement?.getBoundingClientRect();
    const max = row ? row.width - CHAT_MIN : Infinity;
    let latest = width;
    setResizing(true);
    const move = (ev: PointerEvent) => {
      latest = Math.min(max, right - ev.clientX);
      useLayout.getState().setPanelWidth(latest);
    };
    const up = () => {
      target.removeEventListener("pointermove", move);
      target.removeEventListener("pointerup", up);
      target.removeEventListener("pointercancel", up);
      setResizing(false);
      useLayout.getState().setPanelWidth(latest, true);
    };
    target.addEventListener("pointermove", move);
    target.addEventListener("pointerup", up);
    target.addEventListener("pointercancel", up);
  };

  return (
    <div
      ref={panel}
      className={cn("pane-card pane-card-focused relative flex shrink-0 flex-col", hidden && "hidden")}
      style={{ width, maxWidth: `calc(100% - ${CHAT_MIN}px)` }}
    >
      <div
        onPointerDown={onPointerDown}
        className={cn("absolute inset-y-0 -left-1 z-10 w-2 cursor-col-resize", resizing && "bg-ring/20")}
      />
      <PanelHeader group={group} />
      <div className={cn("relative min-h-0 flex-1 overflow-hidden", resizing && "pointer-events-none")}>
        {group.tabs.map((tab) => {
          const shown = !picking && tab.id === group.activeTab;
          // Tabs start only once seen, so a shut panel doesn't start a shell.
          if (shown && !hidden) started.current.add(tab.id);
          return (
            <div key={tab.id} data-tab-content={tab.id} className={cn("absolute inset-0 overflow-hidden", !shown && "layer-hidden")}>
              {started.current.has(tab.id) && (
                <TabContent
                  tab={tab}
                  group={group}
                  visible={active && shown}
                  size={fontSize(sizeKind(tab.kind), fontSizes)}
                  uiScale={ui}
                />
              )}
            </div>
          );
        })}
        {picking && <KindPicker focused={active} onPick={(kind) => useGroups.getState().addTab(group.id, kind)} />}
      </div>
    </div>
  );
}

function PanelHeader({ group }: { group: Group }) {
  const picking = group.activeTab === null;
  // Tabs are reordered by dragging them sideways; their close buttons aren't handles.
  const reorder = useLiveReorder({
    ids: group.tabs.map((t) => t.id),
    pick: (target) => (target.closest("button") ? null : (target.closest<HTMLElement>("[data-flip-key]")?.dataset.flipKey ?? null)),
    onDrop: (id, index) => useGroups.getState().moveTab(group.id, id, index),
    axis: "x",
  });
  const byId = new Map(group.tabs.map((t) => [t.id, t]));
  return (
    <div className="flex shrink-0 items-center gap-1 pr-1.5 pl-2" style={{ height: HEADER }}>
      <div
        ref={reorder.listRef}
        role="tablist"
        onPointerDown={reorder.onPointerDown}
        className="relative flex min-w-0 flex-1 items-center gap-0.5 overflow-x-auto [scrollbar-width:none]"
      >
        {reorder.order.map((id) => {
          const tab = byId.get(id);
          return tab ? (
            <TabButton key={id} tab={tab} group={group} selected={group.activeTab === id} dragging={reorder.dragId === id} />
          ) : null;
        })}
        <HeaderButton
          label={`New tab (${shortcutLabel("newTab")})`}
          onClick={() => useGroups.getState().showNewTab(group.id)}
          className={cn(picking && "bg-foreground/[0.07] text-foreground")}
        >
          <Plus className="size-3.5" />
        </HeaderButton>
      </div>
    </div>
  );
}

function HeaderButton({
  label,
  onClick,
  className,
  children,
}: {
  label: string;
  onClick: () => void;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <button
          aria-label={label}
          onClick={onClick}
          className={cn(
            "flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground hover:bg-foreground/[0.06] hover:text-foreground",
            className,
          )}
        >
          {children}
        </button>
      </TooltipTrigger>
      <TooltipContent side="bottom">{label}</TooltipContent>
    </Tooltip>
  );
}

function TabButton({ tab, group, selected, dragging }: { tab: Tab; group: Group; selected: boolean; dragging: boolean }) {
  const label = useTabLabel(tab);
  const [menuOpen, setMenuOpen] = useState(false);

  return (
    <div
      role="tab"
      data-flip-key={tab.id}
      aria-selected={selected}
      title={label}
      onContextMenu={(e) => {
        e.preventDefault();
        setMenuOpen(true);
      }}
      onClick={() => useGroups.getState().selectTab(group.id, tab.id)}
      onAuxClick={(e) => e.button === 1 && void requestCloseTab(group.id, tab.id)}
      className={cn(
        "group/tab relative flex h-7 max-w-56 shrink-0 cursor-default items-center gap-1.5 rounded-lg pr-2.5 pl-1.5 text-[13px]",
        selected
          ? "bg-foreground/[0.07] font-medium text-foreground"
          : "text-muted-foreground hover:bg-foreground/[0.04] hover:text-foreground",
        // Lifted above the others while dragged.
        dragging && "z-10 bg-(--pane-focused) shadow-md ring-1 ring-(--pane-border)",
      )}
    >
      {/* The icon swaps for the close button on hover. */}
      <span className="relative flex size-4 shrink-0 items-center justify-center">
        <TabIcon kind={tab.kind} className="size-3.5 opacity-80 group-hover/tab:invisible" />
        <button
          aria-label={`Close ${label}`}
          title={`Close tab (${shortcutLabel("closeTab")})`}
          onClick={(e) => {
            e.stopPropagation();
            void requestCloseTab(group.id, tab.id);
          }}
          className="absolute inset-0 flex items-center justify-center rounded text-muted-foreground opacity-0 group-hover/tab:opacity-100 hover:bg-foreground/10 hover:text-foreground"
        >
          <X className="size-3" />
        </button>
      </span>
      <span className="truncate">{label}</span>
      <TabMenu tab={tab} group={group} open={menuOpen} onOpenChange={setMenuOpen} />
    </div>
  );
}

/** A tab's right-click menu: terminal restarts (as administrator on Windows) and closing. */
function TabMenu({ tab, group, open, onOpenChange }: { tab: Tab; group: Group; open: boolean; onOpenChange: (open: boolean) => void }) {
  const elevatable = useApp((s) => {
    const project = s.tree.find((n) => n.project.id === group.projectId)?.project;
    return !!project && canElevate(project, s.system.os);
  });
  const store = useGroups.getState();
  return (
    <DropdownMenu open={open} onOpenChange={onOpenChange}>
      {/* Anchors the menu under the tab; the tab itself handles clicks. */}
      <DropdownMenuTrigger asChild>
        <span aria-hidden className="pointer-events-none absolute inset-x-0 bottom-0 h-0" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start" className="w-56" onClick={(e) => e.stopPropagation()}>
        {tab.kind === "terminal" && (
          <>
            <DropdownMenuItem onSelect={() => store.restartTerminal(group.id, tab.id, !!tab.admin)}>
              <RotateCw /> Restart
            </DropdownMenuItem>
            {elevatable &&
              (tab.admin ? (
                <DropdownMenuItem onSelect={() => store.restartTerminal(group.id, tab.id, false)}>
                  <ShieldOff /> Restart without admin rights
                </DropdownMenuItem>
              ) : (
                <DropdownMenuItem onSelect={() => store.restartTerminal(group.id, tab.id, true)}>
                  <ShieldCheck /> Restart as administrator
                </DropdownMenuItem>
              ))}
            <DropdownMenuSeparator />
          </>
        )}
        <DropdownMenuItem onSelect={() => void requestCloseTab(group.id, tab.id)}>
          <X /> Close tab
          <DropdownMenuShortcut>{shortcutLabel("closeTab")}</DropdownMenuShortcut>
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

const TabContent = memo(function TabContent({
  tab,
  group,
  visible,
  size,
  uiScale,
}: {
  tab: Tab;
  group: Group;
  visible: boolean;
  /** Text size for this kind of tab (px; percent for the browser). */
  size: number;
  uiScale: number;
}) {
  const worktree = group.worktree ?? "";
  // Terminals take a real font size; everything else is scaled from its default size.
  if (tab.kind === "terminal") {
    return (
      // A restart (or switching to administrator) is a fresh shell.
      <TerminalView
        key={`${tab.admin ? "admin" : "user"}:${tab.restarts ?? 0}`}
        tabId={tab.id}
        projectId={group.projectId}
        worktree={worktree}
        admin={!!tab.admin}
        active={visible}
        fontSize={size}
      />
    );
  }
  let content: React.ReactNode = null;
  switch (tab.kind) {
    case "agent":
      content = tab.sessionId && tab.agentId && (
        <AgentTab sessionId={tab.sessionId} agentId={tab.agentId} groupId={group.id} visible={visible} />
      );
      break;
    case "browser":
      content = (
        <BrowserView
          sessionId={group.sessionId}
          tabId={tab.id}
          initialUrl={tab.url}
          onNavigate={(url) => useGroups.getState().setTabUrl(group.id, tab.id, url)}
        />
      );
      break;
    case "changes":
      content = <GitChanges projectId={group.projectId} worktree={worktree} active={visible} />;
      break;
    case "files":
      content = <FileExplorer key={worktree} tabId={tab.id} groupId={group.id} projectId={group.projectId} worktree={worktree} active={visible} />;
      break;
    case "issues":
    case "boards":
    case "mrs":
    case "todo":
      content = <ForgeView kind={tab.kind} projectId={group.projectId} groupId={group.id} active={visible} />;
      break;
    case "item":
      content = tab.ref && <ItemView itemRef={tab.ref} projectId={group.projectId} />;
      break;
    case "file":
      content = tab.path && (
        <FileTab projectId={group.projectId} worktree={worktree} path={tab.path} line={tab.line} reveals={tab.reveals ?? 0} active={visible} />
      );
      break;
  }
  return (
    <Scaled kind={sizeKind(tab.kind)} size={size} uiScale={uiScale}>
      {content}
    </Scaled>
  );
});
