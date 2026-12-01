import { contextBridge, ipcRenderer } from "electron";
import {
  IpcCall,
  IpcEmit,
  IpcEvent,
  IpcOpenDialog,
  IpcOpenUrl,
  IpcWindow,
  type CallResult,
  type HarnessBridge,
  type HarnessEvent,
} from "@shared/ipc";

type Listener = (e: HarnessEvent) => void;
const listeners = new Map<string, Set<Listener>>();

ipcRenderer.on(IpcEvent, (_e, name: string, data: unknown) => {
  for (const cb of listeners.get(name) ?? []) {
    try {
      cb({ name, data });
    } catch (err) {
      console.error(`event ${name}:`, err);
    }
  }
});

const bridge: HarnessBridge = {
  platform: process.platform,
  async call(service, method, args) {
    const res = (await ipcRenderer.invoke(IpcCall, service, method, args)) as CallResult;
    if (!res.ok) throw new Error(res.error);
    return res.value;
  },
  on(name, cb) {
    let set = listeners.get(name);
    if (!set) listeners.set(name, (set = new Set()));
    set.add(cb);
    return () => {
      set.delete(cb);
    };
  },
  emit(name, data) {
    ipcRenderer.send(IpcEmit, name, data);
  },
  window(action) {
    ipcRenderer.send(IpcWindow, action);
  },
  openUrl(url) {
    ipcRenderer.send(IpcOpenUrl, url);
  },
  openDialog(options) {
    return ipcRenderer.invoke(IpcOpenDialog, options);
  },
};

contextBridge.exposeInMainWorld("harness", bridge);
