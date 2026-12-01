import path from "node:path";
import { hasWSL, lookPath } from "../platform/platform";
import { CopilotSessions, openCopilotConn } from "./copilotacp";
import { optEdits, optFull, optManual, optPlan, type Conn, type Info, type OpenRequest, type Provider } from "./provider";

/**
 * Copilot drives the GitHub Copilot CLI as an Agent Client Protocol server (`copilot --acp`):
 * one process per conversation, which asks before using tools.
 */
export class Copilot implements Provider {
  private ids: CopilotSessions;

  /**
   * stateDir holds the map from Harness's session ids to Copilot's ("" keeps it in memory).
   */
  constructor(stateDir = "") {
    this.ids = new CopilotSessions(stateDir !== "" ? path.join(stateDir, "copilot-sessions.json") : "");
  }

  info(): Info {
    return {
      id: "copilot",
      tool: "copilot",
      name: "Copilot",
      account: "",
      accountNo: 0,
      available: lookPath("copilot") !== undefined || hasWSL(),
      models: [
        { id: "auto", label: "Auto" },
        { id: "claude-opus-5.5", label: "Opus 5.5" },
        { id: "claude-sonnet-5.5", label: "Sonnet 5.5" },
        { id: "gpt-6-luna", label: "GPT-6 Luna" },
        { id: "gpt-5.6-sol", label: "GPT-5.6 Sol" },
      ],
      efforts: [
        { id: "low", label: "Low" },
        { id: "medium", label: "Medium" },
        { id: "high", label: "High" },
        { id: "xhigh", label: "Extra high" },
        { id: "max", label: "Max" },
      ],
      // Copilot has nothing that reviews tool use for the user, so no Auto mode.
      modes: [optManual, optEdits, optPlan, optFull],
      defaultModel: "auto",
      defaultEffort: "medium",
      steer: false,
      fast: false,
      interactive: false,
    };
  }

  open(req: OpenRequest, signal?: AbortSignal): Promise<Conn> {
    return openCopilotConn(req, this.ids, signal);
  }
}
