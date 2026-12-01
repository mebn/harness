import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { defineConfig } from "electron-vite";
import type { Plugin } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

// In dev the renderer comes from Vite, so Vite also serves /attachments/<session>/<file>
// (in the built app the harness:// protocol does; see src/main/protocol.ts).
function devAttachments(): Plugin {
  const configDir =
    process.platform === "win32"
      ? process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming")
      : process.platform === "darwin"
        ? path.join(os.homedir(), "Library", "Application Support")
        : process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config");
  const dir = path.join(configDir, "harness", "attachments");
  return {
    name: "harness-dev-attachments",
    configureServer(server) {
      server.middlewares.use("/attachments/", (req, res, next) => {
        const rest = decodeURIComponent((req.url ?? "").split("?")[0]).replace(/^\/+/, "");
        const parts = rest.split("/");
        if (parts.length !== 2 || !parts[1] || parts[1].startsWith(".") || parts.some((p) => p.includes(".."))) return next();
        const file = path.join(dir, parts[0], parts[1]);
        if (!fs.existsSync(file)) return next();
        fs.createReadStream(file).pipe(res);
      });
    },
  };
}

export default defineConfig({
  main: {
    resolve: { alias: { "@shared": path.resolve(__dirname, "src/shared") } },
  },
  preload: {
    resolve: { alias: { "@shared": path.resolve(__dirname, "src/shared") } },
  },
  renderer: {
    root: "ui",
    server: { host: "127.0.0.1" },
    resolve: {
      alias: {
        "@shared": path.resolve(__dirname, "src/shared"),
        "@": path.resolve(__dirname, "ui/src"),
      },
    },
    build: {
      chunkSizeWarningLimit: 2000,
      rollupOptions: { input: path.resolve(__dirname, "ui/index.html") },
    },
    plugins: [react(), tailwindcss(), devAttachments()],
  },
});
