import { t, type MessageKey } from "../ui/i18n";
import type { ChatRoleId } from "./plainChat";

// What a chat role is called, and the one line that says what the model does in
// it, in the window's language. The backend sends its own English (`name`,
// `description`) — the source for search and the fallback for a role this build
// has no text for, as `docs/65-interface-language.md` decides for the Catalog.

const ROLE_TEXT: Record<ChatRoleId, { name: MessageKey; description: MessageKey }> = {
  assistant: { name: "ui.role.assistant", description: "ui.role.assistant.detail" },
  kubernetes: { name: "ui.role.kubernetes", description: "ui.role.kubernetes.detail" },
  prototype: { name: "ui.role.prototype", description: "ui.role.prototype.detail" },
  api: { name: "ui.role.api", description: "ui.role.api.detail" },
};

/** The role's name as the menu and the transcript's speaker line show it. */
export function roleName(id: ChatRoleId, fallback: string): string {
  const text = ROLE_TEXT[id] as { name: MessageKey } | undefined;
  return text ? t(text.name) : fallback;
}

/** The one line under the role's name — what the model does in it. */
export function roleDescription(id: ChatRoleId, fallback: string): string {
  const text = ROLE_TEXT[id] as { description: MessageKey } | undefined;
  return text ? t(text.description) : fallback;
}
