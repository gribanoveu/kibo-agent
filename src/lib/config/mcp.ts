import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { inTauri, requireBackend } from "../ui/backend";

// MCP servers: their configuration, their state and their prompts.

/** Mirrors `domain::agents::mcp::Exposure`: declared to the model, found through `toolSearch`, or not offered. */
export type McpExposure = "direct" | "deferred" | "hidden";

/**
 * Mirrors `domain::agents::mcp::McpToolInfo`: one tool a running server offers. `readOnly` and `destructive`
 * are the server's own word about it — shown, never trusted. `exposure` is the user's entry's.
 */
export type McpToolInfo = {
  name: string;
  description: string;
  title?: string | null;
  readOnly?: boolean;
  destructive?: boolean;
  exposure?: McpExposure;
};

/** Mirrors `domain::agents::mcp::McpServerState`: what the server's process is doing. */
export type McpServerState =
  | { state: "notStarted" }
  | { state: "starting" }
  | { state: "running"; tools: McpToolInfo[]; instructions?: string | null }
  | { state: "exited"; error: string }
  | { state: "failed"; error: string };

/**
 * Mirrors `domain::agents::mcp::McpServerItem`. `command` is the URL for an HTTP server. `error` is why it
 * will not start, when the entry alone says; `warning` is something wrong that does not stop it.
 */
export type McpServerItem = {
  name: string;
  command: string;
  enabled: boolean;
  error: string | null;
  warning: string | null;
  state: McpServerState;
};
/** The file (`text`, for the editor), where it is, and its servers as rows. */
export type McpView = { path: string; text: string; servers: McpServerItem[] };

/**
 * A server started, ended, stopped or listed its tools anew. Pinned on the
 * Rust side in `commands/agents/mcp.rs`.
 */
export const MCP_EVENT = "mcp:changed";

export async function onMcpChanged(handler: () => void): Promise<UnlistenFn> {
  if (!inTauri()) return () => {};
  return listen(MCP_EVENT, () => handler());
}

/** Mirrors `domain::agents::mcp::McpFieldKind`. */
export type McpFieldKind =
  | { type: "text" }
  | { type: "number"; integer: boolean }
  | { type: "boolean" }
  | { type: "choice"; values: string[]; labels: string[] };

/** Mirrors `domain::agents::mcp::McpField`: one field of a server's form. */
export type McpField = {
  name: string;
  label: string;
  description: string | null;
  required: boolean;
  kind: McpFieldKind;
  default: unknown;
};

/** Mirrors `domain::agents::mcp::McpQuestion`: what an MCP server asks the user mid-call. */
export type McpQuestion =
  | { mode: "form"; message: string; fields: McpField[] }
  | { mode: "url"; message: string; url: string };

/** Mirrors `domain::agents::mcp::McpAnswer`. */
export type McpAnswer =
  | { action: "accept"; content?: Record<string, unknown> }
  | { action: "decline" }
  | { action: "cancel" };

/** Answers question `id` of a running turn; refused when its call has already ended. */
export async function answerMcpQuestion(id: string, answer: McpAnswer): Promise<void> {
  requireBackend();
  await invoke("chat_answer_mcp_question", { id, answer });
}

/** Mirrors `commands::agents::mcp::McpPromptItem`: a prompt a running server offers. */
export type McpPromptItem = {
  server: string;
  name: string;
  title: string | null;
  description: string;
  arguments: { name: string; description: string; required: boolean }[];
};

/** The prompts of the servers running for the open folder; none are started to be asked. */
/** The same, once the servers not running yet are started — slow the first time: a server may be downloaded. */
// `folderless` reads and starts the one shared `agent-chats` pool a folderless
// chat's turns use, instead of an open project folder's own.

export async function startMcpPrompts(workspace: string | null, folderless = false): Promise<McpPromptItem[]> {
  requireBackend();
  return invoke<McpPromptItem[]>("mcp_prompts_start", { workspace, folderless });
}

export async function mcpPrompts(workspace: string | null, folderless = false): Promise<McpPromptItem[]> {
  if (!inTauri()) return [];
  return invoke<McpPromptItem[]>("mcp_prompts", { workspace, folderless });
}

/** A server's prompt written with what was typed after its name. */
export async function mcpPromptGet(server: string, name: string, typed: string, workspace: string | null, folderless = false): Promise<string> {
  requireBackend();
  return invoke<string>("mcp_prompt_get", { server, name, typed, workspace, folderless });
}

/** The rows as they stand in `workspace` — each open folder runs servers of its own. */
export async function mcpConfig(workspace: string | null, folderless = false): Promise<McpView> {
  if (!inTauri()) return { path: "", text: "", servers: [] };
  return invoke<McpView>("mcp_config_get", { workspace, folderless });
}

/** Refused, and the file left alone, when the text is not a valid `mcpServers` config. */
export async function saveMcpConfig(text: string, workspace: string | null, folderless = false): Promise<McpView> {
  requireBackend();
  return invoke<McpView>("mcp_config_save", { text, workspace, folderless });
}

/** Starts the server if it is not running, so the tab can show its tools without a turn. */
export async function connectMcpServer(name: string, workspace: string | null, folderless = false): Promise<McpView> {
  requireBackend();
  return invoke<McpView>("mcp_server_connect", { name, workspace, folderless });
}

export async function setMcpServerEnabled(name: string, enabled: boolean, workspace: string | null, folderless = false): Promise<McpView> {
  requireBackend();
  return invoke<McpView>("mcp_server_set_enabled", { name, enabled, workspace, folderless });
}

/** Offers one tool of a server to the model, or hides it; the server keeps running. */
export async function setMcpToolShown(server: string, tool: string, shown: boolean, workspace: string | null, folderless = false): Promise<McpView> {
  requireBackend();
  return invoke<McpView>("mcp_tool_set_shown", { server, tool, shown, workspace, folderless });
}
