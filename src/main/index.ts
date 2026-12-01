// Harness: owns the database, agent runs and terminals, shows the main window and the quick
// chat, and keeps running in the tray when its windows close.
import path from "node:path";
import { app, globalShortcut } from "electron";
import { defaultDir as attachmentsDir, Store as Attachments } from "./attach/attach";
import { setupIpc, emit } from "./ipc";
import { dataDir } from "./paths";
import { registerScheme, serveApp } from "./protocol";
import { Claude, Codex, Copilot, Registry } from "./provider";
import { stop as stopHotkeyListener } from "./hotkey";
import { AgentService } from "./services/agents";
import { BrowserService } from "./services/browser";
import { ChatService } from "./services/chat";
import { FileService } from "./services/files";
import { ForgeService } from "./services/forge";
import { GitService } from "./services/git";
import { HotkeyService, startHotkey } from "./services/hotkey";
import { ProjectService } from "./services/projects";
import { activity, SystemService } from "./services/system";
import { TerminalService } from "./services/terminal";
import { UsageService } from "./services/usage";
import { defaultPath, Store } from "./store/store";
import { setupTray } from "./tray";
import { guardWebviews, quickWindow, showMain } from "./windows";

const dir = dataDir();

// Electron's own data (caches, localStorage) lives with the database, so each data directory
// ($HARNESS_DB for dev and tests) is its own instance, with its own single-instance lock.
app.setPath("userData", path.join(dir, "electron"));
registerScheme();
// Scroll areas inside the page (the chat, lists) rubber-band at their ends like the page does.
app.commandLine.appendSwitch("enable-features", "OverscrollEffectOnNonRootScrollers");

if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  // Launching again focuses the open window.
  app.on("second-instance", () => showMain());
  // Closing the windows leaves Harness running in the tray, so sessions and the quick chat's
  // hotkey keep working. Quit from there.
  app.on("window-all-closed", () => {});
  guardWebviews();
  void app.whenReady().then(start);
}

function start() {
  serveApp(path.join(__dirname, "../renderer"));

  const store = new Store(defaultPath());
  const files = new Attachments(attachmentsDir());
  const providers = new Registry(new Claude(), new Copilot(dir), new Codex(dir));
  const usage = new UsageService(store, emit);
  const browser = new BrowserService(store, emit);
  const chat = new ChatService(store, providers, usage, files, emit, browser);
  const terms = new TerminalService(store, emit);
  const hotkeys = new HotkeyService(store);
  const agents = new AgentService(store, providers, terms, dir);

  setupIpc({
    SystemService: new SystemService(),
    ProjectService: new ProjectService(store, providers, files, chat),
    ChatService: chat,
    UsageService: usage,
    FileService: new FileService(store),
    GitService: new GitService(store),
    TerminalService: terms,
    HotkeyService: hotkeys,
    AgentService: agents,
    ForgeService: new ForgeService(store),
    BrowserService: browser,
  });

  const quick = quickWindow();
  const toggleQuick = () => quick.toggle();
  startHotkey(
    hotkeys,
    {
      register(accelerator, cb) {
        if (!globalShortcut.register(accelerator, cb)) throw new Error(`${accelerator} is in use by another app`);
      },
      unregister(accelerator) {
        globalShortcut.unregister(accelerator);
      },
    },
    toggleQuick,
  );
  setupTray({
    openWindow: showMain,
    toggleQuick,
    activity: () => activity(chat, terms),
    hotkeyLabel: () => hotkeys.Get().label,
  });
  showMain();

  // End every conversation and shell on the way out.
  app.on("will-quit", () => {
    globalShortcut.unregisterAll();
    stopHotkeyListener();
    chat.shutdown();
    terms.shutdown();
    browser.shutdown();
    store.close();
  });
}
