// The system-wide keyboard listener behind double-tap hotkeys, on every platform: uiohook
// (a low-level keyboard hook on Windows, an event tap on macOS, XRecord on Linux) feeding the
// detector.
import { systemPreferences } from "electron";
import { uIOhook, UiohookKey, type UiohookKeyboardEvent } from "uiohook-napi";
import { current, newDetector, setWatch } from "./detector";
import { Modifier } from "./spec";

const isMac = process.platform === "darwin";

/**
 * Means macOS hasn't granted the permission the listener needs yet. The listener starts as
 * soon as it is, without a restart. Never thrown on other platforms.
 */
export const ErrPermission = new Error(
  isMac
    ? "Harness needs Accessibility access to detect a double tap. Allow Harness in System Settings → Privacy & Security → Accessibility"
    : "permission denied",
);

/** Opens the system settings pane where the permission is granted ("" outside macOS). */
export const SettingsURL = isMac ? "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility" : "";

/** uiohook key codes (left, right) of each modifier. */
const modKeys: Record<Modifier, number[]> = {
  [Modifier.Ctrl]: [UiohookKey.Ctrl, UiohookKey.CtrlRight],
  [Modifier.Shift]: [UiohookKey.Shift, UiohookKey.ShiftRight],
  [Modifier.Alt]: [UiohookKey.Alt, UiohookKey.AltRight],
  [Modifier.Cmd]: [UiohookKey.Meta, UiohookKey.MetaRight], // ⌘, or the Windows keys
};

let started = false;
/** Why the listener couldn't start, other than a missing permission. */
let startErr: Error | undefined;
let waiting: ReturnType<typeof setInterval> | undefined;

function onKeyDown(e: UiohookKeyboardEvent): void {
  const w = current();
  if (!w) return;
  if (modKeys[w.mod].includes(e.keycode)) w.d.modDown(Date.now());
  else w.d.other();
}

function onKeyUp(e: UiohookKeyboardEvent): void {
  const w = current();
  if (w && modKeys[w.mod].includes(e.keycode)) w.d.modUp(Date.now());
}

/** macOS: whether the app may listen to the keyboard; prompt shows the system dialog. */
function trusted(prompt: boolean): boolean {
  return !isMac || systemPreferences.isTrustedAccessibilityClient(prompt);
}

/** Starts the listener once; it stays for as long as the process runs. */
function install(): void {
  if (started) return;
  uIOhook.on("keydown", onKeyDown);
  uIOhook.on("keyup", onKeyUp);
  try {
    uIOhook.start();
    started = true;
  } catch (e) {
    uIOhook.off("keydown", onKeyDown);
    uIOhook.off("keyup", onKeyUp);
    throw e instanceof Error ? e : new Error(String(e));
  }
}

/**
 * Makes a double tap of mod call fire, replacing any earlier watch. Throws when the listener
 * can't run. On macOS without permission it shows the system prompt and throws
 * ErrPermission; the listener starts in the background once the user allows it.
 */
export function watch(mod: Modifier, fire: () => void): void {
  setWatch(newDetector(fire), mod);
  if (started) return;
  if (startErr) throw startErr;
  if (trusted(false)) {
    try {
      install();
      return;
    } catch (e) {
      startErr = e as Error;
      throw startErr;
    }
  }
  if (!waiting) {
    trusted(true);
    waiting = setInterval(() => {
      if (!trusted(false)) return;
      clearInterval(waiting);
      waiting = undefined;
      try {
        install();
      } catch (e) {
        startErr = e as Error;
      }
    }, 1000);
  }
  throw ErrPermission;
}

/** Reports whether double taps are being detected. */
export function active(): boolean {
  return started;
}

/** Stops the listener, for when the app quits. */
export function stop(): void {
  if (waiting) {
    clearInterval(waiting);
    waiting = undefined;
  }
  if (!started) return;
  try {
    uIOhook.stop();
  } catch {
    // quitting anyway
  }
  started = false;
}
