// Key presses as CDP Input.dispatchKeyEvent parameters: "Enter", "a", "Control+Shift+K".

interface KeyDef {
  key: string;
  code: string;
  keyCode: number;
  text?: string;
}

const NAMED: Record<string, KeyDef> = {
  enter: { key: "Enter", code: "Enter", keyCode: 13, text: "\r" },
  tab: { key: "Tab", code: "Tab", keyCode: 9 },
  escape: { key: "Escape", code: "Escape", keyCode: 27 },
  esc: { key: "Escape", code: "Escape", keyCode: 27 },
  backspace: { key: "Backspace", code: "Backspace", keyCode: 8 },
  delete: { key: "Delete", code: "Delete", keyCode: 46 },
  space: { key: " ", code: "Space", keyCode: 32, text: " " },
  arrowup: { key: "ArrowUp", code: "ArrowUp", keyCode: 38 },
  arrowdown: { key: "ArrowDown", code: "ArrowDown", keyCode: 40 },
  arrowleft: { key: "ArrowLeft", code: "ArrowLeft", keyCode: 37 },
  arrowright: { key: "ArrowRight", code: "ArrowRight", keyCode: 39 },
  home: { key: "Home", code: "Home", keyCode: 36 },
  end: { key: "End", code: "End", keyCode: 35 },
  pageup: { key: "PageUp", code: "PageUp", keyCode: 33 },
  pagedown: { key: "PageDown", code: "PageDown", keyCode: 34 },
  insert: { key: "Insert", code: "Insert", keyCode: 45 },
};
for (let i = 1; i <= 12; i++) NAMED[`f${i}`] = { key: `F${i}`, code: `F${i}`, keyCode: 111 + i };

const MODIFIERS: Record<string, { bit: number; def: KeyDef }> = {
  alt: { bit: 1, def: { key: "Alt", code: "AltLeft", keyCode: 18 } },
  option: { bit: 1, def: { key: "Alt", code: "AltLeft", keyCode: 18 } },
  control: { bit: 2, def: { key: "Control", code: "ControlLeft", keyCode: 17 } },
  ctrl: { bit: 2, def: { key: "Control", code: "ControlLeft", keyCode: 17 } },
  meta: { bit: 4, def: { key: "Meta", code: "MetaLeft", keyCode: 91 } },
  cmd: { bit: 4, def: { key: "Meta", code: "MetaLeft", keyCode: 91 } },
  command: { bit: 4, def: { key: "Meta", code: "MetaLeft", keyCode: 91 } },
  shift: { bit: 8, def: { key: "Shift", code: "ShiftLeft", keyCode: 16 } },
};

/** Editing commands macOS needs spelled out (its shortcuts aren't handled by the page). */
const MAC_COMMANDS: Record<string, string> = { a: "selectAll", c: "copy", x: "cut", v: "paste", z: "undo" };

/** The key events for one press of a combination, modifiers first. */
export function keyEvents(combo: string, mac: boolean): Record<string, unknown>[] {
  const parts = combo.split("+").map((p) => p.trim());
  // "Control++" means Control and the plus key.
  if (combo.endsWith("++")) parts.splice(parts.length - 2, 2, "+");
  const mainName = parts.pop() ?? "";
  let modifiers = 0;
  const mods: KeyDef[] = [];
  for (const p of parts) {
    const m = MODIFIERS[p.toLowerCase()];
    if (!m) throw new Error(`Unknown modifier "${p}". Use Control, Shift, Alt or Meta.`);
    modifiers |= m.bit;
    mods.push(m.def);
  }
  const def = keyDef(mainName, (modifiers & 8) !== 0);
  const events: Record<string, unknown>[] = [];
  let held = 0;
  for (const m of mods) {
    held |= MODIFIERS[m.key.toLowerCase()]?.bit ?? 0;
    events.push({ type: "rawKeyDown", key: m.key, code: m.code, windowsVirtualKeyCode: m.keyCode, modifiers: held });
  }
  // Text is typed only without Control or Meta held.
  const text = modifiers & 6 ? undefined : def.text;
  const down: Record<string, unknown> = {
    type: text ? "keyDown" : "rawKeyDown",
    key: def.key,
    code: def.code,
    windowsVirtualKeyCode: def.keyCode,
    modifiers,
  };
  if (text) Object.assign(down, { text, unmodifiedText: text });
  const command = mac && modifiers === 4 ? MAC_COMMANDS[def.key.toLowerCase()] : undefined;
  if (command) down.commands = [command];
  events.push(down);
  events.push({ type: "keyUp", key: def.key, code: def.code, windowsVirtualKeyCode: def.keyCode, modifiers });
  for (const m of mods.reverse()) {
    held &= ~(MODIFIERS[m.key.toLowerCase()]?.bit ?? 0);
    events.push({ type: "keyUp", key: m.key, code: m.code, windowsVirtualKeyCode: m.keyCode, modifiers: held });
  }
  return events;
}

function keyDef(name: string, shift: boolean): KeyDef {
  const named = NAMED[name.toLowerCase()];
  if (named) return named;
  if ([...name].length !== 1) throw new Error(`Unknown key "${name}". Use a single character or a name such as Enter, Tab, Escape, ArrowDown.`);
  const ch = shift ? name.toUpperCase() : name;
  const upper = name.toUpperCase();
  if (/^[A-Z]$/.test(upper)) return { key: ch, code: `Key${upper}`, keyCode: upper.charCodeAt(0), text: ch };
  if (/^[0-9]$/.test(name)) return { key: name, code: `Digit${name}`, keyCode: name.charCodeAt(0), text: name };
  return { key: name, code: "", keyCode: 0, text: name };
}
