import type { Snapshot } from "@shared/usage";
import type { Store } from "../store/store";
import { fetchCopilot } from "../usage/copilot";
import { EventUsageUpdated, type Emitter } from "./events";

/** Copilot's quota is fetched from GitHub; don't ask more often than this. */
const copilotRefreshEvery = 2 * 60 * 1000;

function usageKey(provider: string): string {
  return "usage:" + provider;
}

/**
 * UsageService tracks plan usage limits per provider. Claude's arrive with each turn;
 * Copilot's are fetched on demand. Its PascalCase methods are called by the UI over IPC.
 */
export class UsageService {
  private fetching = false;

  constructor(
    private store: Store,
    private emit: Emitter,
  ) {}

  /**
   * Returns the last known usage for a provider (windows is empty if unknown). For Copilot a
   * stale value triggers a background refresh that emits "usage:updated".
   */
  Get(provider: string): Snapshot {
    let snap: Snapshot | undefined;
    try {
      snap = this.store.getJSON<Snapshot>(usageKey(provider));
    } catch {
      snap = undefined;
    }
    snap ??= { provider, windows: [], updatedAt: 0 };
    if (provider === "copilot" && Date.now() - (snap.updatedAt ?? 0) > copilotRefreshEvery) {
      void this.refreshCopilot();
    }
    return snap;
  }

  /** Fetches Copilot's quota and records it; does nothing while a fetch is running. */
  async refreshCopilot(): Promise<void> {
    if (this.fetching) return;
    this.fetching = true;
    try {
      this.record(await fetchCopilot());
    } catch {
      // keep the last known value
    } finally {
      this.fetching = false;
    }
  }

  /** Saves a snapshot and notifies the UI. Not exposed to the frontend. */
  record(snap: Snapshot): void {
    this.store.setJSON(usageKey(snap.provider), snap);
    this.emit(EventUsageUpdated, snap);
  }
}
