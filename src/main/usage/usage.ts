// Package usage models plan usage limits per provider (e.g. Claude's 5-hour and weekly
// windows, Copilot's monthly premium requests). The types live in @shared/usage, since the UI
// sees them.
export type { Snapshot, Window } from "@shared/usage";
