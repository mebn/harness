export const maxToolOutput = 64 * 1024;

/** isObject reports whether v is a JSON object (not null or an array). */
export function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** str is v when it's a string, else "". */
export function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

/** summarizeInput picks the most descriptive field of a tool input for display. */
export function summarizeInput(input: Record<string, unknown> | null | undefined): string {
  if (!input) return "";
  for (const key of ["command", "file_path", "path", "pattern", "url", "query", "description", "prompt"]) {
    const v = input[key];
    if (typeof v === "string" && v !== "") return v;
  }
  if (Object.keys(input).length === 0) return "";
  return truncate(JSON.stringify(input), 300);
}

/** flattenContent turns a tool result (string or [{type:text,text}], parsed JSON) into text. */
export function flattenContent(raw: unknown): string {
  if (raw === null || raw === undefined) return "";
  if (typeof raw === "string") return truncate(raw, maxToolOutput);
  if (
    Array.isArray(raw) &&
    raw.every((b) => b === null || (isObject(b) && (b.text === undefined || typeof b.text === "string")))
  ) {
    let sb = "";
    for (const b of raw as (Record<string, unknown> | null)[]) {
      if (b && b.type === "text") sb += str(b.text);
    }
    return truncate(sb, maxToolOutput);
  }
  return truncate(JSON.stringify(raw), maxToolOutput);
}

export function truncate(s: string, n: number): string {
  if (s.length <= n) return s;
  return s.slice(0, n) + "\n…";
}
