import { useEffect } from "react";
import {
  EventBrowserClose, EventBrowserOpen, EventBrowserShow, type BrowserOpen, type BrowserTabRef,
} from "@shared/events";
import { Events } from "@/lib/backend";
import { useGroups } from "@/stores/group-store";

/** Browser use: shows, opens and closes the panel's browser tabs agents ask for. Main window only. */
export function useBrowserEvents() {
  useEffect(() => {
    const groupOf = (sessionId: string) => useGroups.getState().groups.find((g) => g.sessionId === sessionId);
    const offs = [
      Events.On<BrowserOpen>(EventBrowserOpen, (e) => useGroups.getState().openBrowser(e.data.sessionId, e.data.url, e.data.fresh)),
      Events.On<BrowserTabRef>(EventBrowserShow, (e) => {
        const g = groupOf(e.data.sessionId);
        if (g) useGroups.getState().selectTab(g.id, e.data.tabId);
      }),
      Events.On<BrowserTabRef>(EventBrowserClose, (e) => {
        const g = groupOf(e.data.sessionId);
        if (g) useGroups.getState().closeTab(g.id, e.data.tabId);
      }),
    ];
    return () => offs.forEach((off) => off());
  }, []);
}
