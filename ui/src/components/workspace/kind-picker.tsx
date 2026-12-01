import { FORGE_KINDS, PANEL_KINDS, type PanelKind } from "@/lib/tabs";
import { cn } from "@/lib/utils";
import { KIND_META, TabIcon } from "./tab-meta";

/**
 * The numbered choices the panel shows for a new tab: click one, or press its number while the
 * group is shown. Scrolls rather than overflowing.
 */
export function KindPicker({ focused, onPick }: { focused: boolean; onPick: (kind: PanelKind) => void }) {
  return (
    <div className="flex h-full overflow-auto">
      <div className="m-auto flex w-full max-w-56 flex-col gap-0.5 p-3">
        {PANEL_KINDS.map((kind, i) => [
          // GitHub/GitLab views after the workspace tools.
          kind === FORGE_KINDS[0] && <div key="sep" className="mx-2.5 my-1 border-t" />,
          <button
            key={kind}
            onClick={() => onPick(kind)}
            className="flex h-9 items-center gap-2.5 rounded-lg px-2.5 text-left text-sm text-muted-foreground hover:bg-accent hover:text-foreground"
          >
            <TabIcon kind={kind} className="size-4 shrink-0" />
            <span className="min-w-0 flex-1 truncate">{KIND_META[kind].label}</span>
            <kbd
              className={cn(
                "flex size-5 shrink-0 items-center justify-center rounded border font-sans text-[11px]",
                focused ? "border-ring/50 text-foreground" : "text-muted-foreground/60",
              )}
            >
              {i + 1}
            </kbd>
          </button>,
        ])}
      </div>
    </div>
  );
}
