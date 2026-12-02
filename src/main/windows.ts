// The main window and the quick chat.
import path from "node:path";
import { app, BrowserWindow, screen, shell } from "electron";
import { AppOrigin } from "./protocol";
import { emit, onEvent } from "./ipc";
import { bringToFront } from "./foreground";

const preload = path.join(__dirname, "../preload/index.js");

/** Where the UI loads from: Vite in dev (electron-vite sets the URL), harness://app otherwise. */
function pageUrl(query = ""): string {
  const dev = process.env.ELECTRON_RENDERER_URL;
  return (dev ? dev.replace(/\/$/, "") + "/" : `${AppOrigin}/index.html`) + query;
}

const webPreferences: Electron.WebPreferences = {
  preload,
  contextIsolation: true,
  nodeIntegration: false,
  sandbox: false,
  webviewTag: false,
};

// ---- main window ----

let mainWindow: BrowserWindow | undefined;

function newMainWindow(): BrowserWindow {
  const mac = process.platform === "darwin";
  const win = new BrowserWindow({
    title: "Harness",
    width: 1440,
    height: 900,
    minWidth: 900,
    minHeight: 560,
    show: false,
    // The app draws its own title bar; macOS keeps native traffic lights.
    frame: mac,
    titleBarStyle: mac ? "hidden" : undefined,
    // Centred on the UI's 36px strip at the top (MAC_TITLE_BAR_HEIGHT); the buttons are 14px tall.
    trafficLightPosition: mac ? { x: 16, y: 11 } : undefined,
    // macOS: the backdrop (sidebar and the gap around the card) is translucent over the
    // sidebar material. Elsewhere solid, matching the light theme's backdrop until the page
    // paints its own.
    vibrancy: mac ? "sidebar" : undefined,
    backgroundColor: mac ? "#00000000" : "#eeeeee",
    // The browser panel shows sites in <webview>s (see guardWebviews).
    webPreferences: { ...webPreferences, webviewTag: true },
  });
  win.once("ready-to-show", () => win.show());
  win.on("closed", () => {
    if (mainWindow === win) mainWindow = undefined;
  });
  openLinksOutside(win);
  void win.loadURL(pageUrl());
  return win;
}

/** Shows the main window, opening it if it was closed (Harness keeps running in the tray). */
export function showMain() {
  if (!mainWindow || mainWindow.isDestroyed()) {
    mainWindow = newMainWindow();
    return;
  }
  if (mainWindow.isMinimized()) mainWindow.restore();
  mainWindow.show();
  mainWindow.focus();
}

// ---- quick chat ----

// The quick chat is a fixed, transparent stage; the cards in it are drawn and animated by the
// frontend (components/quick), so the window itself never resizes. It is larger than the
// cards so their shadows fit.
const quickWidth = 880;
const quickHeight = 780;
/** A quick chat dragged to within this many pixels of the center of its screen snaps there. */
const quickSnap = 40;

/** Sent to the page each time the quick chat is shown. */
const EventQuickShown = "quick:shown";
/** From the page: a native dialog (file picker) opened (true) or closed. Losing focus to it must not hide the window. */
const EventQuickDialog = "quick:dialog";
/** From the page: hide the quick chat (Esc). */
const EventQuickHide = "quick:hide";
/** From the page: open a chat in the main window (the main window's page opens the chat). */
const EventQuickOpenChat = "quick:open-chat";

/**
 * The floating chat the hotkey opens. Created the first time it's shown, then hidden and
 * shown again, so the next press is instant.
 */
class QuickWindow {
  private win: BrowserWindow | undefined;
  private placed = false; // shown once; after that it stays where it was dragged
  private dialogOpen = false;

  constructor() {
    onEvent(EventQuickDialog, (open) => (this.dialogOpen = open === true));
    onEvent(EventQuickHide, () => this.hide());
    onEvent(EventQuickOpenChat, () => {
      this.hide();
      showMain();
    });
  }

  private window(): BrowserWindow {
    if (this.win && !this.win.isDestroyed()) return this.win;
    const mac = process.platform === "darwin";
    const win = new BrowserWindow({
      title: "Harness Quick Chat",
      width: quickWidth,
      height: quickHeight,
      frame: false,
      resizable: false,
      show: false,
      alwaysOnTop: true,
      skipTaskbar: true,
      transparent: true,
      hasShadow: false,
      backgroundColor: "#00000000",
      // A non-activating panel takes keyboard input without stealing focus from the app you
      // were in, the way Spotlight does.
      type: mac ? "panel" : undefined,
      fullscreenable: false,
      webPreferences,
    });
    if (mac) {
      win.setAlwaysOnTop(true, "floating");
      win.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true });
    }
    // Clicking anywhere else hides it, except into a dialog it opened.
    win.on("blur", () => {
      if (!this.dialogOpen) win.hide();
    });
    // A window dragged near the center of its screen snaps there once it comes to rest.
    let timer: NodeJS.Timeout | undefined;
    win.on("move", () => {
      clearTimeout(timer);
      timer = setTimeout(() => snapToCenter(win), 250);
    });
    openLinksOutside(win);
    void win.loadURL(pageUrl("?quick"));
    this.win = win;
    return win;
  }

  /** Shows the quick chat if hidden and hides it otherwise. */
  toggle() {
    if (this.win && !this.win.isDestroyed() && this.win.isVisible()) this.hide();
    else this.show();
  }

  /**
   * Brings the quick chat up with its input focused. The first time, and whenever the cursor
   * is on another screen, it is centered on the cursor's screen.
   */
  show() {
    const win = this.window();
    const recenter = !this.placed;
    this.placed = true;
    placeOnCursorScreen(win, recenter);
    win.show();
    win.focus();
    bringToFront(win);
    emit(EventQuickShown);
  }

  /** Hides the quick chat. Its chat keeps running. */
  hide() {
    if (this.win && !this.win.isDestroyed()) this.win.hide();
  }
}

let quick: QuickWindow | undefined;

export function quickWindow(): QuickWindow {
  return (quick ??= new QuickWindow());
}

function placeOnCursorScreen(win: BrowserWindow, recenter: boolean) {
  const display = screen.getDisplayNearestPoint(screen.getCursorScreenPoint());
  const current = screen.getDisplayMatching(win.getBounds());
  if (!recenter && current.id === display.id) return;
  const area = display.workArea;
  win.setBounds({
    x: Math.round(area.x + (area.width - quickWidth) / 2),
    y: Math.round(area.y + (area.height - quickHeight) / 2),
    width: quickWidth,
    height: quickHeight,
  });
}

function snapToCenter(win: BrowserWindow) {
  if (win.isDestroyed()) return;
  const b = win.getBounds();
  const area = screen.getDisplayMatching(b).workArea;
  const cx = Math.round(area.x + (area.width - b.width) / 2);
  const cy = Math.round(area.y + (area.height - b.height) / 2);
  if ((b.x !== cx || b.y !== cy) && Math.abs(b.x - cx) <= quickSnap && Math.abs(b.y - cy) <= quickSnap) {
    win.setPosition(cx, cy);
  }
}

/** Links that would open a new window go to the system browser instead. */
function openLinksOutside(win: BrowserWindow) {
  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:/i.test(url)) void shell.openExternal(url);
    return { action: "deny" };
  });
}

/**
 * The browser panel's <webview>s show web pages only, with none of the app's powers: no
 * preload, no Node, sandboxed. Links that open a new window load in the same view.
 */
const WEB_PAGE = /^(https?:|about:blank$)/i;

export function guardWebviews() {
  app.on("web-contents-created", (_e, contents) => {
    contents.on("will-attach-webview", (event, prefs, params) => {
      delete prefs.preload;
      prefs.nodeIntegration = false;
      prefs.nodeIntegrationInSubFrames = false;
      prefs.contextIsolation = true;
      prefs.sandbox = true;
      // Agents keep working in a tab that isn't showing.
      prefs.backgroundThrottling = false;
      if (!WEB_PAGE.test(params.src)) event.preventDefault();
    });
    if (contents.getType() !== "webview") return;
    contents.on("will-navigate", (e, url) => {
      if (!WEB_PAGE.test(url)) e.preventDefault();
    });
    contents.setWindowOpenHandler(({ url }) => {
      if (/^https?:/i.test(url)) void contents.loadURL(url);
      return { action: "deny" };
    });
  });
}
