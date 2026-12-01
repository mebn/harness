// Wire types of the file explorer and search. Types only.

/** One item in the file explorer. */
export interface FileEntry {
  name: string;
  /** Relative to the project root, forward slashes. */
  path: string;
  isDir: boolean;
}

/** Tunes a text search. */
export interface SearchOptions {
  caseSensitive: boolean;
  wholeWord: boolean;
  regex: boolean;
}

/** One matching line. start and end mark the match in text, in UTF-16 units (JS string offsets). */
export interface SearchMatch {
  line: number;
  text: string;
  start: number;
  end: number;
}

/** The matches in one file. */
export interface SearchFile {
  path: string;
  matches: SearchMatch[];
}

/** A text search's outcome; truncated means it stopped at the match limit. */
export interface SearchResult {
  files: SearchFile[];
  total: number;
  truncated: boolean;
}
