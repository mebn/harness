// Wire types of the quick chat's hotkey. Types only.

/** The system-wide shortcut that opens the quick chat. */
export interface HotkeyInfo {
  /** Spec as saved: "mod mod" (double tap), "ctrl+shift+space" (combination) or "off". */
  spec: string;
  /** How it's shown, e.g. "Ctrl Ctrl" or "⌘⇧Space"; empty when off. */
  label: string;
  /** Why it isn't working, if it isn't. */
  error: string;
  /** macOS: the System Settings pane that grants the permission double taps need. */
  settingsUrl: string;
}
