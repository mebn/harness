import { net } from "electron";

const timeoutMs = 20_000;

/** An API call that failed: its status and the forge's message. */
export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

/**
 * Calls a JSON API through Chromium's network stack (so the system proxy and certificates
 * apply) and returns the parsed body.
 */
export async function request<T>(url: string, headers: Record<string, string>, init: { method?: string; body?: unknown } = {}): Promise<T> {
  const res = await net.fetch(url, {
    method: init.method ?? "GET",
    headers: { ...headers, ...(init.body !== undefined ? { "Content-Type": "application/json" } : {}) },
    body: init.body !== undefined ? JSON.stringify(init.body) : undefined,
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  if (!res.ok) {
    let message = text.slice(0, 300);
    try {
      const data = JSON.parse(text) as { message?: unknown; error?: unknown; error_description?: unknown };
      const m = data.message ?? data.error_description ?? data.error;
      if (m) message = typeof m === "string" ? m : JSON.stringify(m);
    } catch {
      // not JSON: keep the text
    }
    message ||= res.statusText;
    throw new HttpError(res.status, message.startsWith(String(res.status)) ? message : `${res.status} ${message}`);
  }
  return (text ? JSON.parse(text) : null) as T;
}

/** Milliseconds since the epoch of an ISO time; 0 when missing. */
export function ms(iso: string | null | undefined): number {
  const t = iso ? Date.parse(iso) : NaN;
  return Number.isFinite(t) ? t : 0;
}
