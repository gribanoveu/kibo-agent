import { invoke } from "@tauri-apps/api/core";
import { inTauri, requireBackend } from "../ui/backend";

// Skills and the open folder's rules, as the Rules and Skills tabs show them.

/**
 * Mirrors `domain::agents::skills::SkillListItem`: one skill folder, the open
 * folder's (`.claude/skills`, `.agents/skills`) or the user's (the app's,
 * `~/.agents/skills`, `~/.claude/skills`). `error` is set when its SKILL.md did
 * not parse. The switch is by name — two rows can share one — and `path` tells
 * rows apart. `shadowedBy` is the folder of the skill used instead of this one.
 */
export type SkillListItem = {
  name: string;
  description: string;
  enabled: boolean;
  error: string | null;
  source: "project" | "user";
  path: string;
  shadowedBy: string | null;
};

/**
 * Mirrors `domain::agents::skills::SkillSourceItem`: a folder skills are read from —
 * `project` (the repository's, `path` its root, empty with no folder open),
 * `app`, `agents`, `claude` — and whether it is read at all.
 */
export type SkillSourceItem = { id: "project" | "app" | "agents" | "claude"; path: string; enabled: boolean };

/** `dir` is where the user's own skills go, so an empty list can say so. */
export type SkillsView = { dir: string; skills: SkillListItem[]; sources: SkillSourceItem[] };

export async function skillsList(workspace: string | null): Promise<SkillsView> {
  if (!inTauri()) return { dir: "", skills: [], sources: [] };
  return invoke<SkillsView>("skills_list", { workspace });
}

/** The markdown a skill's SKILL.md carries after its frontmatter — the sheet over the chat reads it. */
export async function skillRead(path: string, workspace: string | null): Promise<string> {
  requireBackend();
  return invoke<string>("skill_read", { path, workspace });
}

/** A command the user wrote in `.kibo/commands`. Mirrors `domain::chat::slash_commands::CommandFile`. */
export type CommandFile = {
  name: string;
  description: string;
  argumentHint: string | null;
  /** Names for the arguments by position, from `arguments` in the frontmatter. */
  arguments: string[];
  /** The prompt; `expandTemplate` puts what is typed after the name into it. */
  template: string;
  source: "project" | "user";
};

/** The folder's command files and the user's, the folder's first on a shared name. */
export async function commandFilesList(workspace: string | null): Promise<CommandFile[]> {
  if (!inTauri()) return [];
  return invoke<CommandFile[]>("slash_commands_list", { workspace });
}

/**
 * Whether the open folder is trusted with its own skills and `/` commands:
 * `folder` is the one answered (the repository's root), `needed` whether it has
 * any, `trusted` the answer — `null` when never asked.
 */
export type FolderTrust = { folder: string; needed: boolean; trusted: boolean | null };

/** `null` while no folder is open. */
export async function folderTrust(workspace: string | null): Promise<FolderTrust | null> {
  if (!inTauri()) return null;
  return invoke<FolderTrust | null>("folder_trust_get", { workspace });
}

export async function setFolderTrust(workspace: string | null, trusted: boolean): Promise<void> {
  requireBackend();
  return invoke<void>("folder_trust_set", { workspace, trusted });
}

/** A skills folder read or not, for every repository. */
export async function setSkillSourceEnabled(id: SkillSourceItem["id"], enabled: boolean): Promise<void> {
  requireBackend();
  return invoke<void>("skills_set_source_enabled", { id, enabled });
}

/** By name: off in every folder and every repository. */
export async function setSkillEnabled(name: string, enabled: boolean): Promise<void> {
  requireBackend();
  return invoke<void>("skills_set_enabled", { name, enabled });
}

// ---------------------------------------------------------------- project rules

/** An instruction file at the open folder's root. `error` when it cannot be sent; then it has no switch. */
export type RuleListItem = {
  name: string;
  path: string;
  enabled: boolean;
  content: string;
  truncated: boolean;
  error: string | null;
};

export async function rulesList(workspace: string | null): Promise<RuleListItem[]> {
  if (!inTauri()) return [];
  return invoke<RuleListItem[]>("rules_list", { workspace });
}

export async function setRuleEnabled(path: string, enabled: boolean): Promise<void> {
  requireBackend();
  return invoke<void>("rules_set_enabled", { path, enabled });
}
