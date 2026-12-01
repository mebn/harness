import type { ForgeBoard, ForgeDetail, ForgeItem, ForgeQuery, ForgeRef, ForgeTodo } from "@shared/forge";

/** The signed-in user an account's token belongs to. */
export interface Me {
  login: string;
  name: string;
  avatarUrl: string;
}

/** What Harness reads from (and does on) GitHub or GitLab, for one account. */
export interface Client {
  me(): Promise<Me>;
  list(q: ForgeQuery): Promise<ForgeItem[]>;
  detail(ref: ForgeRef): Promise<ForgeDetail>;
  boards(repo: string): Promise<ForgeBoard[]>;
  todos(): Promise<ForgeTodo[]>;
  comment(ref: ForgeRef, body: string): Promise<void>;
  /** Closes (open false) or reopens an issue or merge request. */
  setOpen(ref: ForgeRef, open: boolean): Promise<void>;
}

