// The built UI is served from harness://app/, so both windows share one origin (and so
// localStorage), and /attachments/<session>/<file> resolves relative to it.
import fs from "node:fs";
import path from "node:path";
import { net, protocol } from "electron";
import { pathToFileURL } from "node:url";
import { resolveAttachment } from "./attach/attach";

export const Scheme = "harness";
export const AppOrigin = `${Scheme}://app`;

/** Call before the app is ready. */
export function registerScheme() {
  protocol.registerSchemesAsPrivileged([
    { scheme: Scheme, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
  ]);
}

/** Call once the app is ready. rendererDir holds the built UI. */
export function serveApp(rendererDir: string) {
  protocol.handle(Scheme, (req) => {
    const url = new URL(req.url);
    let file: string | undefined;
    if (url.pathname.startsWith("/attachments/")) {
      file = resolveAttachment(decodeURIComponent(url.pathname));
    } else {
      const rel = path.normalize(decodeURIComponent(url.pathname)).replace(/^[/\\]+/, "");
      const full = path.join(rendererDir, rel || "index.html");
      if (full.startsWith(rendererDir)) file = fs.existsSync(full) && fs.statSync(full).isFile() ? full : path.join(rendererDir, "index.html");
    }
    if (!file || !fs.existsSync(file)) return new Response("not found", { status: 404 });
    return net.fetch(pathToFileURL(file).toString());
  });
}
