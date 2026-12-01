// Windows keeps a window that a background app shows behind the keyboard focus (the
// foreground lock). The quick chat is shown from a global hotkey while another app is in front,
// so it briefly shares input state with that app's thread to take the foreground.
import type { BrowserWindow } from "electron";

// Window handles are passed as integers (intptr_t).
type Win32 = {
  GetForegroundWindow: () => number;
  GetWindowThreadProcessId: (hwnd: number, pid: null) => number;
  GetCurrentThreadId: () => number;
  AttachThreadInput: (a: number, b: number, attach: boolean) => boolean;
  BringWindowToTop: (hwnd: number) => boolean;
  SetForegroundWindow: (hwnd: number) => boolean;
  SetFocus: (hwnd: number) => number;
};

let win32: Win32 | null | undefined;

function load(): Win32 | null {
  if (win32 !== undefined) return win32;
  try {
    const koffi = require("koffi") as typeof import("koffi");
    const user32 = koffi.load("user32.dll");
    const kernel32 = koffi.load("kernel32.dll");
    win32 = {
      GetForegroundWindow: user32.func("intptr_t __stdcall GetForegroundWindow()"),
      GetWindowThreadProcessId: user32.func("uint32_t __stdcall GetWindowThreadProcessId(intptr_t, uint32_t *)"),
      GetCurrentThreadId: kernel32.func("uint32_t __stdcall GetCurrentThreadId()"),
      AttachThreadInput: user32.func("bool __stdcall AttachThreadInput(uint32_t, uint32_t, bool)"),
      BringWindowToTop: user32.func("bool __stdcall BringWindowToTop(intptr_t)"),
      SetForegroundWindow: user32.func("bool __stdcall SetForegroundWindow(intptr_t)"),
      SetFocus: user32.func("intptr_t __stdcall SetFocus(intptr_t)"),
    };
  } catch (err) {
    console.error("foreground:", err);
    win32 = null;
  }
  return win32;
}

/** Makes win the foreground window (Windows only; elsewhere showing it is enough). */
export function bringToFront(win: BrowserWindow) {
  if (process.platform !== "win32") return;
  const api = load();
  if (!api) return;
  const handle = win.getNativeWindowHandle();
  const hwnd = handle.length >= 8 ? handle.readBigUInt64LE(0) : BigInt(handle.readUInt32LE(0));
  const fg = api.GetForegroundWindow();
  const self = api.GetCurrentThreadId();
  const other = fg ? api.GetWindowThreadProcessId(fg, null) : 0;
  const attached = other !== 0 && other !== self && api.AttachThreadInput(self, other, true);
  const h = Number(hwnd);
  api.BringWindowToTop(h);
  api.SetForegroundWindow(h);
  api.SetFocus(h);
  if (attached) api.AttachThreadInput(self, other, false);
  win.focus();
}
