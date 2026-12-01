import os from "node:os";
import type { SystemInfo } from "@shared/system";
import { hasWSL } from "../platform";
import type { ChatService } from "./chat";
import type { TerminalService } from "./terminal";

export type { SystemInfo } from "@shared/system";

/** The platform as the UI compares it: "windows", "darwin" or "linux". */
function goos(): string {
  switch (process.platform) {
    case "win32":
      return "windows";
    default:
      return process.platform; // "darwin", "linux", "freebsd", ...
  }
}

/**
 * Describes the machine the app runs on. Native dialogs (like the folder picker) are handled
 * by the desktop window.
 */
export class SystemService {
  Info(): SystemInfo {
    let hostname = "";
    try {
      hostname = os.hostname();
    } catch {
      // unknown
    }
    return { os: goos(), hasWsl: hasWSL(), hostname };
  }
}

/**
 * Reports active agent turns and open terminals. A plain function rather than a method so it
 * isn't exposed to the frontend.
 */
export function activity(c: ChatService, t: TerminalService): { runs: number; terminals: number } {
  return { runs: c.activity(), terminals: t.count() };
}
