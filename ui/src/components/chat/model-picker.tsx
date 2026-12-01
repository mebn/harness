import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Check, FilePen, ListTodo, ShieldCheck, ShieldOff, ShieldQuestion, Star, Zap } from "lucide-react";
import { Popover as PopoverPrimitive } from "radix-ui";
import { AccountBadge, ClaudeLogo, OpenAILogo, ProviderLogo, accountLabel } from "@/components/common/provider-logo";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import type { Option, ProviderInfo, Session } from "@/lib/backend";
import { isMac } from "@/lib/shortcuts";
import { cn } from "@/lib/utils";
import { useApp, type SessionSettings } from "@/stores/app-store";

type Props = {
  providers: ProviderInfo[];
  provider: ProviderInfo;
  session: Session;
  onChange: (settings: Partial<SessionSettings>) => void;
  /** The provider can't change mid-turn; models and effort still can. */
  lockProvider?: boolean;
};

type Entry = { provider: ProviderInfo; model: Option };

const FAVORITES_KEY = "harness.model-favorites";
const FAVORITES = "favorites";

function favKey(e: Entry) {
  return `${e.provider.id}:${e.model.id}`;
}

function loadFavorites(): string[] {
  try {
    const raw = localStorage.getItem(FAVORITES_KEY);
    const list = raw ? JSON.parse(raw) : [];
    return Array.isArray(list) ? list.filter((x) => typeof x === "string") : [];
  } catch {
    return [];
  }
}

function saveFavorites(list: string[]) {
  try {
    localStorage.setItem(FAVORITES_KEY, JSON.stringify(list));
  } catch {
    // Favorites are a convenience; losing them is fine.
  }
}

/** Icon for a model: its family when the id tells, otherwise its CLI's. */
function ModelIcon({ tool, modelId, className }: { tool: string; modelId: string; className?: string }) {
  if (modelId.startsWith("claude")) return <ClaudeLogo className={className} />;
  if (/^(gpt|o\d|codex)/.test(modelId)) return <OpenAILogo className={className} />;
  return <ProviderLogo id={tool} className={className} />;
}

/** Full model name, e.g. "Claude Opus 5.5" for a Claude model labelled "Opus 5.5". */
function modelName(e: Entry) {
  return e.model.id.startsWith("claude") && !e.model.label.startsWith("Claude") ? `Claude ${e.model.label}` : e.model.label;
}

/** Provider name with its account, e.g. "Claude Code · me@example.com". */
function providerTitle(p: ProviderInfo) {
  const account = accountLabel(p);
  return account ? `${p.name} · ${account}` : p.name;
}

function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd className="rounded bg-muted px-1.5 py-0.5 font-sans text-[10px] text-muted-foreground tabular-nums">{children}</kbd>
  );
}

function ModeIcon({ mode, className }: { mode: string; className?: string }) {
  if (mode === "plan") return <ListTodo className={className} />;
  if (mode === "edits") return <FilePen className={className} />;
  if (mode === "ask") return <ShieldQuestion className={className} />;
  if (mode === "auto") return <ShieldCheck className={className} />;
  return <ShieldOff className={className} />;
}

type MenuOption = { id: string; label: string; icon: ReactNode };

/** A dropdown in the picker's footer: the current choice, opening a menu of all of them. */
function FooterMenu({
  label,
  value,
  options,
  onChange,
  align,
}: {
  label: string;
  value: string;
  options: MenuOption[];
  onChange: (id: string) => void;
  align: "start" | "end";
}) {
  const current = options.find((o) => o.id === value) ?? options[0];
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        title={label}
        className="flex h-7 items-center gap-1.5 rounded-md px-2 text-xs text-muted-foreground outline-none hover:bg-accent hover:text-foreground focus-visible:bg-accent data-[state=open]:bg-accent data-[state=open]:text-foreground"
      >
        {current?.icon}
        <span>{current?.label}</span>
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align={align} sideOffset={6} className="min-w-44">
        <DropdownMenuLabel className="px-2 py-1 text-[11px] font-normal text-muted-foreground">{label}</DropdownMenuLabel>
        {options.map((o) => (
          <DropdownMenuItem key={o.id} onSelect={() => onChange(o.id)} className="h-8 gap-2 text-xs">
            {o.icon}
            <span className="flex-1">{o.label}</span>
            {o.id === value && <Check className="size-3.5 text-muted-foreground" />}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

/** A provider (or favorites) tab at the top of the picker. */
function SourceTab({
  title,
  active,
  disabled,
  onClick,
  children,
}: {
  title: string;
  active: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      title={title}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "flex size-6 shrink-0 items-center justify-center rounded-md text-muted-foreground opacity-60 outline-none hover:bg-accent/60 hover:opacity-100 disabled:opacity-25 disabled:hover:bg-transparent",
        active && "bg-accent opacity-100 hover:bg-accent",
      )}
    >
      {children}
    </button>
  );
}

const FAST_OFF_REASONS: Record<string, string> = {
  extra_usage_disabled: "it needs extra usage turned on for your Claude account",
  sdk_opt_in_required: "the CLI didn't get the opt-in",
};

/** Why fast mode isn't in effect, from what the CLI last reported; undefined when it is (or unknown yet). */
function fastOffText(s: Session): string | undefined {
  if (!s.fastState || s.fastState === "on") return undefined;
  if (s.fastState === "cooldown")
    return "Fast mode is cooling down after hitting its rate limit; turns run at standard speed for now.";
  const reason = s.fastOffReason ? (FAST_OFF_REASONS[s.fastOffReason] ?? s.fastOffReason.replaceAll("_", " ")) : "";
  return `Fast mode is off${reason ? `: ${reason}` : ""}. Turns run at standard speed.`;
}

/**
 * Model, provider and reasoning effort in one compact popover: the providers on top (a CLI's accounts numbered on their icons), the models, then effort, speed and
 * permissions below one line.
 */
export function ModelPicker({ providers, provider, session, onChange, lockProvider }: Props) {
  const { model, effort } = session;
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState(provider.id);
  const [active, setActive] = useState(0);
  const [favorites, setFavorites] = useState(loadFavorites);
  const reloadProviders = useApp((s) => s.reloadProviders);
  const list = useRef<HTMLDivElement>(null);

  const currentModel = provider.models?.find((m) => m.id === model);
  const currentEffort = provider.efforts?.find((o) => o.id === effort);
  const fast = provider.fast && session.fast;
  const fastOff = fast ? fastOffText(session) : undefined;

  // Reset to the session's provider each time the picker opens, with accounts up to date.
  useEffect(() => {
    if (!open) return;
    setTab(provider.id);
    void reloadProviders();
  }, [open, provider.id, reloadProviders]);

  const entries = useMemo<Entry[]>(() => {
    const all = providers.flatMap((p) => (p.models ?? []).map((m) => ({ provider: p, model: m })));
    let shown: Entry[];
    if (tab === FAVORITES) {
      shown = favorites.map((k) => all.find((e) => favKey(e) === k)).filter((e): e is Entry => !!e);
    } else {
      shown = all.filter((e) => e.provider.id === tab);
    }
    if (lockProvider) shown = shown.filter((e) => e.provider.id === provider.id);
    return shown;
  }, [providers, tab, favorites, lockProvider, provider.id]);

  useEffect(() => {
    setActive(
      Math.max(
        0,
        entries.findIndex((e) => e.provider.id === provider.id && e.model.id === model),
      ),
    );
  }, [entries, provider.id, model]);

  useEffect(() => {
    list.current?.querySelector(`[data-index="${active}"]`)?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const pick = (e: Entry) => {
    if (e.provider.id === provider.id) {
      onChange({ model: e.model.id });
    } else {
      // Keep the effort when the new provider offers it.
      const keep = e.provider.efforts?.some((o) => o.id === effort);
      onChange({ provider: e.provider.id, model: e.model.id, effort: keep ? effort : e.provider.defaultEffort });
    }
  };

  const toggleFavorite = (e: Entry) => {
    const k = favKey(e);
    const next = favorites.includes(k) ? favorites.filter((x) => x !== k) : [...favorites, k];
    setFavorites(next);
    saveFavorites(next);
  };

  const selectTab = (id: string) => {
    setTab(id);
    list.current?.focus();
  };

  const onKeyDown = (e: React.KeyboardEvent) => {
    // Keys in the footer's menus (portaled, but bubbling here through React) are theirs.
    if (!e.currentTarget.contains(e.target as Node)) return;
    const mod = isMac ? e.metaKey : e.ctrlKey;
    if (mod && /^Digit[1-9]$/.test(e.code)) {
      const target = entries[Number(e.code.slice(5)) - 1];
      if (target) {
        e.preventDefault();
        pick(target);
      }
      return;
    }
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      const n = entries.length;
      if (n) setActive((i) => (i + (e.key === "ArrowDown" ? 1 : n - 1)) % n);
    } else if (e.key === "Enter" && entries[active]) {
      e.preventDefault();
      pick(entries[active]);
      setOpen(false);
    }
  };

  const tabProvider = providers.find((p) => p.id === tab);
  const modes: MenuOption[] = (provider.modes ?? []).map((o) => ({
    id: o.id,
    label: o.label,
    icon: <ModeIcon mode={o.id} className="size-3.5" />,
  }));

  return (
    <PopoverPrimitive.Root open={open} onOpenChange={setOpen}>
      <PopoverPrimitive.Trigger
        title={providerTitle(provider)}
        className="flex h-7 items-center gap-1.5 rounded-md px-2 text-xs text-muted-foreground outline-none hover:bg-accent hover:text-foreground data-[state=open]:bg-accent data-[state=open]:text-foreground"
      >
        <AccountBadge no={provider.accountNo} ringClassName="ring-card" className="mr-1">
          <ModelIcon tool={provider.tool} modelId={model} className="size-3.5" />
        </AccountBadge>
        <span>
          {currentModel?.label ?? model}
          {currentEffort && <span className="ml-1 opacity-70">{currentEffort.label}</span>}
        </span>
        {fast && (
          <span title={fastOff ?? "Fast mode"}>
            <Zap className={cn("size-3.5", fastOff ? "text-amber-500" : "fill-current")} />
          </span>
        )}
      </PopoverPrimitive.Trigger>
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          side="top"
          align="start"
          sideOffset={6}
          collisionPadding={8}
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            list.current?.focus();
          }}
          onKeyDown={onKeyDown}
          className="z-50 flex w-[min(24rem,calc(100vw-1rem))] flex-col overflow-hidden rounded-xl border bg-popover text-popover-foreground shadow-lg outline-none data-[side=top]:slide-in-from-bottom-2 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95 data-[state=open]:animate-in data-[state=open]:fade-in-0 data-[state=open]:zoom-in-95"
        >
          {/* The model sources, with the open one's name */}
          <div className="flex shrink-0 items-center gap-0.5 px-1.5 pt-1.5 pb-1">
            <SourceTab title="Favorites" active={tab === FAVORITES} onClick={() => selectTab(FAVORITES)}>
              <Star className="size-3.5 fill-yellow-400 text-yellow-400" />
            </SourceTab>
            {providers.map((p) => {
              const disabled = lockProvider && p.id !== provider.id;
              const on = tab === p.id;
              return (
                <SourceTab
                  key={p.id}
                  title={disabled ? `${providerTitle(p)} (can't switch while running)` : providerTitle(p)}
                  disabled={disabled}
                  active={on}
                  onClick={() => selectTab(p.id)}
                >
                  <AccountBadge no={p.accountNo} ringClassName={on ? "ring-accent" : "ring-popover"}>
                    <ProviderLogo id={p.tool} className="size-4" />
                  </AccountBadge>
                </SourceTab>
              );
            })}
            <span className="ml-auto min-w-0 truncate pr-1.5 pl-2 text-[11px] text-muted-foreground">
              {tab === FAVORITES ? "Favorites" : tabProvider && providerTitle(tabProvider)}
            </span>
          </div>

          {/* Models */}
          <div ref={list} tabIndex={-1} className="max-h-64 min-h-0 overflow-y-auto px-1 pb-1 outline-none">
            {entries.length === 0 && (
              <div className="px-2 py-5 text-center text-xs text-muted-foreground">
                {tab === FAVORITES ? "Star a model to keep it here" : "No models"}
              </div>
            )}
            {entries.map((e, i) => {
              const selected = e.provider.id === provider.id && e.model.id === model;
              const fav = favorites.includes(favKey(e));
              // Favorites mix providers: say whose each model is.
              const mixed = tab === FAVORITES;
              const hot = i === active;
              return (
                <div
                  key={favKey(e)}
                  data-index={i}
                  role="option"
                  aria-selected={selected}
                  onMouseMove={() => setActive(i)}
                  onClick={() => pick(e)}
                  className={cn("group flex h-7 cursor-default items-center gap-2 rounded-md px-2 text-xs", hot && "bg-accent")}
                >
                  <AccountBadge no={mixed ? e.provider.accountNo : 0} ringClassName={hot ? "ring-accent" : "ring-popover"}>
                    <ModelIcon tool={e.provider.tool} modelId={e.model.id} className="size-3.5 shrink-0" />
                  </AccountBadge>
                  <span className={cn("shrink-0", selected && "font-medium")}>{modelName(e)}</span>
                  {mixed && (
                    <span className="min-w-0 truncate text-muted-foreground" title={providerTitle(e.provider)}>
                      {e.provider.name}
                    </span>
                  )}
                  <div className="flex-1" />
                  {hot && i < 9 && <Kbd>{isMac ? `⌘${i + 1}` : `Ctrl ${i + 1}`}</Kbd>}
                  <button
                    type="button"
                    title={fav ? "Remove from favorites" : "Add to favorites"}
                    onClick={(ev) => {
                      ev.stopPropagation();
                      toggleFavorite(e);
                    }}
                    className={cn(
                      "flex size-5 shrink-0 items-center justify-center rounded",
                      fav
                        ? "text-yellow-400 hover:text-yellow-500"
                        : "text-muted-foreground opacity-0 group-hover:opacity-100 hover:text-foreground",
                    )}
                  >
                    <Star className={cn("size-3", fav && "fill-current")} />
                  </button>
                  <Check className={cn("size-3.5 shrink-0", !selected && "invisible")} />
                </div>
              );
            })}
          </div>

          {/* Effort, speed and permissions: one line above them, none between. */}
          <div className="flex flex-col gap-1 border-t p-1.5">
            {(provider.efforts ?? []).length > 0 && (
              <div className="flex min-w-0 rounded-md bg-muted/60 p-0.5" title="Reasoning effort">
                {(provider.efforts ?? []).map((o) => (
                  <button
                    key={o.id}
                    type="button"
                    title={o.label}
                    onClick={() => onChange({ effort: o.id })}
                    className={cn(
                      "h-6 min-w-0 flex-1 truncate rounded px-1.5 text-[11px] text-muted-foreground outline-none hover:text-foreground",
                      o.id === effort && "bg-background text-foreground shadow-xs",
                    )}
                  >
                    {o.label}
                  </button>
                ))}
              </div>
            )}
            {fastOff && <p className="px-1.5 text-[11px] text-amber-600 dark:text-amber-400">{fastOff}</p>}
            {(provider.fast || modes.length > 0) && (
              <div className="flex items-center gap-1">
                {provider.fast && (
                  <button
                    type="button"
                    aria-pressed={session.fast}
                    title={session.fast ? "Fast mode on" : "Fast mode off"}
                    onClick={() => onChange({ fast: !session.fast })}
                    className={cn(
                      "flex h-7 items-center gap-1.5 rounded-md px-2 text-xs text-muted-foreground outline-none hover:bg-accent hover:text-foreground",
                      session.fast && "text-foreground",
                    )}
                  >
                    <Zap className={cn("size-3.5", session.fast && "fill-current")} />
                    Fast
                  </button>
                )}
                <div className="flex-1" />
                {modes.length > 0 && (
                  <FooterMenu label="Permissions" align="end" value={session.mode} onChange={(mode) => onChange({ mode })} options={modes} />
                )}
              </div>
            )}
          </div>
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
    </PopoverPrimitive.Root>
  );
}
