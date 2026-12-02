// The contract between the preload script and the main process. Types and channel names only.

export const IpcCall = "harness:call";
export const IpcEvent = "harness:event";
export const IpcEmit = "harness:emit";
export const IpcWindow = "harness:window";
export const IpcOpenUrl = "harness:open-url";
export const IpcOpenDialog = "harness:open-dialog";

/** A bound-method call's outcome; errors travel as their message. */
export type CallResult = { ok: true; value: unknown } | { ok: false; error: string };

/** An event as listeners receive it. */
export interface HarnessEvent<T = any> {
  name: string;
  data: T;
}

/** Window controls, and the app's theme (which the translucent backdrop's material follows). */
export type WindowAction = "minimise" | "toggle-maximise" | "close" | "theme-light" | "theme-dark" | "theme-system";

export interface OpenDialogOptions {
  title?: string;
  directory?: boolean;
  multiple?: boolean;
  filters?: { name: string; extensions: string[] }[];
}

/** What the preload script exposes on window.harness. */
export interface HarnessBridge {
  platform: string;
  call(service: string, method: string, args: unknown[]): Promise<unknown>;
  on(name: string, cb: (e: HarnessEvent) => void): () => void;
  emit(name: string, data?: unknown): void;
  window(action: WindowAction): void;
  openUrl(url: string): void;
  /** Paths picked, or [] when cancelled. */
  openDialog(options: OpenDialogOptions): Promise<string[]>;
}
