import { useEffect, useRef, useState, type ReactNode } from "react";
import { SendHorizontal, Square, ShieldCheck, ShieldOff, Hand, Bot, BookOpen, CornerDownRight, X } from "lucide-react";
import { AttachImagesButton } from "./AttachImagesButton";
import { ComposerSettings } from "./ComposerSettings";
import { Dropdown } from "../../ui/Dropdown";
import { ContextMeter } from "../ContextMeter";
import { IndexBadge } from "../../workspace/folder/IndexBadge";
import { SlashMenu } from "./SlashMenu";
import { commandFor, pendingHint, suggestCommands, typingCommandName, type SlashCommand } from "../../../lib/chat/slashCommands";
import { matches, shortcutText } from "../../../lib/shortcuts";
import type { ApprovalMode, ChatUsage, ContextUsage, ConversationMode } from "../../../lib/chat/chat";
import { CONVERSATION_MODES } from "../../../lib/chat/chat";
import { boxTakesPictures, type ImagePart } from "../../../lib/chat/images";
import type { IndexState } from "../../../lib/workspace/indexStatus";
import type { ModelChoice } from "../../../hooks/settings/useLlmSettings";
import { useAttachments } from "../../../hooks/chat/useAttachments";
import { t, useT } from "../../../lib/ui/i18n";
import { useDictation } from "../../../hooks/chat/useDictation";
import { useArrival } from "../../../hooks/chat/useArrival";
import { useChatDraft } from "../../../hooks/chat/useChatDraft";
import { DictateButton } from "./DictateButton";
import { DictationLine } from "./VoiceWave";
import { ImageThumbs } from "../cards/ImageThumbs";
import { ErrorNote } from "../../ui/ErrorNote";
import { LayoutCorrectionHint } from "./LayoutCorrectionHint";
import { useLayoutCorrection } from "../../../hooks/chat/useLayoutCorrection";
import "./Composer.css";

/** Drafts already put into a box. A chat keeps the draft it was given — a
    branch's, a rewind's — and opening it again hands the same one over; it
    must not land a second time over what was typed or attached since. */
const arrivedDrafts = new WeakSet<object>();

type Props = {
  /** Drawn under the box — the folder the message will be worked on. */
  tab?: ReactNode;
  /** Under that line — what a new chat offers to start with; gone once it has. */
  below?: ReactNode;
  /** The open folder's index, said in the settings panel; `null` until anything is known about it. */
  index?: IndexState | null;
  /** Sends the box, with the pictures attached to it. While a turn is running
      the same box steers it instead, and the pictures go with the note. */
  onSend: (text: string, images: ImagePart[]) => void;
  /** Whether the model turns go to is set to see pictures; off, a pasted one
      is refused with a word on where to change that. */
  imagesEnabled?: boolean;
  /** Holds the box until the running turn ends, to be sent as the next message.
      The pictures attached to it are held with it. */
  onQueue?: (text: string, images: ImagePart[]) => void;
  /** What is waiting for the turn to end; a row taken out goes back to the box. */
  queued?: { id: number; text: string; images?: ImagePart[] }[];
  queueRef?: (list: HTMLUListElement | null) => void;
  onUnqueue?: (id: number) => void;
  onStop: () => void;
  running: boolean;
  /** A pass is folding this chat's history into a summary: neither Enter nor
      the button sends, and what is typed stays in the box until it ends. */
  blocked?: boolean;
  /** A chat under way keeps the two-row layout from the start — the text a row
      of its own at full width, the buttons a row under it — rather than waiting
      for the text to wrap to a second line. A new chat's box stays one row. */
  stacked?: boolean;
  /** Both settings live above this component: the backend has to be told, and
      a component does not call commands. */
  conversation: ConversationMode;
  onConversation: (mode: ConversationMode) => void;
  /** Which of Ask, Auto and Full access the turns from now on run in. */
  approvalMode: ApprovalMode;
  onApprovalMode: (mode: ApprovalMode) => void;
  /** Whether a folder is open: Full access is about what is in one. */
  folderOpen: boolean;
  /** Text put into the box from outside — a branch hands back its message.
      Replaces what was typed; `seq` makes the same text twice land twice, and
      `images` come back with a note taken out of a running turn. */
  draft?: { text: string; seq: number; images?: ImagePart[] } | null;
  /** Text added after what is typed — a selection from the terminal. */
  quote?: { text: string; seq: number; images?: ImagePart[] } | null;
  /** Every configured `provider/model`, the one turns go to now, and its thinking level. */
  models: { choices: ModelChoice[]; current: ModelChoice | null; effort?: string | null };
  onModel: (choice: ModelChoice) => void;
  /** `null` is the model's default — nothing sent. */
  onEffort: (effort: string | null) => void;
  /** Asks the providers what they serve; called when the model menu opens. */
  onLoadModels: () => void;
  /** What the next request will cost, as the backend's own estimate — the one
      that decides when a conversation is folded. */
  context: ContextUsage | null;
  usage: ChatUsage | null;
  onCompact: () => void;
  /** What `/name` in the box runs instead of sending it; offered in a menu as it is typed. */
  commands?: SlashCommand[];
  /** Called as the `/` menu opens — for commands read from files, which change outside the app. */
  onCommandsOpen?: () => void;
  /** Said at the end of the `/` menu while more commands are on their way; keeps it open meanwhile. */
  pendingCommands?: string;
  /** Each change puts the cursor in the box. */
  focus?: number;
  /** What the empty box says instead of its own line — a start screen asks
      differently from a conversation under way. */
  placeholder?: string;
  /** Where this chat's unsent message is kept: the box belongs to a chat, not
      to the window, so it comes back to the one it was typed in. */
  draftKey: string;
  /** Which chat the box belongs to, as a name that changes when the chat does
      — the window's session key. A press is bound to the box it was made in: the
      draft key alone cannot tell two unsaved chats apart, nor a return to the
      chat the message was typed in. Left out, the draft key stands in. */
  owner?: string;
  /** Whether Voice input is on: its button, its key. */
  dictate?: boolean;
  /** Whether the wrong-layout hint is on. Corrections are never automatic. */
  layoutCorrection?: boolean;
  /** Whether Fix also selects the corrected prose's dominant system layout. */
  switchLayoutAfterFix?: boolean;
  onLayoutCorrectionError?: (message: string) => void;
};

export function Composer({
  tab,
  below,
  index = null,
  onSend,
  imagesEnabled = false,
  onQueue,
  queued = [],
  queueRef,
  onUnqueue,
  onStop,
  running,
  blocked = false,
  stacked = false,
  conversation,
  onConversation,
  approvalMode,
  onApprovalMode,
  folderOpen,
  draft = null,
  quote = null,
  models,
  onModel,
  onEffort,
  onLoadModels,
  context,
  usage,
  onCompact,
  commands = [],
  onCommandsOpen,
  pendingCommands,
  focus = 0,
  placeholder,
  draftKey,
  owner = draftKey,
  dictate = false,
  layoutCorrection = false,
  switchLayoutAfterFix = false,
  onLayoutCorrectionError,
}: Props) {
  const [text, setText, take] = useChatDraft(draftKey);
  /** The queued row shown whole; the rest are a line each. */
  const [openRow, setOpenRow] = useState<number | null>(null);
  /** The box generation whose Enter is waiting for a picture to be read: a second
      Enter on the same box is the same message, not a copy of it, and another chat's
      Enter does not wait for this one's picture. */
  const waiting = useRef<number | null>(null);
  /** How many times the box has changed hands — another chat, another draft. A
      message is pressed in one box: it goes out only while that box is still the one
      on screen, even if the same chat came back in between. */
  const hand = useRef(0);
  const hands = useRef({ owner, draftKey });
  if (hands.current.owner !== owner || hands.current.draftKey !== draftKey) {
    hands.current = { owner, draftKey };
    hand.current += 1;
  }
  /** The text as the box shows it now: what is sent is what the box held at the press. */
  const typedNow = useRef(text);
  typedNow.current = text;
  /** `blocked` as of the latest render: a message already being assembled must
      not go out under a pass that began while it waited for a picture. */
  const folding = useRef(blocked);
  folding.current = blocked;
  const attachments = useAttachments(boxTakesPictures(imagesEnabled), draftKey);
  const area = useRef<HTMLTextAreaElement>(null);
  const box = useRef<HTMLElement>(null);
  /** How long the text was when the box's height was last measured for it. */
  const grownAt = useRef(0);
  /** More than one line: the text takes a row of its own at the box's full
      width, the buttons a row under it. The ref is what `grow` reads — it is
      called from rAF callbacks and observers that outlive a render. */
  const [tall, setTall] = useState(false);
  const tallNow = useRef(false);
  const dictation = useDictation({ on: dictate, draftKey, text, setText, area, onChange: () => requestAnimationFrame(() => grow()) });
  const correction = useLayoutCorrection({
    on: layoutCorrection && !dictation.active,
    text,
    setText,
    area,
    draftKey,
    switchLayout: switchLayoutAfterFix,
    onError: onLayoutCorrectionError,
  });
  // The menu follows the text: shown while a name is being typed, until
  // Escape or a click elsewhere — and back with the next keystroke. What is
  // *typed*, not what the box holds: a draft restored as a chat opens is not
  // being typed, so its menu waits. `typedIn` is the chat whose text in the box
  // was typed here.
  const [typedIn, setTypedIn] = useState<string | null>(null);
  const [active, setActive] = useState(0);
  const offered = typedIn === draftKey && !dictation.active ? suggestCommands(commands, text) : [];
  // Open while more commands are coming, even if none typed so far matches
  // yet: the prompt being typed may be one of them.
  const menuOpen = offered.length > 0 || (!!pendingCommands && typedIn === draftKey && !dictation.active && typingCommandName(text));
  const at = Math.min(active, Math.max(offered.length - 1, 0));
  const hint = pendingHint(commands, text);

  useEffect(() => {
    if (!menuOpen) return;
    onCommandsOpen?.();
    const onDown = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) setTypedIn(null);
    };
    document.addEventListener("pointerdown", onDown);
    return () => document.removeEventListener("pointerdown", onDown);
  }, [menuOpen]);

  const grow = (remeasure = false) => {
    const el = area.current;
    if (!el) return;
    // The cap is the stylesheet's — a narrow column gets a taller box — not a
    // number kept in step with it here.
    const style = getComputedStyle(el);
    const cap = parseFloat(style.maxHeight) || 120;
    // Measured the usual way — collapsed to "auto", then the content's own
    // height — the box takes the thread above it along for that layout pass:
    // the thread grows, one read at its end is clamped there, and the scroll
    // read that follows is re-stuck as if the user had scrolled — the answer's
    // tail popping out of view and back with every letter typed. Text that only
    // got longer cannot need less room, so a keystroke is measured in place;
    // deleting, and a column that changed width, measure from the top as before.
    if (remeasure || el.value.length < grownAt.current) el.style.height = "auto";
    grownAt.current = el.value.length;
    el.style.height = `${Math.min(el.scrollHeight, cap)}px`;
    // A line's height is a fraction: under the cap the rounding would draw a scrollbar.
    el.style.overflowY = el.scrollHeight > cap ? "auto" : "hidden";
    // More than one line: the text takes the box's whole width and the buttons
    // a row under it (`.tall`), so a long message is read at that width rather
    // than in a column beside the buttons. Back beside them only when it fits
    // one line there too: at the full width it may fit while beside them it
    // wraps, and the switch would flip with every measure.
    const oneLine = (parseFloat(style.lineHeight) || 22) + 12; // 5px padding ×2, a fraction of slack
    const bar = el.closest(".composer-bar");
    if (el.scrollHeight > oneLine) {
      tallNow.current = true;
      setTall(true);
    } else if (tallNow.current && bar) {
      // What the buttons take beside the text: their own widths plus the gaps,
      // not the difference from a full row — in a narrow column the text already
      // has the row to itself, and that difference would be the margin alone.
      const wrap = el.parentElement!;
      const gap = parseFloat(getComputedStyle(bar).columnGap) || 6;
      let beside = gap * (bar.children.length - 1);
      for (const child of Array.from(bar.children)) {
        if (child !== wrap) beside += (child as HTMLElement).offsetWidth;
      }
      // In one row the text block keeps off the box's edge only when nothing
      // is before it (no attach button); that margin is part of what the text
      // loses beside the buttons, so the probe must give it up too.
      const margin = bar.firstElementChild === wrap ? parseFloat(getComputedStyle(wrap).marginLeft) || 0 : 0;
      const width = el.style.width;
      el.style.width = `${bar.clientWidth - beside - margin}px`;
      const fits = el.scrollHeight <= oneLine;
      el.style.width = width;
      if (fits) {
        tallNow.current = false;
        setTall(false);
      }
    }
  };

  // Another chat's draft was put in the box during the render, so the box has
  // to be made to fit it — the textarea grew for the text it had before.
  useEffect(() => {
    setActive(0);
    requestAnimationFrame(() => grow());
  }, [draftKey]);

  // The column's width moves with the layout — IDE layout narrows the chat: a
  // line that wrapped stays two lines tall, one that fits again keeps its spare
  // line, until the next keystroke. The width itself is what re-grows the box.
  useEffect(() => {
    const el = area.current;
    if (!el) return;
    let width = el.clientWidth;
    const sized = new ResizeObserver(() => {
      if (el.clientWidth === width) return;
      width = el.clientWidth;
      // A wrapped line may fit now, and a freed one may not: measured anew.
      grow(true);
    });
    sized.observe(el);
    return () => sized.disconnect();
  }, []);

  useArrival(draft, (draft) => {
    if (arrivedDrafts.has(draft)) return;
    arrivedDrafts.add(draft);
    setText(draft.text);
    // A draft replaces what was typed, pictures included — a picture left in
    // the box would otherwise ride along with the returned message.
    attachments.restore(draft.images ?? [], true);
    area.current?.focus();
    requestAnimationFrame(() => grow());
  });

  useEffect(() => {
    if (focus) area.current?.focus();
  }, [focus]);

  useArrival(quote, (quote) => {
    // A note taken back with only its picture has nothing to add to the text.
    const said = quote.text;
    if (said) setText((typed) => (typed.trim() ? `${typed.trimEnd()}\n\n${said}` : said));
    attachments.restore(quote.images ?? []);
    area.current?.focus();
    requestAnimationFrame(() => grow());
  });

  const clear = () => {
    take();
    requestAnimationFrame(() => grow());
  };

  // A command that cannot run now stays in the box, its menu row saying why.
  const run = (command: SlashCommand, args = "") => {
    // A pass folding the history takes the commands too: `/fork` reads and
    // writes the chat the fold is rewriting.
    if (command.unavailable || blocked) return;
    command.run(args);
    clear();
  };

  /** What a press takes out of the box once its pictures are read: the slots that were
      in the box at the press, or `null` when nothing is to go out — a pass folding the
      history began in the wait, or the box changed hands and the message stays where it
      was typed, in that chat's draft. */
  const takePressed = (mine: number, slots: readonly number[]) => {
    if (folding.current || hand.current !== mine) return null;
    return attachments.take(slots);
  };

  const send = async () => {
    // What is said goes in the box first; Stop, then Send, as with anything typed.
    // A pass folding the history takes the box for as long as it runs: refused
    // before anything is taken out of it, so what was typed stays there.
    if (dictation.active || blocked) return;
    const typed = commandFor(commands, text);
    if (typed) return run(typed.command, typed.args);
    const mine = hand.current;
    if (waiting.current === mine) return;
    if (!text.trim() && attachments.images.length === 0 && attachments.preparing === 0) return;
    // What is said is what was in the box at the keystroke. A picture still
    // being read is part of it: the box waits for the picture rather than
    // sending the words alone and leaving it to ride with the next message.
    const message = text;
    waiting.current = mine;
    try {
      const claim = attachments.claim();
      if (attachments.preparing > 0) await claim.done;
      const pictures = takePressed(mine, claim.slots);
      if (!pictures) return;
      if (!message.trim() && pictures.length === 0) return;
      onSend(message, pictures);
      // What was typed after the press is not what was sent: the box keeps it.
      if (typedNow.current === message) clear();
    } finally {
      if (waiting.current === mine) waiting.current = null;
    }
  };

  // A `/` command is not queued: it runs now, as with Enter — the queue holds
  // text for the model, and a command's expansion belongs to the moment it runs.
  const queue = async () => {
    if (dictation.active) return;
    if (!running || !onQueue || commandFor(commands, text)) return send();
    const mine = hand.current;
    if (waiting.current === mine) return;
    if (!text.trim() && attachments.images.length === 0 && attachments.preparing === 0) return;
    // A held message takes its pictures too — a picture still being read is
    // waited for, never left in the box to ride with the next message.
    const message = text;
    waiting.current = mine;
    try {
      const claim = attachments.claim();
      if (attachments.preparing > 0) await claim.done;
      const pictures = takePressed(mine, claim.slots);
      if (!pictures) return;
      if (!message.trim() && pictures.length === 0) return;
      onQueue(message, pictures);
      if (typedNow.current === message) clear();
    } finally {
      if (waiting.current === mine) waiting.current = null;
    }
  };

  const complete = (command: SlashCommand) => {
    setText(`/${command.name} `);
    area.current?.focus();
  };

  // A command that takes arguments is put in the box to type them; one that
  // takes none runs. Run bare, `/compare` would only send its prompt with its
  // placeholders in it — and Enter again runs it once they are typed.
  const pick = (command: SlashCommand) => (command.argumentHint ? complete(command) : run(command));

  // A card of the queue: what it is and when it is read, said in words rather
  // than in a tooltip, over its text, cut to a line until clicked open.
  useT();
  const queueRow = (item: { id: number; text: string; images?: ImagePart[] }) => {
    const open = openRow === item.id;
    return (
      <li key={item.id}>
        <div className="composer-queue-head">
          <CornerDownRight size={13} />
          <span className="composer-queue-kind">{t("ui.composer.queued")}</span>
          <span className="composer-queue-when">{t("ui.composer.after_this_turn")}</span>
          <button
            type="button"
            className="composer-queue-back"
            title={t("ui.composer.take_back")}
            aria-label={t("ui.composer.take_back")}
            onClick={() => onUnqueue?.(item.id)}
          >
            <X size={13} />
          </button>
        </div>
        <button
          type="button"
          className={`composer-queue-text${open ? " open" : ""}`}
          aria-expanded={open}
          onClick={() => setOpenRow(open ? null : item.id)}
        >
          {rowText(item.text, item.images)}
        </button>
      </li>
    );
  };

  /** What a row of the queue says: what was typed, and the pictures that go
      with it — a row is a line, so they are counted rather than drawn. A message
      can be a picture with nothing typed around it. */
  const rowText = (text: string, images?: ImagePart[]) => {
    const count = images?.length ?? 0;
    if (count === 0) return text;
    const said = t("ui.composer.pictures", { count });
    return text ? `${text} · ${said}` : `${said[0].toUpperCase()}${said.slice(1)}`;
  };

  // A new chat keeps the folder and the settings outside the card, on a line
  // of their own above it; a chat under way keeps them under the card, where
  // the thread above has already claimed its height.
  const strip = (
    <div className={`composer-strip${!stacked ? " above" : ""}`}>
      {tab}
      <ComposerSettings
        models={models}
        onModel={onModel}
        onEffort={onEffort}
        onLoadModels={onLoadModels}
        running={running}
        status={index && <IndexBadge state={index} />}
      />
      {/* How full the model's window is — the turn's own number, not the
          provider's (its limit is in the model panel above) — rather than among
          the controls that write and send: a ring at zero is a glyph that tells
          nothing, and an empty chat's prompt and schemas are read in Overview. */}
      {context && context.total > 0 && (
        <span className="composer-meter">
          <ContextMeter context={context} usage={usage} running={running} onCompact={onCompact} up />
        </span>
      )}
    </div>
  );

  return (
    <div className="composer-wrap">
      {queued.length > 0 && (
        <ul ref={queueRef} className="composer-queue" aria-label={t("ui.composer.queue")}>
          {queued.map((item) => queueRow(item))}
        </ul>
      )}
      {correction.suggestion && <LayoutCorrectionHint corrected={correction.suggestion.corrected} onApply={correction.apply} />}
      {!stacked && strip}
      <section className={`composer${attachments.dragging ? " dropping" : ""}`} ref={box}>
        {attachments.dragging && (
          <div className="composer-drop" aria-hidden="true">
            {t("ui.composer.drop")}
          </div>
        )}
        {menuOpen && <SlashMenu commands={offered} active={at} onPick={pick} pending={pendingCommands} />}
        <ImageThumbs images={attachments.images} preparing={attachments.preparing} onRemove={attachments.remove} />
        {attachments.error && (
          <ErrorNote className="composer-attach-error" message={attachments.error} onClose={attachments.clearError} />
        )}
        {dictation.error && <ErrorNote className="composer-attach-error" message={dictation.error} onClose={dictation.clearError} />}
        <div className={`composer-bar${tall || stacked ? " tall" : ""}`}>
          {/* The button is the hook's own answer, not a second copy of the rule:
              whatever the box refuses to paste, drop or bring back, it does not
              offer to pick either. */}
          {attachments.enabled && <AttachImagesButton onPick={attachments.pick} />}
          <div className="composer-input">
            {/* The arguments still to type, in grey after the text: the text
                itself is drawn here too, invisibly, so the hint starts where it
                ends. The textarea above is transparent. `chat-text` for the
                chat's own font scale, which the textarea is drawn at. */}
            {hint && (
              <div className="composer-ghost chat-text" aria-hidden="true">
                <span>{text}</span>
                <span className="composer-ghost-hint">{hint}</span>
              </div>
            )}
            <textarea
              className="chat-text"
              ref={area}
              rows={1}
              readOnly={dictation.active}
              placeholder={
                running
                  ? t("ui.composer.add_something", { shortcut: shortcutText("queue") })
                  : (placeholder ?? t("ui.composer.placeholder"))
              }
              value={text}
              onPaste={(e) => attachments.paste(Array.from(e.clipboardData.files), e)}
              onBlur={correction.check}
              onChange={(e) => {
                setText(e.target.value);
                setTypedIn(draftKey);
                setActive(0);
                grow();
              }}
              onKeyDown={(e) => {
                if (matches(e, "convertLayout") && correction.apply()) {
                  e.preventDefault();
                  return;
                }
                if (matches(e, "undo") && correction.undo()) {
                  e.preventDefault();
                  return;
                }
                if (menuOpen) {
                  // Only the line saying more is coming: nothing to move to or
                  // pick, and Enter does what it does with the menu closed.
                  const step = offered.length === 0 ? 0 : matches(e, "commandNext") ? 1 : matches(e, "commandPrev") ? -1 : 0;
                  if (step) {
                    e.preventDefault();
                    setActive((at + step + offered.length) % offered.length);
                    return;
                  }
                  if (offered.length > 0 && matches(e, "commandComplete")) {
                    e.preventDefault();
                    complete(offered[at]);
                    return;
                  }
                  if (matches(e, "close")) {
                    // The menu's Escape, not the window's.
                    e.preventDefault();
                    e.stopPropagation();
                    setTypedIn(null);
                    return;
                  }
                  if (offered.length > 0 && matches(e, "send")) {
                    e.preventDefault();
                    pick(offered[at]);
                    return;
                  }
                }
                if (matches(e, "queue")) {
                  e.preventDefault();
                  void queue();
                } else if (matches(e, "send")) {
                  e.preventDefault();
                  void send();
                }
              }}
            />
          </div>
          {/* What the agent is for, at the row a turn starts from: an icon,
              because the two words are in the menu under it — a bot for Agent, a
              book for Analyst, whose work is reading the code and explaining it
              — and the chip under the box keeps the model and its thinking. */}
          <span className="composer-mode">
            <Dropdown
              right
              // The icon says the mode to no one who does not know the glyph: the
              // name carries it, as the approval chip's own words do.
              title={t("ui.composer.panel.mode_current", {
                mode: t(CONVERSATION_MODES.find((mode) => mode.value === conversation)?.label ?? "ui.mode.agent"),
              })}
              heading={t("ui.composer.panel.mode")}
              label={
                <span className="composer-chip-icon">
                  {conversation === "analyst" ? <BookOpen size={14} /> : <Bot size={14} />}
                </span>
              }
              value={conversation}
              options={CONVERSATION_MODES.map((mode) => ({ value: mode.value, label: t(mode.label), hint: t(mode.hint) }))}
              onPick={(picked) => onConversation(picked as ConversationMode)}
            />
          </span>
          {/* Who agrees before an edit or a command, at the row a turn starts
              from. The chip names the state and draws it: a raised hand while
              every change is put to the reader, a green shield while the agent
              runs on its own — the classifier still holding the unrecoverable
              back — and an open shield, in red, when nothing is held back at
              all. The menu holds the three sentences, each with its price. */}
          <span className={`composer-approve${approvalMode === "ask" ? "" : ` ${approvalMode}`}`} data-tour="approve">
            <Dropdown
              right
              title={t("ui.composer.unattended.title")}
              heading={t("ui.composer.panel.approval")}
              label={
                <span className="composer-chip-icon">
                  {approvalMode === "full" ? <ShieldOff size={14} /> : approvalMode === "auto" ? <ShieldCheck size={14} /> : <Hand size={14} />}
                  {t(`ui.composer.approval.${approvalMode}`)}
                </span>
              }
              value={approvalMode}
              options={[
                { value: "ask", label: t("ui.composer.unattended.ask"), hint: t("ui.composer.unattended.ask.hint") },
                { value: "auto", label: t("ui.composer.unattended"), hint: t("ui.composer.unattended.hint"), badge: t("ui.composer.approval.recommended") },
                { value: "full", label: t("ui.composer.approval.full"), hint: t(folderOpen ? "ui.composer.approval.full.hint" : "ui.composer.approval.full.needs_folder"), disabled: !folderOpen },
              ]}
              onPick={(picked) => onApprovalMode(picked as ApprovalMode)}
            />
          </span>
          {/* Last, where the hand already is: the microphone stands beside the
              button that sends, and the state chips sit to their left. */}
          {dictate && <DictateButton dictation={dictation} />}
          {/* One button, two jobs: while a turn runs the only thing worth doing
              with it is stopping — and a send button that does nothing during a
              turn is worse than no button. */}
          {running ? (
            <button className="send stop" type="button" title={t("ui.composer.stop")} onClick={onStop}>
              <Square size={14} />
            </button>
          ) : (
            <button
              className="send"
              type="button"
              title={blocked ? t("ui.composer.blocked") : t("ui.composer.send")}
              disabled={blocked}
              onClick={send}
            >
              <SendHorizontal size={16} />
            </button>
          )}
        </div>
        {dictation.active && <DictationLine peaks={dictation.peaks} partial={dictation.partial} />}
      </section>
      {stacked && strip}
      {below}
    </div>
  );
}
