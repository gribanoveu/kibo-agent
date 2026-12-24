import type { AsideTab } from "../types";
import type { MessageKey } from "./ui/i18n";

/**
 * A key and its modifiers. `code` is the physical key (`KeyB`, `Digit1`), not
 * the character: ⌘B has to work on a Russian layout, and Option turns
 * letters into other characters on a Mac. `mod` is ⌘ on a Mac and Ctrl
 * elsewhere; `ctrl` is the Control key everywhere.
 */
export type Combo = { code: string; mod?: boolean; ctrl?: boolean; shift?: boolean; alt?: boolean };

/** A heading in the shortcuts dialog. */
export type ShortcutGroup =
  | "ui.shortcut.group.general"
  | "ui.shortcut.group.panels"
  | "ui.shortcut.group.chat"
  | "ui.shortcut.group.files"
  | "ui.shortcut.group.markdown"
  | "ui.shortcut.group.screens"
  | "ui.shortcut.group.artifacts"
  | "ui.shortcut.group.board"
  | "ui.shortcut.group.board_card"
  | "ui.shortcut.group.mongodb"
  | "ui.shortcut.group.http";
type Shortcut = { label: MessageKey; group: ShortcutGroup; combos: Combo[] };

// Every pane has one: `Record<AsideTab, …>` fails to compile when a pane is added without it.
const PANE_SHORTCUTS: Record<AsideTab, Shortcut> = {
  overview: { label: "ui.pane.overview", group: "ui.shortcut.group.panels", combos: [{ code: "Digit1", mod: true }] },
  changes: { label: "ui.pane.changes", group: "ui.shortcut.group.panels", combos: [{ code: "Digit2", mod: true }] },
  plan: { label: "ui.pane.plan", group: "ui.shortcut.group.panels", combos: [{ code: "Digit3", mod: true }] },
  files: { label: "ui.pane.files", group: "ui.shortcut.group.panels", combos: [{ code: "Digit4", mod: true }] },
  rules: { label: "ui.pane.rules", group: "ui.shortcut.group.panels", combos: [{ code: "Digit5", mod: true }] },
  skills: { label: "ui.pane.skills", group: "ui.shortcut.group.panels", combos: [{ code: "Digit6", mod: true }] },
  mcp: { label: "ui.pane.mcp", group: "ui.shortcut.group.panels", combos: [{ code: "Digit7", mod: true }] },
  hooks: { label: "ui.pane.hooks", group: "ui.shortcut.group.panels", combos: [{ code: "Digit8", mod: true }] },
  // As in VS Code.
  terminal: { label: "ui.pane.terminal", group: "ui.shortcut.group.panels", combos: [{ code: "Backquote", ctrl: true }] },
};

/**
 * Every key the app answers to, in the order the shortcuts dialog lists them.
 * A handler matches against its entry here rather than spelling the key out,
 * so the dialog cannot fall out of step with what the keys do.
 */
export const SHORTCUTS = {
  newChat: { label: "ui.shortcut.newChat", group: "ui.shortcut.group.general", combos: [{ code: "KeyN", mod: true }] },
  sidebar: { label: "ui.shortcut.sidebar", group: "ui.shortcut.group.general", combos: [{ code: "KeyK", mod: true }, { code: "KeyB", mod: true }] },
  settings: { label: "ui.shortcut.settings", group: "ui.shortcut.group.general", combos: [{ code: "Comma", mod: true }] },
  shortcuts: { label: "ui.shortcut.shortcuts", group: "ui.shortcut.group.general", combos: [{ code: "Slash", mod: true }] },
  close: { label: "ui.shortcut.close", group: "ui.shortcut.group.general", combos: [{ code: "Escape" }] },
  accept: { label: "ui.shortcut.accept", group: "ui.shortcut.group.general", combos: [{ code: "Enter" }, { code: "NumpadEnter" }] },
  ideLayout: { label: "ui.shortcut.ideLayout", group: "ui.shortcut.group.general", combos: [{ code: "KeyD", mod: true, shift: true }] },
  ...PANE_SHORTCUTS,
  focusInput: { label: "ui.shortcut.focusInput", group: "ui.shortcut.group.chat", combos: [{ code: "KeyL", mod: true }] },
  convertLayout: { label: "ui.shortcut.convertLayout", group: "ui.shortcut.group.chat", combos: [{ code: "KeyF", mod: true }] },
  undo: { label: "ui.shortcut.undo", group: "ui.shortcut.group.chat", combos: [{ code: "KeyZ", mod: true }] },
  send: { label: "ui.shortcut.send", group: "ui.shortcut.group.chat", combos: [{ code: "Enter" }, { code: "NumpadEnter" }] },
  newLine: { label: "ui.shortcut.newLine", group: "ui.shortcut.group.chat", combos: [{ code: "Enter", shift: true }] },
  queue: { label: "ui.shortcut.queue", group: "ui.shortcut.group.chat", combos: [{ code: "Enter", alt: true }] },
  dictate: { label: "ui.shortcut.dictate", group: "ui.shortcut.group.chat", combos: [{ code: "AltRight", alt: true }] },
  commandNext: { label: "ui.shortcut.commandNext", group: "ui.shortcut.group.chat", combos: [{ code: "ArrowDown" }] },
  commandPrev: { label: "ui.shortcut.commandPrev", group: "ui.shortcut.group.chat", combos: [{ code: "ArrowUp" }] },
  commandComplete: { label: "ui.shortcut.commandComplete", group: "ui.shortcut.group.chat", combos: [{ code: "Tab" }] },
  roleNext: { label: "ui.shortcut.roleNext", group: "ui.shortcut.group.chat", combos: [{ code: "ArrowRight" }] },
  rolePrev: { label: "ui.shortcut.rolePrev", group: "ui.shortcut.group.chat", combos: [{ code: "ArrowLeft" }] },
  closeFile: { label: "ui.shortcut.closeFile", group: "ui.shortcut.group.files", combos: [{ code: "KeyE", mod: true }] },
  // The same key as the shortcuts dialog: in an editor that can be written in, this one wins.
  comment: { label: "ui.shortcut.comment", group: "ui.shortcut.group.files", combos: [{ code: "Slash", mod: true }] },
  nextFile: { label: "ui.shortcut.nextFile", group: "ui.shortcut.group.files", combos: [{ code: "ArrowDown", alt: true }] },
  prevFile: { label: "ui.shortcut.prevFile", group: "ui.shortcut.group.files", combos: [{ code: "ArrowUp", alt: true }] },
  save: { label: "ui.shortcut.save", group: "ui.shortcut.group.files", combos: [{ code: "KeyS", mod: true }] },
  indent: { label: "ui.shortcut.indent", group: "ui.shortcut.group.files", combos: [{ code: "Tab" }] },
  find: { label: "ui.shortcut.find", group: "ui.shortcut.group.files", combos: [{ code: "KeyF", mod: true }] },
  findNext: { label: "ui.shortcut.findNext", group: "ui.shortcut.group.files", combos: [{ code: "KeyG", mod: true }, { code: "F3" }] },
  findPrevious: { label: "ui.shortcut.findPrevious", group: "ui.shortcut.group.files", combos: [{ code: "KeyG", mod: true, shift: true }, { code: "F3", shift: true }] },
  textLarger: { label: "ui.shortcut.textLarger", group: "ui.shortcut.group.markdown", combos: [{ code: "Equal", mod: true }] },
  textSmaller: { label: "ui.shortcut.textSmaller", group: "ui.shortcut.group.markdown", combos: [{ code: "Minus", mod: true }] },
  textReset: { label: "ui.shortcut.textReset", group: "ui.shortcut.group.markdown", combos: [{ code: "Digit0", mod: true }] },
  canvasPan: { label: "ui.proto.canvas.pan", group: "ui.shortcut.group.screens", combos: [{ code: "Space" }] },
  slidePrev: { label: "ui.proto.slide.prev", group: "ui.shortcut.group.artifacts", combos: [{ code: "ArrowLeft" }] },
  slideNext: { label: "ui.proto.slide.next", group: "ui.shortcut.group.artifacts", combos: [{ code: "ArrowRight" }, { code: "Space" }] },
  cardDrag: { label: "ui.shortcut.cardDrag", group: "ui.shortcut.group.board", combos: [{ code: "Space" }, { code: "Enter" }] },
  // Up, down, left, right — the board's keyboard drag takes them in this order.
  cardDragMove: { label: "ui.shortcut.cardDragMove", group: "ui.shortcut.group.board", combos: [{ code: "ArrowUp" }, { code: "ArrowDown" }, { code: "ArrowLeft" }, { code: "ArrowRight" }] },
  tagSuggestNext: { label: "ui.shortcut.tagSuggestNext", group: "ui.shortcut.group.board_card", combos: [{ code: "ArrowDown" }] },
  tagSuggestPrev: { label: "ui.shortcut.tagSuggestPrev", group: "ui.shortcut.group.board_card", combos: [{ code: "ArrowUp" }] },
  cardSave: { label: "ui.shortcut.cardSave", group: "ui.shortcut.group.board", combos: [{ code: "Enter", mod: true }, { code: "NumpadEnter", mod: true }] },
  mongoRun: { label: "ui.shortcut.mongoRun", group: "ui.shortcut.group.mongodb", combos: [{ code: "Enter", mod: true }, { code: "NumpadEnter", mod: true }] },
  mongoSuggestNext: { label: "ui.shortcut.mongoSuggestNext", group: "ui.shortcut.group.mongodb", combos: [{ code: "ArrowDown" }] },
  mongoSuggestPrev: { label: "ui.shortcut.mongoSuggestPrev", group: "ui.shortcut.group.mongodb", combos: [{ code: "ArrowUp" }] },
  mongoSuggestPick: { label: "ui.shortcut.mongoSuggestPick", group: "ui.shortcut.group.mongodb", combos: [{ code: "Tab" }, { code: "Enter" }, { code: "NumpadEnter" }] },
  mongoPairErase: { label: "ui.shortcut.mongoPairErase", group: "ui.shortcut.group.mongodb", combos: [{ code: "Backspace" }] },
  // The API page's: the Send, and the list a `{{` opens.
  httpSend: { label: "ui.shortcut.httpSend", group: "ui.shortcut.group.http", combos: [{ code: "Enter", mod: true }, { code: "NumpadEnter", mod: true }] },
  httpVarNext: { label: "ui.shortcut.httpVarNext", group: "ui.shortcut.group.http", combos: [{ code: "ArrowDown" }] },
  httpVarPrev: { label: "ui.shortcut.httpVarPrev", group: "ui.shortcut.group.http", combos: [{ code: "ArrowUp" }] },
  httpVarPick: { label: "ui.shortcut.httpVarPick", group: "ui.shortcut.group.http", combos: [{ code: "Tab" }, { code: "Enter" }, { code: "NumpadEnter" }] },
} satisfies Record<string, Shortcut>;

export type ShortcutId = keyof typeof SHORTCUTS;

export const IS_MAC = typeof navigator !== "undefined" && navigator.userAgent.includes("Mac");

type KeyState = {
  code: string;
  metaKey: boolean;
  ctrlKey: boolean;
  shiftKey: boolean;
  altKey: boolean;
  /** A DOM event's; a React one carries it on `nativeEvent`. */
  isComposing?: boolean;
  nativeEvent?: { isComposing?: boolean };
};

/** Exact: ⌘⇧S is not ⌘S. */
export const matchesCombo = (e: KeyState, c: Combo, mac = IS_MAC) =>
  e.code === c.code &&
  e.metaKey === (mac && !!c.mod) &&
  e.ctrlKey === (!!c.ctrl || (!mac && !!c.mod)) &&
  e.shiftKey === !!c.shift &&
  e.altKey === !!c.alt;

/**
 * Layers of the window that own the keys while they are up — the first run, a
 * dialog over everything — hold them here. A pane behind the layer still hears
 * the press: its listener is on `window`, and a toggle it made would show its
 * dialog the moment the layer goes.
 */
let held = 0;

/** Holds the window's shortcuts; the returned function lets go again. */
export function holdShortcuts(): () => void {
  held += 1;
  return () => {
    held = Math.max(0, held - 1);
  };
}

/** Whether a layer is holding the window's shortcuts. */
export const shortcutsHeld = () => held > 0;

/**
 * Takes DOM and React keyboard events alike. Nothing matches while an input
 * method is composing: its Enter picks a word, and WebKit reports it as Enter.
 */
export const matches = (e: KeyState, id: ShortcutId, mac = IS_MAC) =>
  !(e.isComposing || e.nativeEvent?.isComposing) && SHORTCUTS[id].combos.some((c) => matchesCombo(e, c, mac));

/** A key held and let go: its `keyup` no longer says the modifier it is. */
export const released = (e: { code: string }, id: ShortcutId) => SHORTCUTS[id].combos.some((c) => c.code === e.code);

const KEY_LABELS: Record<string, string> = {
  Backquote: "`",
  Comma: ",",
  Equal: "+",
  Minus: "−",
  Slash: "/",
  Escape: "Esc",
  ArrowDown: "↓",
  ArrowUp: "↑",
  NumpadEnter: "Keypad Enter",
  Backspace: "⌫",
};

/** The keys to draw, in the platform's order: ⌃⌥⇧⌘ on a Mac, Ctrl+Alt+Shift elsewhere. */
export function comboKeys(c: Combo, mac = IS_MAC): string[] {
  if (c.code === "AltRight") return [mac ? "Right ⌥" : "Right Alt"];
  const key = KEY_LABELS[c.code] ?? c.code.replace(/^(Key|Digit)/, "");
  const ctrl = c.ctrl || (!mac && c.mod);
  const mods = mac
    ? [ctrl && "⌃", c.alt && "⌥", c.shift && "⇧", c.mod && "⌘"]
    : [ctrl && "Ctrl", c.alt && "Alt", c.shift && "Shift"];
  return [...mods.filter((m): m is string => !!m), key];
}

/** One line for a menu row or a tooltip: `⌘1` on a Mac, `Ctrl+1` elsewhere. */
export const shortcutText = (id: ShortcutId, mac = IS_MAC) =>
  comboKeys(SHORTCUTS[id].combos[0], mac).join(mac ? "" : "+");
