import os from "node:os";
import path from "node:path";

/** The OS's per-user config directory. */
export function userConfigDir(): string {
  if (process.platform === "win32") return process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming");
  if (process.platform === "darwin") return path.join(os.homedir(), "Library", "Application Support");
  return process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config");
}

/**
 * Holds the database and the agents' state: the folder of $HARNESS_DB, or
 * <user config dir>/harness. Separate databases are separate instances.
 */
export function dataDir(): string {
  const db = process.env.HARNESS_DB;
  return db ? path.dirname(db) : path.join(userConfigDir(), "harness");
}
