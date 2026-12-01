// Plan usage limits per provider (e.g. Claude's 5-hour and weekly windows, Copilot's monthly
// premium requests). Types only.

/** One usage limit. */
export interface Window {
  /** "five_hour", "seven_day", "month" */
  id: string;
  /** Short label for the UI: "5h", "Week", "Month". */
  label: string;
  /** Fraction 0..1 of the limit consumed. */
  used: number;
  /** Unix ms; 0 when unknown. */
  resetsAt: number;
  /** No cap (used is meaningless). */
  unlimited: boolean;
  /** Extra info, e.g. "708 credits used". */
  detail: string;
}

/** The latest known usage for a provider. */
export interface Snapshot {
  provider: string;
  windows: Window[];
  /** Unix ms. */
  updatedAt: number;
}
