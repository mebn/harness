# Rules

- `README.md` holds only the title and how to run the app. Don't add architecture, notes or
  anything else there; documentation for working on the code goes in this file.
- Don't add personal tooling (launch scripts, shortcuts) to the repo.

# Working from the installed build (Windows)

Harness is developed from inside an installed production build in
`%LOCALAPPDATA%\Programs\Harness` (`harness.exe`, started from the Start menu). It keeps
running in the tray when its window closes. Agents work on this checkout from there, so:

- Never quit, kill or restart the running Harness, and never run `wails3 dev` against the
  default data directory: either ends the agent's own session.
- To try a change, build into this checkout's `bin/` and start a separate instance with its own
  data directory (one instance runs per data directory, so the installed one is untouched):

  ```powershell
  wails3 build
  $env:HARNESS_DB = "$env:TEMP\harness-test\harness.db"; .\bin\harness.exe
  ```

  Stop it afterwards with Quit Harness in its tray icon's menu.

## Updating the installed build

A running executable can't be overwritten on Windows, but it can be renamed. Build, move the
running file aside and copy the new one in:

```powershell
wails3 build
$dir = "$env:LOCALAPPDATA\Programs\Harness"
Get-ChildItem $dir -Filter *.old.exe | Remove-Item -ErrorAction SilentlyContinue  # still running: left for next time
if (Test-Path "$dir\harness.exe") { Move-Item "$dir\harness.exe" "$dir\harness.$([DateTime]::Now.Ticks).old.exe" }
Copy-Item bin\harness.exe $dir
```

Nothing restarts by itself, so this is safe to run from inside the installed Harness. The new
build takes over once the user quits Harness from the tray (which stops running agents) and
opens it again from the Start menu, so they should do that once the agents are done.
