package main

import (
	_ "embed"
	"fmt"
	"runtime"
	"time"

	"github.com/wailsapp/wails/v3/pkg/application"
	"github.com/wailsapp/wails/v3/pkg/events"

	"harness/internal/services"
)

//go:embed appicon.png
var trayIcon []byte

const trayRefresh = 2 * time.Second

// setupTray shows Harness in the Windows notification area / macOS menu bar: what it's doing,
// a way to open the window or the quick chat, and a way to quit. It also starts the quick
// chat's hotkey.
func setupTray(app *application.App, hotkeys *services.HotkeyService, openWindow, toggleQuick func(), activity func() (runs, terminals int)) {
	menu := application.NewMenu()
	if devBuild {
		menu.Add("Development build").SetEnabled(false)
		menu.AddSeparator()
	}
	status := menu.Add("Starting…").SetEnabled(false)
	menu.AddSeparator()
	menu.Add("Open Harness").OnClick(func(*application.Context) { openWindow() })
	quickItem := menu.Add("Quick chat").OnClick(func(*application.Context) { toggleQuick() })
	menu.AddSeparator()
	quit := menu.Add("Quit Harness").OnClick(func(*application.Context) { app.Quit() })

	tray := app.SystemTray.New()
	tray.SetIcon(trayIcon)
	tray.SetMenu(menu)
	if runtime.GOOS == "windows" {
		// Windows convention: left click opens the app, right click shows the menu.
		tray.OnClick(openWindow)
	}

	last := ""
	update := func() {
		runs, terms := activity()
		text := activityText(runs, terms)
		quick := "Quick chat"
		if label := hotkeys.Get().Label; label != "" {
			quick += "  (" + label + ")"
		}
		if text+quick == last {
			return
		}
		last = text + quick
		quickItem.SetLabel(quick)
		status.SetLabel(text)
		if runs > 0 {
			quit.SetLabel(fmt.Sprintf("Quit Harness (stops %s)", plural(runs, "session")))
		} else {
			quit.SetLabel("Quit Harness")
		}
		menu.Update()
		name := "Harness"
		if devBuild {
			name += " (dev)"
		}
		tray.SetTooltip(name + ": " + text)
	}
	// Menus can only change on the main thread, which exists once the app runs. Calling
	// InvokeSync before that crashes the app.
	app.Event.OnApplicationEvent(events.Common.ApplicationStarted, func(*application.ApplicationEvent) {
		services.StartHotkey(hotkeys, app.GlobalShortcut, toggleQuick)
		application.InvokeSync(update)
		go func() {
			for range time.Tick(trayRefresh) {
				application.InvokeSync(update)
			}
		}()
	})
}

func activityText(runs, terms int) string {
	text := "No sessions running"
	if runs > 0 {
		text = plural(runs, "session") + " running"
	}
	if terms > 0 {
		text += " · " + plural(terms, "terminal")
	}
	return text
}

func plural(n int, word string) string {
	if n == 1 {
		return "1 " + word
	}
	return fmt.Sprintf("%d %ss", n, word)
}
