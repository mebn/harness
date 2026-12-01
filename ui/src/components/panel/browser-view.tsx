import { useEffect, useRef, useState } from "react";
import { Bot, Globe, RotateCw } from "lucide-react";
import { EventBrowserActivity, type BrowserActivity } from "@shared/events";
import { IconButton } from "@/components/common/icon-button";
import { BrowserService, Events } from "@/lib/backend";

function normalize(input: string): string {
  const v = input.trim();
  if (!v) return "";
  if (/^https?:\/\//i.test(v)) return v;
  if (/^(localhost|127\.0\.0\.1|\d+\.\d+\.\d+\.\d+)(:\d+)?/i.test(v)) return `http://${v}`;
  return `https://${v}`;
}

/** The parts of Electron's <webview> element used here. */
type WebviewElement = HTMLElement & { reload(): void; getWebContentsId(): number };
type NavigateEvent = Event & { url: string; isMainFrame?: boolean };

/** What the address bar shows for a page (nothing for a blank one). */
function shown(url: string): string {
  return url === "about:blank" ? "" : url;
}

/**
 * Minimal embedded browser, for local dev servers and any other site. Pages show in a
 * <webview> (a page of its own, which sites that refuse to be framed still load in), locked
 * down by the main process; logins persist across restarts. The group's agent can drive it
 * (browser use): the page registers with the backend under the group's chat.
 */
export function BrowserView({
  sessionId,
  tabId,
  initialUrl = "",
  onNavigate,
}: {
  sessionId: string;
  tabId: string;
  initialUrl?: string;
  onNavigate: (url: string) => void;
}) {
  const [input, setInput] = useState(shown(initialUrl));
  const [url, setUrl] = useState(initialUrl);
  const [nonce, setNonce] = useState(0);
  const view = useRef<WebviewElement>(null);
  const navigated = useRef(onNavigate);
  navigated.current = onNavigate;
  const agentTool = useAgentActivity(tabId);

  // The agent asked for this tab before it had a page.
  useEffect(() => {
    if (!url && initialUrl) {
      setUrl(initialUrl);
      setInput(shown(initialUrl));
    }
  }, [initialUrl, url]);

  // Links followed inside the page (or by the agent) update the address bar and the tab; the
  // page registers once it's up, so the agent can drive it.
  useEffect(() => {
    const el = view.current;
    if (!el) return;
    const onNav = (e: Event) => {
      const { url: next, isMainFrame } = e as NavigateEvent;
      if (isMainFrame === false) return;
      setInput(shown(next));
      navigated.current(next);
    };
    const onReady = () => {
      void BrowserService.Register(sessionId, tabId, el.getWebContentsId()).catch(() => {});
    };
    el.addEventListener("did-navigate", onNav);
    el.addEventListener("did-navigate-in-page", onNav);
    el.addEventListener("dom-ready", onReady);
    return () => {
      el.removeEventListener("did-navigate", onNav);
      el.removeEventListener("did-navigate-in-page", onNav);
      el.removeEventListener("dom-ready", onReady);
    };
  }, [url, nonce, sessionId, tabId]);

  useEffect(() => () => void BrowserService.Unregister(tabId).catch(() => {}), [tabId]);

  const go = () => {
    const next = normalize(input);
    setInput(next);
    setUrl(next);
    setNonce((n) => n + 1);
    onNavigate(next);
  };

  return (
    <div className="flex h-full flex-col">
      <div className="flex h-9 shrink-0 items-center gap-1 px-2 pb-1">
        <IconButton label="Reload" onClick={() => view.current?.reload()} disabled={!url}>
          <RotateCw />
        </IconButton>
        <input
          value={input}
          placeholder="localhost:3000"
          onChange={(e) => setInput(e.target.value)}
          onKeyDown={(e) => e.key === "Enter" && go()}
          onFocus={(e) => e.target.select()}
          spellCheck={false}
          className="h-7 min-w-0 flex-1 rounded-md bg-muted/60 px-2 font-mono text-xs outline-none select-text placeholder:text-muted-foreground/60 focus:ring-1 focus:ring-ring"
        />
      </div>
      {url ? (
        <div className="relative flex min-h-0 flex-1 flex-col">
          <webview key={nonce} ref={view} src={url} partition="persist:browser" className="min-h-0 flex-1 border-t bg-white" />
          {agentTool && (
            <div className="pointer-events-none absolute top-2 right-2 flex items-center gap-1.5 rounded-full border bg-popover/95 px-2.5 py-1 text-[11px] text-popover-foreground shadow-md">
              <Bot className="size-3.5" />
              Agent: {agentTool.replace(/^browser_/, "").replace(/_/g, " ")}
            </div>
          )}
        </div>
      ) : (
        <div className="flex flex-1 items-center justify-center text-muted-foreground/40">
          <Globe className="size-8" />
        </div>
      )}
    </div>
  );
}

/** The browser tool the agent last used on this tab, for a moment after it did. */
function useAgentActivity(tabId: string): string | null {
  const [tool, setTool] = useState<string | null>(null);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const off = Events.On<BrowserActivity>(EventBrowserActivity, (e) => {
      if (e.data.tabId !== tabId) return;
      setTool(e.data.tool);
      clearTimeout(timer);
      timer = setTimeout(() => setTool(null), 2500);
    });
    return () => {
      off();
      clearTimeout(timer);
    };
  }, [tabId]);
  return tool;
}

export function hostLabel(url: string): string {
  try {
    return new URL(url).host || url;
  } catch {
    return url;
  }
}
