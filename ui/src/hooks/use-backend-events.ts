import { useEffect } from "react";
import { Events } from "@/lib/backend";
import { useApp } from "@/stores/app-store";
import { useUsage } from "@/stores/usage-store";

/** Wires backend events into the app store. Mount once at the root. */
export function useBackendEvents() {
  useEffect(() => {
    // Several changes in a row (a fork, a new chat) reload the list once.
    let refreshTimer: ReturnType<typeof setTimeout> | undefined;
    const refreshSoon = () => {
      clearTimeout(refreshTimer);
      refreshTimer = setTimeout(() => void useApp.getState().refreshTree().catch(() => {}), 100);
    };
    const { onMessage, onStatus, onQueue, onSession, onPending, onTasks, onCommands, onReload } = useApp.getState();
    const offs = [
      Events.On("chat:message", (e) => onMessage(e.data)),
      Events.On("chat:status", (e) => onStatus(e.data.sessionId, e.data.running)),
      Events.On("chat:queue", (e) => onQueue(e.data)),
      Events.On("session:updated", (e) => onSession(e.data)),
      Events.On("chat:pending", (e) => onPending(e.data)),
      Events.On("chat:tasks", (e) => onTasks(e.data)),
      Events.On("chat:commands", (e) => onCommands(e.data.sessionId, e.data.commands ?? [])),
      Events.On("chat:reload", (e) => void onReload(e.data.sessionId)),
      Events.On("usage:updated", (e) => useUsage.getState().set(e.data)),
      // Chats or workspaces changed in another window (the quick chat, or the main window).
      Events.On("tree:changed", () => refreshSoon()),
    ];
    return () => {
      clearTimeout(refreshTimer);
      offs.forEach((off) => off());
    };
  }, []);
}
