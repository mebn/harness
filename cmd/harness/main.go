// harness is the desktop app: it owns the database, agent runs and terminals, shows the main
// window and the quick chat, and keeps running in the tray when its windows close.
package main

import (
	"crypto/sha256"
	"encoding/hex"
	"log"
	"os"
	"path/filepath"
	"runtime"
	"sync"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"

	"harness/internal/attach"
	"harness/internal/provider"
	"harness/internal/services"
	"harness/internal/store"
	"harness/internal/usage"
	"harness/ui"
)

func init() {
	// Registered events get typed payloads in the generated TS bindings.
	application.RegisterEvent[store.Message](services.EventChatMessage)
	application.RegisterEvent[services.ChatStatus](services.EventChatStatus)
	application.RegisterEvent[services.ChatQueue](services.EventChatQueue)
	application.RegisterEvent[store.Session](services.EventSessionUpdated)
	application.RegisterEvent[services.TermData](services.EventTermData)
	application.RegisterEvent[services.TermExit](services.EventTermExit)
	application.RegisterEvent[usage.Snapshot](services.EventUsageUpdated)
}

func main() {
	dbPath, err := store.DefaultPath()
	if err != nil {
		log.Fatal(err)
	}
	// The data directory holds the database and the agents' state; HARNESS_DB moves all of it.
	dir := filepath.Dir(dbPath)
	db, err := store.Open(dbPath)
	if err != nil {
		log.Fatal(err)
	}
	defer db.Close()

	attachDir, err := attach.DefaultDir()
	if err != nil {
		log.Fatal(err)
	}
	files := attach.Store{Dir: attachDir}

	var app *application.App
	emit := services.Emitter(func(name string, data any) { app.Event.Emit(name, data) })
	providers := provider.NewRegistry(provider.Claude{}, provider.NewCopilot(dir), provider.NewCodex(dir))
	usageSvc := services.NewUsageService(db, emit)
	chat := services.NewChatService(db, providers, usageSvc, files, emit)
	terms := services.NewTerminalService(db, emit)
	hotkeys := services.NewHotkeyService(db)
	agents := services.NewAgentService(db, providers, terms, dir)

	var quick *quickWindow

	// The main window. It may be closed while Harness keeps running in the tray, and is
	// opened again from the tray or by launching Harness.
	var mu sync.Mutex
	var window *application.WebviewWindow
	showMain := func() {
		mu.Lock()
		w := window
		if w == nil {
			w = newMainWindow(app)
			window = w
			w.OnWindowEvent(events.Common.WindowClosing, func(*application.WindowEvent) {
				mu.Lock()
				if window == w {
					window = nil
				}
				mu.Unlock()
			})
		}
		mu.Unlock()
		w.Restore()
		w.Show()
		w.Focus()
	}

	opts := application.Options{
		Name:        "Harness",
		Description: "A desktop harness for coding agents",
		Services: []application.Service{
			application.NewService(&services.SystemService{}),
			application.NewService(services.NewProjectService(db, providers, files, chat)),
			application.NewService(chat),
			application.NewService(usageSvc),
			application.NewService(services.NewFileService(db)),
			application.NewService(services.NewGitService(db)),
			application.NewService(terms),
			application.NewService(hotkeys),
			application.NewService(agents),
		},
		Assets: application.AssetOptions{
			Handler:    application.AssetFileServerFS(ui.Assets),
			Middleware: files.Middleware, // serves /attachments/... for image previews
		},
		// Closing the windows leaves Harness running in the tray / menu bar, so sessions and
		// the quick chat's hotkey keep working. Quit from there.
		Windows: application.WindowsOptions{DisableQuitOnLastWindowClosed: true},
		Mac:     application.MacOptions{ApplicationShouldTerminateAfterLastWindowClosed: false},
		// Launching again focuses the open window (one instance per data directory).
		SingleInstance: &application.SingleInstanceOptions{
			UniqueID:               "harness-" + shortHash(dir),
			OnSecondInstanceLaunch: func(application.SecondInstanceData) { showMain() },
		},
	}
	// A custom database (dev, tests) also gets its own WebView profile, so it can run
	// next to the regular app.
	if os.Getenv("HARNESS_DB") != "" {
		opts.Windows.WebviewUserDataPath = filepath.Join(dir, "webview")
	}
	app = application.New(opts)
	quick = newQuickWindow(app)
	app.Event.On(eventQuickOpenChat, func(*application.CustomEvent) {
		quick.Hide()
		showMain()
	})
	setupTray(app, hotkeys, showMain, quick.Toggle, func() (int, int) { return services.Activity(chat, terms) })
	showMain()

	if err := app.Run(); err != nil {
		log.Fatal(err)
	}
}

func newMainWindow(app *application.App) *application.WebviewWindow {
	return app.Window.NewWithOptions(application.WebviewWindowOptions{
		Title:     "Harness",
		Width:     1440,
		Height:    900,
		MinWidth:  900,
		MinHeight: 560,
		// The app draws its own title bar; macOS keeps native traffic lights via HiddenInset.
		Frameless: runtime.GOOS != "darwin",
		// Dragging comes from the page's --wails-draggable regions only. Wails'
		// InvisibleTitleBarHeight is left unset: it drags from every click in the top strip,
		// the traffic lights included, before they see it.
		Mac: application.MacWindow{
			TitleBar: application.MacTitleBarHiddenInset,
		},
		// Solid, matching the light theme's backdrop until the page paints its own.
		BackgroundColour: application.NewRGB(238, 238, 238),
		URL:              "/",
	})
}

func shortHash(s string) string {
	sum := sha256.Sum256([]byte(s))
	return hex.EncodeToString(sum[:6])
}
