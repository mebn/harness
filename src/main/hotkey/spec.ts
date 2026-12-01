/** The default hotkey: double-tap ⌘ on macOS, Ctrl elsewhere. */
export const Default = "mod mod";

/** Turns the hotkey off. */
export const Off = "off";

/** A modifier key. */
export enum Modifier {
  /** ⌘ on macOS, the Windows key on Windows. */
  Cmd = 0,
  /** Control. */
  Ctrl = 1,
  /** Option on macOS. */
  Alt = 2,
  Shift = 3,
}

/**
 * A parsed hotkey: a double tap of one modifier, a key combination registered as a global
 * shortcut, or off.
 */
export interface Spec {
  off: boolean;
  doubleTap: boolean;
  /** The tapped modifier, for a double tap. */
  modifier: Modifier;
  /**
   * Electron accelerator syntax (e.g. "Control+Shift+Space"), for a combination. The spec
   * itself is saved as "ctrl+shift+space".
   */
  accelerator: string;
  /** How the hotkey is shown to the user. */
  label: string;
}

const isMac = () => process.platform === "darwin";

const modifierNames: Record<string, Modifier> = {
  cmd: Modifier.Cmd,
  command: Modifier.Cmd,
  "⌘": Modifier.Cmd,
  win: Modifier.Cmd,
  super: Modifier.Cmd,
  meta: Modifier.Cmd,
  ctrl: Modifier.Ctrl,
  control: Modifier.Ctrl,
  "⌃": Modifier.Ctrl,
  alt: Modifier.Alt,
  option: Modifier.Alt,
  opt: Modifier.Alt,
  "⌥": Modifier.Alt,
  shift: Modifier.Shift,
  "⇧": Modifier.Shift,
};

function spec(s: Partial<Spec>): Spec {
  return { off: false, doubleTap: false, modifier: Modifier.Cmd, accelerator: "", label: "", ...s };
}

/**
 * Reads a hotkey such as "mod mod" (double tap), "mod+shift+space" (combination) or "off".
 * "mod" is ⌘ on macOS and Ctrl elsewhere; "" is the default. Throws on a malformed one.
 */
export function parse(s: string): Spec {
  s = s.trim().toLowerCase();
  if (s === "") s = Default;
  if (s === Off) return spec({ off: true });

  // Double tap: the same modifier twice, separated by a space.
  const fields = s.split(/\s+/).filter(Boolean);
  if (fields.length === 2 && !s.includes("+")) {
    const a = modifier(fields[0]);
    const b = modifier(fields[1]);
    if (a === undefined || b === undefined || a !== b) {
      throw new Error(`hotkey ${JSON.stringify(s)}: a double tap is one modifier twice, like "mod mod"`);
    }
    const label = modifierLabel(a);
    return spec({ doubleTap: true, modifier: a, label: label + " " + label });
  }

  // Combination: modifiers and one key joined by "+". Named keys may hold a space ("page up").
  const parts = s.split("+").map((p) => p.split(/\s+/).filter(Boolean).join(" "));
  const key = parts[parts.length - 1];
  if (key === "" || parts.length < 2) {
    throw new Error(`hotkey ${JSON.stringify(s)}: use a double tap like "mod mod" or a combination like "mod+space"`);
  }
  if (modifier(key) !== undefined) {
    throw new Error(`hotkey ${JSON.stringify(s)}: a combination must end with a key, like "mod+space"`);
  }
  const accel: string[] = [];
  const labels: string[] = [];
  for (const p of parts.slice(0, -1)) {
    const m = modifier(p);
    if (m === undefined) throw new Error(`hotkey ${JSON.stringify(s)}: unknown modifier ${JSON.stringify(p)}`);
    accel.push(acceleratorName(m));
    labels.push(modifierLabel(m));
  }
  accel.push(acceleratorKey(key));
  labels.push(keyLabel(key));

  const sep = isMac() ? "" : "+"; // ⌘⇧Space, as macOS menus write it
  return spec({ accelerator: accel.join("+"), label: labels.join(sep) });
}

function modifier(name: string): Modifier | undefined {
  if (name === "mod") return isMac() ? Modifier.Cmd : Modifier.Ctrl;
  return Object.hasOwn(modifierNames, name) ? modifierNames[name] : undefined;
}

/** The modifier in Electron accelerator syntax; Cmd is ⌘ on macOS and the Windows key elsewhere. */
function acceleratorName(m: Modifier): string {
  switch (m) {
    case Modifier.Cmd:
      return isMac() ? "Command" : "Super";
    case Modifier.Ctrl:
      return "Control";
    case Modifier.Alt:
      return "Alt";
    default:
      return "Shift";
  }
}

/** Key names as typed (lower case, words joined by a space) to Electron key codes. */
const electronKeys: Record<string, string> = {
  space: "Space",
  tab: "Tab",
  enter: "Return",
  return: "Return",
  esc: "Escape",
  escape: "Escape",
  backspace: "Backspace",
  delete: "Delete",
  del: "Delete",
  insert: "Insert",
  ins: "Insert",
  home: "Home",
  end: "End",
  "page up": "PageUp",
  pageup: "PageUp",
  pgup: "PageUp",
  "page down": "PageDown",
  pagedown: "PageDown",
  pgdn: "PageDown",
  up: "Up",
  down: "Down",
  left: "Left",
  right: "Right",
  "arrow up": "Up",
  "arrow down": "Down",
  "arrow left": "Left",
  "arrow right": "Right",
  arrowup: "Up",
  arrowdown: "Down",
  arrowleft: "Left",
  arrowright: "Right",
  plus: "Plus",
  "caps lock": "Capslock",
  capslock: "Capslock",
  "num lock": "Numlock",
  numlock: "Numlock",
  "scroll lock": "Scrolllock",
  scrolllock: "Scrolllock",
  "print screen": "PrintScreen",
  printscreen: "PrintScreen",
};

/** A key in Electron accelerator syntax: named keys mapped, F-keys and single characters as is. */
function acceleratorKey(key: string): string {
  if (Object.hasOwn(electronKeys, key)) return electronKeys[key];
  if (/^f([1-9]|1[0-9]|2[0-4])$/.test(key)) return key.toUpperCase();
  if (Array.from(key).length === 1) return key.toUpperCase();
  // Anything else (numpad keys like "num1", media keys) goes through as written, without spaces.
  return key.replaceAll(" ", "");
}

function modifierLabel(m: Modifier): string {
  if (isMac()) return ["⌘", "⌃", "⌥", "⇧"][m];
  return ["Win", "Ctrl", "Alt", "Shift"][m];
}

function keyLabel(key: string): string {
  return key
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => w.slice(0, 1).toUpperCase() + w.slice(1))
    .join(" ");
}
