import { execFile } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import type { Snapshot, Window } from "@shared/usage";
import { lookPath } from "../platform";

/**
 * fetchCopilot reads the monthly premium-request quota through the GitHub CLI.
 * It uses the same (undocumented) endpoint as the Copilot editor extensions.
 */
export async function fetchCopilot(signal?: AbortSignal): Promise<Snapshot> {
  const gh = ghPath();
  const timeout = AbortSignal.timeout(15_000);
  const sig = signal ? AbortSignal.any([signal, timeout]) : timeout;
  const out = await new Promise<string>((resolve, reject) => {
    // windowsHide: no console window flashes up.
    execFile(gh, ["api", "/copilot_internal/user"], { signal: sig, windowsHide: true, maxBuffer: 16 << 20 }, (err, stdout) => {
      if (err) reject(new Error(`gh api: ${err.message}`));
      else resolve(stdout);
    });
  });
  return parseCopilot(out, new Date());
}

interface quotaSnapshot {
  unlimited?: boolean;
  percent_remaining?: number;
  entitlement?: number;
  remaining?: number;
  credits_used?: number;
}

export function parseCopilot(data: string | Uint8Array, now: Date): Snapshot {
  const text = typeof data === "string" ? data : Buffer.from(data).toString("utf8");
  const resp = JSON.parse(text) as { quota_reset_date_utc?: string; quota_snapshots?: Record<string, quotaSnapshot> };
  const premium = resp.quota_snapshots?.["premium_interactions"];
  if (!premium) throw new Error("no premium quota in response");
  const unlimited = !!premium.unlimited;
  const w: Window = { id: "month", label: "Month", used: 0, resetsAt: 0, unlimited, detail: "" };
  const reset = parseUTC(resp.quota_reset_date_utc ?? "");
  if (reset !== undefined) w.resetsAt = reset;
  if (unlimited) {
    w.detail = `${fmt0(premium.credits_used ?? 0)} credits used`;
  } else {
    w.used = clamp(1 - (premium.percent_remaining ?? 0) / 100);
    const entitlement = premium.entitlement ?? 0;
    if (entitlement > 0) {
      w.detail = `${fmt0(entitlement - (premium.remaining ?? 0))} of ${fmt0(entitlement)} premium requests`;
    }
  }
  return { provider: "copilot", windows: [w], updatedAt: now.getTime() };
}

/** Parses "2006-01-02 15:04:05" as UTC (unix ms), or undefined. */
function parseUTC(s: string): number | undefined {
  const m = /^(\d{4})-(\d{2})-(\d{2}) (\d{2}):(\d{2}):(\d{2})$/.exec(s);
  if (!m) return undefined;
  const [y, mo, d, h, mi, se] = m.slice(1).map(Number);
  if (mo < 1 || mo > 12 || d < 1 || d > 31 || h > 23 || mi > 59 || se > 59) return undefined;
  return Date.UTC(y, mo - 1, d, h, mi, se);
}

/** Rounded to a whole number. */
function fmt0(f: number): string {
  return f.toFixed(0);
}

/**
 * ghPath finds the GitHub CLI, including the default Windows install location (PATH may be
 * stale right after installing it).
 */
function ghPath(): string {
  const p = lookPath("gh");
  if (p) return p;
  if (process.platform === "win32") {
    const p = path.join(process.env.ProgramFiles ?? "", "GitHub CLI", "gh.exe");
    if (isFile(p)) return p;
  }
  throw new Error("GitHub CLI (gh) not found");
}

function isFile(p: string): boolean {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
}

function clamp(f: number): number {
  return Math.max(0, Math.min(1, f));
}
