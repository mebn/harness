// Package attach stores chat attachments on disk and resolves their URLs for the UI.
import { randomUUID } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { userConfigDir } from "../paths";

/** Where the UI loads attachments from (resolved by resolveAttachment). */
export const URLPrefix = "/attachments/";

/** The largest attachment accepted. */
export const MaxSize = 20 << 20;

/** A saved file. */
export interface Attachment {
  name: string;
  mimeType: string;
  /** Absolute path on disk (host OS). */
  path: string;
  /** URL the UI can load it from. */
  url: string;
  size: number;
}

/** Reports whether the attachment is an image the agents can view natively. */
export function isImage(a: Attachment): boolean {
  switch (a.mimeType) {
    case "image/png":
    case "image/jpeg":
    case "image/gif":
    case "image/webp":
      return true;
  }
  return false;
}

const uuidPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isUUID(s: string): boolean {
  return uuidPattern.test(s);
}

/** Returns <user config dir>/harness/attachments. */
export function defaultDir(): string {
  return path.join(userConfigDir(), "harness", "attachments");
}

/** Keeps attachments in dir/<sessionId>/<uuid><ext>. */
export class Store {
  constructor(public dir: string) {}

  /** Writes data to disk and returns its descriptor. */
  save(sessionId: string, name: string, mimeType: string, data: Uint8Array): Attachment {
    if (data.length === 0) throw new Error("empty attachment");
    if (data.length > MaxSize) throw new Error(`${name} is larger than ${MaxSize >> 20} MB`);
    if (!isUUID(sessionId)) throw new Error("invalid session id");
    name = path.posix.basename(name.replaceAll("\\", "/"));
    if (name === "." || name === "/" || name === "") name = "attachment";
    const ext = path.posix.extname(name).toLowerCase();
    if (!mimeType) mimeType = mimeByExt[ext] ?? "";
    if (!mimeType) mimeType = detectContentType(data);

    const dir = path.join(this.dir, sessionId);
    fs.mkdirSync(dir, { recursive: true, mode: 0o755 });
    const file = randomUUID() + ext;
    const full = path.join(dir, file);
    fs.writeFileSync(full, data, { mode: 0o644 });
    return { name, mimeType, path: full, size: data.length, url: URLPrefix + sessionId + "/" + file };
  }

  /** Deletes all attachments of a session. */
  removeSession(sessionId: string): void {
    if (!isUUID(sessionId)) return;
    fs.rmSync(path.join(this.dir, sessionId), { recursive: true, force: true });
  }

  /**
   * The file behind an attachment URL path (/attachments/<session>/<file>, already
   * URL-decoded), or undefined when it isn't one. Only "<uuid>/<file>" with no traversal and
   * no dotfile is allowed.
   */
  resolve(urlPath: string): string | undefined {
    if (!urlPath.startsWith(URLPrefix)) return undefined;
    const rest = urlPath.slice(URLPrefix.length);
    const clean = path.posix.normalize("/" + rest).replace(/\/+$/, "").slice(1);
    const parts = clean.split("/");
    if (parts.length !== 2 || parts[1] === "" || parts[1].startsWith(".") || parts[1].includes("\\")) return undefined;
    if (!isUUID(parts[0])) return undefined;
    return path.join(this.dir, parts[0], parts[1]);
  }
}

/**
 * The file behind an attachment URL path in the default attachments directory (see
 * Store.resolve), for the main process's protocol handler. Callers should set
 * "Cache-Control: private, max-age=31536000, immutable": attachments never change.
 */
export function resolveAttachment(urlPath: string, dir: string = defaultDir()): string | undefined {
  return new Store(dir).resolve(urlPath);
}

const mimeByExt: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".svg": "image/svg+xml",
  ".bmp": "image/bmp",
  ".ico": "image/x-icon",
  ".avif": "image/avif",
  ".pdf": "application/pdf",
  ".json": "application/json",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".xml": "text/xml; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".csv": "text/csv; charset=utf-8",
  ".zip": "application/zip",
  ".wasm": "application/wasm",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
};

/** Sniffs a few formats from the leading bytes . */
function detectContentType(data: Uint8Array): string {
  const starts = (...b: number[]) => b.every((x, i) => data[i] === x);
  const ascii = (s: string, at = 0) => [...s].every((c, i) => data[at + i] === c.charCodeAt(0));
  if (starts(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return "image/png";
  if (starts(0xff, 0xd8, 0xff)) return "image/jpeg";
  if (ascii("GIF87a") || ascii("GIF89a")) return "image/gif";
  if (ascii("RIFF") && ascii("WEBPVP", 8)) return "image/webp";
  if (ascii("%PDF-")) return "application/pdf";
  // Text unless it holds bytes that never occur in text .
  for (const b of data.subarray(0, 512)) {
    if (b <= 0x08 || b === 0x0b || (b >= 0x0e && b <= 0x1a) || (b >= 0x1c && b <= 0x1f)) return "application/octet-stream";
  }
  return "text/plain; charset=utf-8";
}
