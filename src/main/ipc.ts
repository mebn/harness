// Bridges the windows and the backend: bound-method calls, events both ways, window controls
// and the few native calls the UI makes (links, file pickers).
import { BrowserWindow, dialog, ipcMain, nativeTheme, shell } from "electron";
import {
  IpcCall,
  IpcEmit,
  IpcEvent,
  IpcOpenDialog,
  IpcOpenUrl,
  IpcWindow,
  type CallResult,
  type OpenDialogOptions,
  type WindowAction,
} from "@shared/ipc";

type Handler = (data: unknown) => void;
const handlers = new Map<string, Set<Handler>>();

/** Sends an event to every window. */
export function emit(name: string, data?: unknown) {
  for (const win of BrowserWindow.getAllWindows()) {
    if (!win.isDestroyed()) win.webContents.send(IpcEvent, name, data ?? null);
  }
}

/** Runs handler for events the windows emit. */
export function onEvent(name: string, handler: Handler) {
  let set = handlers.get(name);
  if (!set) handlers.set(name, (set = new Set()));
  set.add(handler);
}

/**
 * Serves the UI: `services` are the bound services by name. Only their methods whose name
 * starts with a capital letter can be called.
 */
export function setupIpc(services: Record<string, object>) {
  ipcMain.handle(IpcCall, async (_e, service: string, method: string, args: unknown[]): Promise<CallResult> => {
    try {
      const target = services[service] as Record<string, unknown> | undefined;
      const fn = target?.[method];
      if (!target || typeof fn !== "function" || !/^[A-Z]/.test(method)) {
        throw new Error(`unknown method ${service}.${method}`);
      }
      const value = await (fn as (...a: unknown[]) => unknown).apply(target, args ?? []);
      return { ok: true, value: value ?? null };
    } catch (err) {
      return { ok: false, error: err instanceof Error ? err.message : String(err) };
    }
  });

  // Events from a window reach the main process and every window.
  ipcMain.on(IpcEmit, (_e, name: string, data: unknown) => {
    for (const h of handlers.get(name) ?? []) {
      try {
        h(data);
      } catch (err) {
        console.error(`event ${name}:`, err);
      }
    }
    emit(name, data);
  });

  ipcMain.on(IpcWindow, (e, action: WindowAction) => {
    // The app's theme, which the macOS vibrancy behind the backdrop follows.
    if (action.startsWith("theme-")) {
      nativeTheme.themeSource = action.slice("theme-".length) as "light" | "dark" | "system";
      return;
    }
    const win = BrowserWindow.fromWebContents(e.sender);
    if (!win) return;
    if (action === "minimise") win.minimize();
    else if (action === "toggle-maximise") {
      if (win.isMaximized()) win.unmaximize();
      else win.maximize();
    } else if (action === "close") win.close();
  });

  ipcMain.on(IpcOpenUrl, (_e, url: string) => {
    if (/^(https?|mailto|x-apple\.systempreferences|ms-settings):/i.test(url)) void shell.openExternal(url);
  });

  ipcMain.handle(IpcOpenDialog, async (e, o: OpenDialogOptions) => {
    const win = BrowserWindow.fromWebContents(e.sender);
    const properties: Electron.OpenDialogOptions["properties"] = [o.directory ? "openDirectory" : "openFile", "createDirectory"];
    if (o.multiple) properties.push("multiSelections");
    const opts: Electron.OpenDialogOptions = { title: o.title, properties, filters: o.filters };
    const res = win ? await dialog.showOpenDialog(win, opts) : await dialog.showOpenDialog(opts);
    return res.canceled ? [] : res.filePaths;
  });
}
