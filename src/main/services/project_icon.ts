import fs from "node:fs/promises";
import path from "node:path";

/**
 * Where projects commonly keep their icon, best first: app icons (Wails, Electron, Tauri,
 * Flutter), then web favicons and logos.
 */
const iconCandidates = [
  "build/appicon.png",
  "build/icon.png",
  "build/appicon.svg",
  "src-tauri/icons/icon.png",
  "src-tauri/icons/128x128.png",
  "resources/icon.png",
  "assets/icon.png",
  "assets/icon.svg",
  "assets/logo.png",
  "assets/logo.svg",
  "icon.png",
  "icon.svg",
  "logo.png",
  "logo.svg",
  "app/icon.svg",
  "app/icon.png",
  "src/app/icon.svg",
  "src/app/icon.png",
  "public/apple-touch-icon.png",
  "public/favicon.svg",
  "public/favicon.png",
  "public/logo.svg",
  "public/logo.png",
  "public/icon.svg",
  "public/icon.png",
  "public/favicon.ico",
  "frontend/public/favicon.svg",
  "frontend/public/favicon.png",
  "frontend/public/favicon.ico",
  "web/public/favicon.svg",
  "web/public/favicon.ico",
  "static/favicon.svg",
  "static/favicon.png",
  "static/favicon.ico",
  "src/favicon.svg",
  "src/favicon.ico",
  "app/favicon.ico",
  "src/app/favicon.ico",
  "favicon.svg",
  "favicon.png",
  "favicon.ico",
  "web/favicon.png",
  "assets/images/icon.png",
];

/** Keeps huge images (a 4K logo) out of the sidebar. */
const maxIconBytes = 512 << 10;

const iconTypes: Record<string, string> = {
  ".png": "image/png",
  ".svg": "image/svg+xml",
  ".ico": "image/x-icon",
};

function iconType(p: string): string {
  const ext = path.extname(p).toLowerCase();
  return Object.hasOwn(iconTypes, ext) ? iconTypes[ext] : "";
}

/**
 * A picture for a workspace, found in its folder (an app icon, favicon or logo), as a data
 * URL; "" when it has none.
 */
export async function findIcon(dir: string): Promise<string> {
  for (const rel of iconCandidates) {
    const icon = await readIcon(path.join(dir, ...rel.split("/")));
    if (icon !== "") return icon;
  }
  // Not in a usual place: look through the folder for the best-named image.
  for (const p of await searchIcons(dir)) {
    const icon = await readIcon(p);
    if (icon !== "") return icon;
  }
  return "";
}

/** An image file as a data URL, or "" if it is missing, empty or too large. */
async function readIcon(p: string): Promise<string> {
  const mime = iconType(p);
  if (mime === "") return "";
  try {
    const info = await fs.stat(p);
    if (info.isDirectory() || info.size === 0 || info.size > maxIconBytes) return "";
    const data = await fs.readFile(p);
    return "data:" + mime + ";base64," + data.toString("base64");
  } catch {
    return "";
  }
}

// How deep and how much of a folder the search looks at (WSL folders are slow to list).
const iconSearchDepth = 5;
const iconSearchEntries = 4000;

/** Never searched: dependencies, build output, and folders of user content. */
const skipDirs = new Set([
  "node_modules", "vendor", "dist", "out", "target", "bin", "obj",
  "coverage", "__pycache__", "venv", "storage", "uploads", "tmp",
  "temp", "cache", "logs", "test", "tests", "__tests__", "fixtures",
  "testdata", "examples", "docs",
]);

/** Scores what a file's name says about it being the project's icon. */
const iconNames: { word: string; score: number }[] = [
  { word: "appicon", score: 100 },
  { word: "app-icon", score: 100 },
  { word: "favicon", score: 90 },
  { word: "apple-touch-icon", score: 85 },
  { word: "icon", score: 70 },
  { word: "logo", score: 50 },
];

/** Where a project's own icon usually is; images there rank higher. */
const iconDirs: Record<string, number> = {
  public: 10, static: 10, assets: 8, images: 6, img: 6, icons: 8, build: 6, resources: 6, res: 4,
};

/** Lists images in dir whose names suggest an icon, best first. */
async function searchIcons(dir: string): Promise<string[]> {
  const hits: { path: string; score: number }[] = [];
  let seen = 0;
  const walk = async (p: string, depth: number, bonus: number): Promise<void> => {
    let entries;
    try {
      entries = await fs.readdir(p, { withFileTypes: true });
    } catch {
      return;
    }
    entries.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0)); // by name
    for (const e of entries) {
      if (++seen > iconSearchEntries) return;
      const name = e.name.toLowerCase();
      if (e.isDirectory()) {
        if (depth < iconSearchDepth && !name.startsWith(".") && !skipDirs.has(name)) {
          await walk(path.join(p, e.name), depth + 1, bonus + (Object.hasOwn(iconDirs, name) ? iconDirs[name] : 0));
        }
        continue;
      }
      if (iconType(name) === "") continue;
      for (const n of iconNames) {
        if (name.includes(n.word)) {
          // Shallower files and ones in icon-ish folders are likelier to be the project's own.
          hits.push({ path: path.join(p, e.name), score: n.score + bonus - depth * 3 });
          break;
        }
      }
    }
  };
  await walk(dir, 0, 0);
  hits.sort((a, b) => b.score - a.score); // stable
  return hits.map((h) => h.path);
}
