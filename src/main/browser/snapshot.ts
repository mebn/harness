// Turns Chromium's accessibility tree into a compact text outline the agent reads, in the style
// of Playwright's ARIA snapshots:
//
//   - heading "Sign in" [level=1]
//   - textbox "Email" [ref=e4]: me@example.com
//   - button "Continue" [ref=e5]
//
// Only elements the agent can act on get a ref. Wrappers without meaning (divs, spans) are
// left out and their contents lifted up, and text is folded into its element, which keeps a
// typical page to a few hundred lines.

/** A node of CDP's Accessibility.getFullAXTree. */
export interface AXNode {
  nodeId: string;
  ignored: boolean;
  role?: { value?: unknown };
  name?: { value?: unknown };
  value?: { value?: unknown };
  properties?: { name: string; value: { value?: unknown } }[];
  childIds?: string[];
  parentId?: string;
  backendDOMNodeId?: number;
}

/** Elements the agent acts on. They get refs. */
const INTERACTIVE = new Set([
  "button", "link", "textbox", "searchbox", "checkbox", "radio", "combobox", "listbox", "option", "menuitem",
  "menuitemcheckbox", "menuitemradio", "tab", "switch", "slider", "spinbutton", "treeitem", "textField",
  "PopUpButton", "ComboBoxGrouping", "ComboBoxMenuButton", "DisclosureTriangle", "colorwell", "date", "dateTime",
  "inputTime", "time",
]);

/** Left out with everything in them. */
const SKIP = new Set(["InlineTextBox", "ListMarker", "LineBreak", "ScrollBar"]);

/** Left out themselves when they have no name; their contents are lifted up. */
const TRANSPARENT = new Set([
  "generic", "none", "presentation", "LabelText", "group", "Section", "Div", "Span", "Pre", "Ruby", "Canvas",
  "LayoutTable", "LayoutTableRow", "LayoutTableCell", "Abbr", "Mark", "emphasis", "strong", "subscript",
  "superscript", "code", "time", "FigureCaption", "Legend", "Iframe", "IframePresentational", "RootWebArea",
  "WebArea", "paragraph", "MenuListPopup",
]);

/** Elements whose value the outline shows after a colon. */
const VALUED = new Set(["textbox", "searchbox", "combobox", "spinbutton", "slider", "textField"]);

const MAX_TEXT = 160;

/** The refs of one page: stable for an element while its document lives, never reused. */
export class Refs {
  private byRef = new Map<string, number>();
  private byNode = new Map<number, string>();
  private next = 1;

  ref(backendId: number): string {
    let r = this.byNode.get(backendId);
    if (!r) {
      r = `e${this.next++}`;
      this.byNode.set(backendId, r);
      this.byRef.set(r, backendId);
    }
    return r;
  }

  node(ref: string): number | undefined {
    return this.byRef.get(ref.trim().replace(/^\[?ref=/, "").replace(/\]$/, ""));
  }

  /** A new document: its nodes are new, so the old refs point nowhere. Numbers carry on. */
  reset() {
    this.byRef.clear();
    this.byNode.clear();
  }
}

export interface SnapshotOptions {
  /** Only this element and what's in it. */
  root?: number;
  /** Only elements with refs (and headings, for orientation), flat. */
  interactive?: boolean;
  /** The page's address, so links can be shown relative to it. */
  url?: string;
}

interface Line {
  depth: number;
  /** Set for plain text; text lines next to each other are joined. */
  text?: string;
  head?: string;
}

/** The outline's lines, unindented by depth already applied. */
export function snapshotLines(nodes: AXNode[], refs: Refs, opts: SnapshotOptions = {}): string[] {
  const byId = new Map(nodes.map((n) => [n.nodeId, n]));
  let root: AXNode | undefined = nodes[0];
  if (opts.root !== undefined) root = nodes.find((n) => n.backendDOMNodeId === opts.root);
  if (!root) return [];
  let origin = "";
  try {
    if (opts.url) origin = new URL(opts.url).origin;
  } catch {}

  const out: Line[] = [];
  const visit = (id: string, depth: number, into: Line[]) => {
    const n = byId.get(id);
    if (!n) return;
    const kids = n.childIds ?? [];
    if (n.ignored) {
      for (const c of kids) visit(c, depth, into);
      return;
    }
    const role = str(n.role?.value);
    if (SKIP.has(role)) return;
    if (role === "StaticText") {
      const t = clean(str(n.name?.value));
      if (t) into.push({ depth, text: t });
      return;
    }
    const name = clean(str(n.name?.value));
    const refable = n.backendDOMNodeId !== undefined && (INTERACTIVE.has(role) || (prop(n, "focusable") === true && !TRANSPARENT.has(role)));
    if (!refable && (TRANSPARENT.has(role) || role === "") && !name) {
      // Paragraphs keep their own line when they hold only text.
      if (role === "paragraph" && kids.length > 0) {
        const inner: Line[] = [];
        for (const c of kids) visit(c, depth + 1, inner);
        if (inner.length > 0 && inner.every((l) => l.text !== undefined)) {
          into.push({ depth, head: `- paragraph: ${clip(inner.map((l) => l.text).join(" "))}` });
          return;
        }
        for (const l of inner) into.push({ ...l, depth: l.depth - 1 });
        return;
      }
      for (const c of kids) visit(c, depth, into);
      return;
    }
    if (role === "image" || role === "img") {
      if (!name) return;
    }

    const inner: Line[] = [];
    for (const c of kids) visit(c, depth + 1, inner);

    let head = `- ${role || "element"}`;
    if (name) head += ` "${clip(name)}"`;
    head += attrs(n, role);
    if (refable) head += ` [ref=${refs.ref(n.backendDOMNodeId as number)}]`;
    const url = str(propRaw(n, "url"));
    if (role === "link" && url) head += ` [url=${shortUrl(url, origin)}]`;

    const value = clean(str(n.value?.value));
    const onlyText = inner.every((l) => l.text !== undefined);
    if (VALUED.has(role)) {
      // A field's own text is its value.
      if (value) head += `: ${clip(value)}`;
      into.push({ depth, head });
      if (!onlyText) into.push(...inner.filter((l) => l.text === undefined));
      return;
    }
    if (onlyText) {
      const text = clip(inner.map((l) => l.text).join(" "));
      if (text && text !== clip(name) && !(name && name.includes(text))) head += `: ${text}`;
      into.push({ depth, head });
      return;
    }
    into.push({ depth, head });
    into.push(...inner);
  };
  // The page itself isn't a line: its title heads the snapshot.
  if (opts.root === undefined) for (const c of root.childIds ?? []) visit(c, 0, out);
  else visit(root.nodeId, 0, out);

  const lines: string[] = [];
  let i = 0;
  while (i < out.length) {
    const l = out[i];
    if (l.text !== undefined) {
      // Neighbouring text at one depth is one line.
      const parts = [l.text];
      while (i + 1 < out.length && out[i + 1].text !== undefined && out[i + 1].depth === l.depth) parts.push(out[++i].text as string);
      if (!opts.interactive) lines.push(`${"  ".repeat(l.depth)}- text: ${clip(parts.join(" "))}`);
    } else if (!opts.interactive) {
      lines.push(`${"  ".repeat(l.depth)}${l.head}`);
    } else if (l.head && (l.head.includes("[ref=") || l.head.startsWith("- heading"))) {
      lines.push(l.head);
    }
    i++;
  }
  return lines;
}

/** The outline as text, cut at a line boundary after maxChars. */
export function joinLines(lines: string[], maxChars: number): string {
  let size = 0;
  for (let i = 0; i < lines.length; i++) {
    size += lines[i].length + 1;
    if (size > maxChars) {
      return (
        lines.slice(0, i).join("\n") +
        `\n… ${lines.length - i} more lines not shown. Use browser_find to search the page, or browser_snapshot with a ref (or interactive: true) for a smaller part.`
      );
    }
  }
  return lines.join("\n");
}

/**
 * What changed between two outlines of one document: lines added (+) and removed (-), or
 * undefined when so much changed that the whole outline says it better.
 */
export function diffLines(before: string[], after: string[]): string | undefined {
  const count = new Map<string, number>();
  for (const l of before) count.set(l, (count.get(l) ?? 0) + 1);
  const added: string[] = [];
  for (const l of after) {
    const c = count.get(l) ?? 0;
    if (c > 0) count.set(l, c - 1);
    else added.push(l);
  }
  const removed: string[] = [];
  const left = new Map(count);
  for (const l of before) {
    const c = left.get(l) ?? 0;
    if (c > 0) {
      left.set(l, c - 1);
      removed.push(l);
    }
  }
  const changed = added.length + removed.length;
  if (changed === 0) return "";
  if (changed > 80 || changed > after.length * 0.5) return undefined;
  const bare = (l: string) => l.trim().replace(/^- /, "");
  return [...removed.map((l) => `- ${bare(l)}`), ...added.map((l) => `+ ${bare(l)}`)].join("\n");
}

function attrs(n: AXNode, role: string): string {
  let s = "";
  const checked = propRaw(n, "checked");
  if (checked === "true" || checked === true) s += " [checked]";
  else if (checked === "mixed") s += " [checked=mixed]";
  const pressed = propRaw(n, "pressed");
  if (pressed === "true" || pressed === true) s += " [pressed]";
  if (prop(n, "selected") === true) s += " [selected]";
  const expanded = propRaw(n, "expanded");
  if (expanded === true) s += " [expanded]";
  else if (expanded === false) s += " [collapsed]";
  const level = propRaw(n, "level");
  if (typeof level === "number" && role === "heading") s += ` [level=${level}]`;
  if (prop(n, "disabled") === true) s += " [disabled]";
  if (prop(n, "readonly") === true && VALUED.has(role)) s += " [readonly]";
  if (prop(n, "required") === true) s += " [required]";
  const invalid = propRaw(n, "invalid");
  if (invalid && invalid !== "false") s += " [invalid]";
  if (prop(n, "focused") === true) s += " [focused]";
  return s;
}

function propRaw(n: AXNode, name: string): unknown {
  return n.properties?.find((p) => p.name === name)?.value?.value;
}

function prop(n: AXNode, name: string): boolean | undefined {
  const v = propRaw(n, name);
  if (v === true || v === "true") return true;
  if (v === false || v === "false") return false;
  return undefined;
}

function str(v: unknown): string {
  return typeof v === "string" ? v : typeof v === "number" ? String(v) : "";
}

function clean(s: string): string {
  return s.replace(/\s+/g, " ").trim();
}

function clip(s: string): string {
  const t = s.replaceAll('"', "'");
  return t.length > MAX_TEXT ? t.slice(0, MAX_TEXT - 1) + "…" : t;
}

function shortUrl(url: string, origin: string): string {
  if (origin && url.startsWith(origin)) return url.slice(origin.length) || "/";
  return url.length > 120 ? url.slice(0, 119) + "…" : url;
}
