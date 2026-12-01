import path from "node:path";
import { hasWSL, lookPath } from "../platform/platform";
import { openCodexConn } from "./codexconn";
import { CopilotSessions } from "./copilotacp";
import { allModes, type Conn, type Info, type OpenRequest, type Provider } from "./provider";

/**
 * Codex drives the OpenAI Codex CLI as an app server (`codex app-server`, JSON-RPC over
 * stdio, the protocol of Codex's IDE extensions): one process per conversation, which asks
 * before running commands or changing files outside what the permission mode allows.
 */
export class Codex implements Provider {
  private ids: CopilotSessions;

  /**
   * stateDir holds the map from Harness's session ids to Codex's thread ids ("" keeps it in
   * memory).
   */
  constructor(stateDir = "") {
    this.ids = new CopilotSessions(stateDir !== "" ? path.join(stateDir, "codex-sessions.json") : "");
  }

  info(): Info {
    return {
      id: "codex",
      tool: "codex",
      name: "Codex",
      account: "",
      accountNo: 0,
      available: lookPath("codex") !== undefined || hasWSL(),
      models: [
        { id: "gpt-5.6-terra", label: "GPT-5.6 Terra" },
        { id: "gpt-5.6-luna", label: "GPT-5.6 Luna" },
      ],
      efforts: [
        { id: "low", label: "Low" },
        { id: "medium", label: "Medium" },
        { id: "high", label: "High" },
        { id: "xhigh", label: "Extra high" },
        { id: "max", label: "Max" },
      ],
      modes: allModes,
      defaultModel: "gpt-5.6-terra",
      defaultEffort: "medium",
      steer: true,
      fast: false,
      interactive: false,
    };
  }

  open(req: OpenRequest, signal?: AbortSignal): Promise<Conn> {
    return openCodexConn(req, this.ids, signal);
  }
}
