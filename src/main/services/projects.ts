import { randomUUID } from "node:crypto";
import path from "node:path";
import type { Project, ProjectTree, Session } from "@shared/store";
import type { Store as AttachStore } from "../attach/attach";
import { envForPath } from "../platform";
import { ModeAsk, ModeFull, type Option, type Registry } from "../provider";
import type { Store } from "../store/store";
import { loadNewChatDefaults } from "./agents";
import type { ChatService } from "./chat";
import { EventTreeChanged } from "./events";
import { locate } from "./location";
import { findIcon } from "./project_icon";

/** Manages the sidebar tree: projects and their sessions. */
export class ProjectService {
  constructor(
    private store: Store,
    private providers: Registry,
    private files: AttachStore,
    /** Told about settings changes and deleted chats (may be undefined). */
    private chat?: ChatService,
  ) {}

  /** Returns all projects with their sessions. Env is always derived from the path. */
  Tree(): ProjectTree[] {
    const tree = this.store.tree();
    for (const t of tree) t.project.env = envForPath(t.project.path);
    return tree;
  }

  AddProject(p: string): Project {
    p = p.trim();
    if (p === "") throw new Error("path is required");
    const proj: Project = {
      id: randomUUID(),
      name: path.basename(path.normalize(p)),
      path: p,
      env: envForPath(p),
      expanded: true,
      runAsAdmin: false,
      createdAt: 0,
    };
    try {
      this.store.insertProject(proj);
    } finally {
      this.changed();
    }
    return proj;
  }

  /** Tells every window the sidebar tree changed. */
  private changed(): void {
    this.chat?.emit(EventTreeChanged, undefined);
  }

  /** Forgets a workspace (its folder on disk is untouched) and its sessions. */
  RemoveProject(id: string): void {
    try {
      for (const n of this.store.tree()) {
        if (n.project.id !== id) continue;
        for (const s of n.sessions) {
          this.chat?.sessionDeleted(s.id);
          try {
            this.files.removeSession(s.id);
          } catch {
            // best effort
          }
        }
      }
    } catch {
      // the delete below still runs
    }
    try {
      this.store.deleteProject(id);
    } finally {
      this.changed();
    }
  }

  private update(id: string, fn: (p: Project) => void): void {
    const proj = this.store.project(id);
    fn(proj);
    this.store.updateProject(proj);
    this.changed();
  }

  RenameProject(id: string, name: string): void {
    this.update(id, (x) => (x.name = name.trim()));
  }

  SetExpanded(id: string, expanded: boolean): void {
    this.update(id, (x) => (x.expanded = expanded));
  }

  /**
   * Chooses whether the workspace's chats and new terminals run as administrator (Windows
   * folders). Chats pick it up when their agent next starts; idle ones restart for it.
   */
  SetRunAsAdmin(id: string, admin: boolean): void {
    this.update(id, (x) => (x.runAsAdmin = admin));
  }

  /** Icon returns a picture for a workspace found in its folder, as a data URL; "" when none. */
  async Icon(projectID: string): Promise<string> {
    const project = this.store.project(projectID);
    return findIcon(project.path);
  }

  /**
   * Starts a new session in the project's folder or one of its worktrees, inheriting
   * settings from the last used session.
   */
  async CreateSession(projectID: string, worktree: string): Promise<Session> {
    await locate(this.store, projectID, worktree);
    const sess: Session = {
      id: randomUUID(),
      projectId: projectID,
      title: "New session",
      provider: "",
      model: "",
      effort: "",
      mode: ModeFull,
      worktree,
      turnProvider: "",
      turnModel: "",
      fast: false,
      fastState: "",
      fastOffReason: "",
      providerSessionId: randomUUID(),
      lastStatus: "",
      started: false,
      contextTokens: 0,
      contextWindow: 0,
      forkFrom: "",
      resumeAt: "",
      lastUuid: "",
      createdAt: 0,
      updatedAt: 0,
    };
    const last = this.store.latestSession();
    if (last) {
      sess.provider = last.provider;
      sess.model = last.model;
      sess.effort = last.effort;
      sess.mode = last.mode;
      sess.fast = last.fast;
    }
    // Defaults chosen in Settings win over the last chat's model; its mode stays.
    const d = loadNewChatDefaults(this.store, this.providers);
    if (d.provider !== "") {
      if (d.provider !== sess.provider) sess.fast = false;
      sess.provider = d.provider;
      sess.model = d.model;
      sess.effort = d.effort;
    }
    const p = this.providers.get(sess.provider);
    if (p && !hasOption(p.info().modes, sess.mode)) sess.mode = ModeAsk;
    if (!p) {
      const info = this.providers.default().info();
      sess.provider = info.id;
      sess.model = info.defaultModel;
      sess.effort = info.defaultEffort;
    }
    try {
      this.store.insertSession(sess);
    } finally {
      this.changed();
    }
    return sess;
  }

  /**
   * Moves a session that hasn't started into a worktree ("" = the project's folder). A
   * started session stays where it began: the CLI resumes sessions per folder.
   */
  async SetSessionWorktree(id: string, worktree: string): Promise<Session> {
    const sess = this.store.session(id);
    if (sess.worktree === worktree) return sess;
    if (sess.started) throw new Error("this chat has started; it keeps running where it began");
    await locate(this.store, sess.projectId, worktree);
    sess.worktree = worktree;
    this.store.updateSession(sess);
    return sess;
  }

  RenameSession(id: string, title: string): void {
    const sess = this.store.session(id);
    sess.title = title.trim();
    this.store.updateSession(sess);
    this.changed();
  }

  DeleteSession(id: string): void {
    this.chat?.sessionDeleted(id);
    try {
      this.files.removeSession(id);
    } catch {
      // best effort
    }
    try {
      this.store.deleteSession(id);
    } finally {
      this.changed();
    }
  }

  /**
   * Changes provider/model/effort/mode for future turns. Switching provider starts a fresh
   * provider-side conversation.
   */
  UpdateSessionSettings(id: string, providerID: string, model: string, effort: string, mode: string, fast: boolean): Session {
    const sess = this.store.session(id);
    const prov = this.providers.get(providerID);
    if (!prov) throw new Error("unknown provider: " + providerID);
    if (sess.provider !== providerID) {
      const info = prov.info();
      sess.provider = providerID;
      sess.providerSessionId = randomUUID();
      sess.started = false;
      if (!hasOption(info.models, model)) model = info.defaultModel;
      if (!hasOption(info.efforts, effort)) effort = info.defaultEffort;
      if (!hasOption(info.modes, mode)) mode = ModeAsk;
    }
    const canFast = prov.info().fast;
    if (fast !== sess.fast || !canFast) {
      // unknown until the next turn reports it
      sess.fastState = "";
      sess.fastOffReason = "";
    }
    sess.model = model;
    sess.effort = effort;
    sess.mode = mode;
    sess.fast = fast && canFast;
    this.store.updateSession(sess);
    this.chat?.settingsChanged(sess);
    return sess;
  }
}

export function hasOption(opts: Option[] | null | undefined, id: string): boolean {
  return (opts ?? []).some((o) => o.id === id);
}
