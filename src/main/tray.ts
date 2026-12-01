// Shows Harness in the Windows notification area / macOS menu bar: what it's doing, a way to
// open the window or the quick chat, and a way to quit.
import { app, Menu, nativeImage, Tray } from "electron";
import trayIconPath from "../../resources/tray.png?asset";

const refreshMs = 2000;

export interface TrayHooks {
  openWindow: () => void;
  toggleQuick: () => void;
  /** Running agent turns and open terminals. */
  activity: () => { runs: number; terminals: number };
  /** The quick chat hotkey's label, e.g. "Ctrl Ctrl" ("" when off). */
  hotkeyLabel: () => string;
}

let tray: Tray | undefined; // kept referenced, or it's garbage collected

export function setupTray(hooks: TrayHooks) {
  const dev = !app.isPackaged;
  const icon = nativeImage.createFromPath(trayIconPath).resize({ width: 16, height: 16 });
  tray = new Tray(icon);
  if (process.platform === "win32") {
    // Windows convention: left click opens the app, right click shows the menu.
    tray.on("click", hooks.openWindow);
  }

  let last = "";
  const update = () => {
    const { runs, terminals } = hooks.activity();
    const text = activityText(runs, terminals);
    const label = hooks.hotkeyLabel();
    const quick = label ? `Quick chat  (${label})` : "Quick chat";
    if (text + quick === last) return;
    last = text + quick;
    const items: Electron.MenuItemConstructorOptions[] = [];
    if (dev) items.push({ label: "Development build", enabled: false }, { type: "separator" });
    items.push(
      { label: text, enabled: false },
      { type: "separator" },
      { label: "Open Harness", click: hooks.openWindow },
      { label: quick, click: hooks.toggleQuick },
      { type: "separator" },
      { label: runs > 0 ? `Quit Harness (stops ${plural(runs, "session")})` : "Quit Harness", click: () => app.quit() },
    );
    tray?.setContextMenu(Menu.buildFromTemplate(items));
    tray?.setToolTip(`Harness${dev ? " (dev)" : ""}: ${text}`);
  };
  update();
  setInterval(update, refreshMs);
}

function activityText(runs: number, terminals: number): string {
  let text = runs > 0 ? `${plural(runs, "session")} running` : "No sessions running";
  if (terminals > 0) text += ` · ${plural(terminals, "terminal")}`;
  return text;
}

function plural(n: number, word: string): string {
  return n === 1 ? `1 ${word}` : `${n} ${word}s`;
}
