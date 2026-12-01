import type { HotkeyInfo } from "@shared/hotkey";
import * as hotkey from "../hotkey";
import type { Store } from "../store/store";

export type { HotkeyInfo } from "@shared/hotkey";

const hotkeyKey = "hotkey";

/** Keys startHotkey's method so it isn't a name the frontend can call. */
const start = Symbol("start");

/**
 * Registers key combinations system-wide; the main process implements it with Electron's
 * globalShortcut. register throws when the combination can't be registered.
 */
export interface Shortcuts {
  register(accelerator: string, callback: () => void): void;
  unregister(accelerator: string): void;
}

/**
 * Owns the quick chat's system-wide shortcut. Harness keeps running in the tray when its
 * windows close, so the shortcut works whenever Harness is running.
 */
export class HotkeyService {
  private spec: string = hotkey.Default;
  private shortcuts?: Shortcuts;
  private open?: () => void;
  /** The combination registered now, if any. */
  private accel = "";
  private err?: Error;

  constructor(private store: Store) {
    try {
      const saved = store.getJSON<string>(hotkeyKey);
      if (typeof saved === "string" && saved !== "") this.spec = saved;
    } catch {
      // keep the default
    }
  }

  /** Starts listening (see startHotkey). */
  [start](shortcuts: Shortcuts, open: () => void): void {
    this.shortcuts = shortcuts;
    this.open = open;
    this.apply();
  }

  /** Returns the shortcut and whether it works. */
  Get(): HotkeyInfo {
    return this.info();
  }

  /**
   * Changes the shortcut: "mod mod", "alt alt", ... for a double tap, "ctrl+shift+space" and
   * the like for a combination, or "off".
   */
  Set(spec: string): HotkeyInfo {
    spec = (spec ?? "").trim().toLowerCase();
    if (spec === "") spec = hotkey.Default;
    hotkey.parse(spec); // throws when malformed
    this.store.setJSON(hotkeyKey, spec);
    this.spec = spec;
    if (this.shortcuts) this.apply();
    return this.info();
  }

  private info(): HotkeyInfo {
    const info: HotkeyInfo = { spec: this.spec, label: "", error: "", settingsUrl: hotkey.SettingsURL };
    try {
      info.label = hotkey.parse(this.spec).label;
    } catch {
      // no label for a broken spec
    }
    let err = this.err;
    if (err === hotkey.ErrPermission && hotkey.active()) err = undefined; // granted since
    if (err) info.error = err.message;
    return info;
  }

  /** Drops the previous shortcut and starts the current one. */
  private apply(): void {
    hotkey.unwatch();
    if (this.accel !== "") {
      try {
        this.shortcuts?.unregister(this.accel);
      } catch {
        // gone already
      }
      this.accel = "";
    }
    this.err = undefined;

    let spec: hotkey.Spec;
    try {
      spec = hotkey.parse(this.spec);
    } catch (e) {
      this.err = e as Error;
      return;
    }
    const open = this.open;
    const fire = () => {
      setImmediate(() => open?.());
    };
    try {
      if (spec.off) {
        // nothing to listen for
      } else if (spec.doubleTap) {
        hotkey.watch(spec.modifier, fire);
      } else {
        this.shortcuts?.register(spec.accelerator, fire);
        this.accel = spec.accelerator;
      }
    } catch (e) {
      this.err = e instanceof Error ? e : new Error(String(e));
    }
    if (this.err) console.error(`hotkey ${JSON.stringify(this.spec)}: ${this.err.message}`);
  }
}

/**
 * Starts listening; open runs on each press. Call once the app runs. A plain function rather
 * than a method so it isn't exposed to the frontend.
 */
export function startHotkey(h: HotkeyService, shortcuts: Shortcuts, open: () => void): void {
  h[start](shortcuts, open);
}
