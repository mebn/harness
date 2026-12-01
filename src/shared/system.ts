// Wire types of the system service. Types only.

/** Tells the UI which platform features to show. */
export interface SystemInfo {
  /** "windows", "darwin" or "linux". */
  os: string;
  hasWsl: boolean;
  /** Hostname of the machine the app runs on. */
  hostname: string;
}
