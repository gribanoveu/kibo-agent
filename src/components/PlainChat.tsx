import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AppWindow, Globe, MessagesSquare, MousePointerClick, SendHorizontal, ShipWheel, Square, X, type LucideIcon } from "lucide-react";
import { AttachImagesButton } from "./AttachImagesButton";
import { ComposerSettings } from "./ComposerSettings";
import { KubePanel } from "./KubePanel";
import { ContextMeter } from "./ContextMeter";
import { ProviderBalance } from "./ProviderBalance";
import { Transcript } from "./ChatPanel";
import { KiboBrand } from "./KiboBrand";
import { matches } from "../lib/shortcuts";
import { greetingsAt, pickSuggestions } from "../lib/chatSuggestions";
import type { ChatRoleId } from "../lib/plainChat";
import { boxTakesPictures } from "../lib/images";
import type { Pointed } from "../lib/prototype";
import { useAttachments } from "../hooks/useAttachments";
import { ImageThumbs } from "./ImageThumbs";
import { LayoutCorrectionHint } from "./LayoutCorrectionHint";
import { DictateButton } from "./DictateButton";
import { ErrorNote } from "./ErrorNote";
import { DictationLine } from "./VoiceWave";
import type { PlainChatState } from "../hooks/usePlainChat";
import type { ModelChoice } from "../hooks/useLlmSettings";
import { FollowThread } from "./FollowThread";
import { useArrival } from "../hooks/useArrival";
import { chatDraftKey, useChatDraft } from "../hooks/useChatDraft";
import { useDictation } from "../hooks/useDictation";
import { useLayoutCorrection } from "../hooks/useLayoutCorrection";
import type { KubeconfigsState } from "../hooks/useKubeconfigs";
import "./PlainChat.css";
import { t, useT } from "../lib/i18n";
import { roleDescription, roleName } from "../lib/chatRoleText";


/** Each role's sign, on its chip under the message box. */
const ROLE_ICONS: Record<ChatRoleId, LucideIcon> = {
  assistant: MessagesSquare,
  kubernetes: ShipWheel,
  prototype: AppWindow,
  api: Globe,
};

type Props = {
  chat: PlainChatState;
  /** Each change puts the cursor in the box. */
  focus: number;
  /** The same models as the agent's box: each chat speaks with its own provider, not the mode's. */
  models: { choices: ModelChoice[]; current: ModelChoice | null; effort?: string | null };
  /** Whether that model is set to see pictures — the composer's own rule. */
  imagesEnabled?: boolean;
  onModel: (choice: ModelChoice) => void;
  onEffort: (effort: string | null) => void;
  onLoadModels: () => void;
  /** The Kubernetes role's cluster, picked in the panel beside the role. */
  kube: KubeconfigsState;
  /** Opens Settings → Kubernetes. */
  onSetUpKube: () => void;
  /** "Compact now" on the context meter. */
  onCompact: () => void;
  /** Asks to take the chat back to before a bubble — the dialog says what that does first. */
  onRewind?: (bubbleId: string) => void;
  /** A Prototype chat's Preview panel, beside the chat: absent for another role. */
  pages?: {
    /** Something was presented, so there is a page to show. */
    available: boolean;
    open: boolean;
    onToggle: () => void;
    onOpenVersion: (version: number) => void;
    /** A page's error to put in the message box; a new object each ask. */
    fix: { text: string } | null;
    /** The element pointed at in the preview, sent with the next message. */
    pointed: Pointed | null;
    onUnpoint: () => void;
    /** Opens the panel on its pictures: some are being attached to a message. */
    onShowAssets: () => void;
  };
  /** Whether Voice input is on: its button, its key. */
  dictate?: boolean;
  /** Whether a Catalog feature is on: a role that needs one is listed only while it is. */
  featureOn: (id: string) => boolean;
  /** Whether the wrong-layout hint is on. Corrections are never automatic. */
  layoutCorrection?: boolean;
  /** Whether Fix also selects the corrected prose's dominant system layout. */
  switchLayoutAfterFix?: boolean;
  onLayoutCorrectionError?: (message: string) => void;
};


/**
 * Chat mode: the conversation and its message box, the two panels of `.main`.
 * No folder — the role says who the model is and what it may call; its calls
 * and their approval cards are drawn by the agent's own transcript.
 */
export function PlainChat({
  chat,
  focus,
  models,
  imagesEnabled = false,
  onModel,
  onEffort,
  onLoadModels,
  kube,
  onSetUpKube,
  onCompact,
  onRewind,
  pages,
  dictate = false,
  featureOn,
  layoutCorrection = false,
  switchLayoutAfterFix = false,
  onLayoutCorrectionError,
}: Props) {
  // The box belongs to this chat, as the agent's does: what was typed here
  // waits here while another chat is open, and comes back with this one.
  const draftKey = chatDraftKey("chat", chat.chatId);
  const [draft, setDraft, take] = useChatDraft(draftKey);
  /** The box generation whose Enter is waiting for a picture to be read: a second
      Enter on the same box is the same message, not a copy of it, and another
      chat's Enter does not wait for this one's picture. */
  const waiting = useRef<number | null>(null);
  /** The box belongs to the session running it, not to the draft's name alone: a
      new chat shares the draft key with the chat it replaces
      (`docs/80-steering-delivery.md`, SD-1). */
  const owner = chat.sessionKey;
  /** How many times the box has changed hands — another session, another draft. A
      message is pressed in one box: it goes out only while that box is still the
      one on screen, even if the same chat came back in between. */
  const hand = useRef(0);
  const hands = useRef({ owner, draftKey });
  if (hands.current.owner !== owner || hands.current.draftKey !== draftKey) {
    hands.current = { owner, draftKey };
    hand.current += 1;
  }
  /** The text as the box shows it now: what is sent is what the box held at the press. */
  const typedNow = useRef(draft);
  typedNow.current = draft;
  // One rule for both boxes, in `boxTakesPictures`: the hook's `enabled` is
  // what the button, the paste, the drop and the give-back all follow. Its
  // `key` is what keeps one chat's attached pictures off the next one's.
  const attachments = useAttachments(boxTakesPictures(imagesEnabled, chat.role), draftKey);
  const input = useRef<HTMLTextAreaElement>(null);
  /** The role chips, so an arrow can put the focus on the one it picked. */
  const rolesRef = useRef<HTMLDivElement>(null);
  // The box measures itself on every change of the text, so there is nothing to tell it.
  const dictation = useDictation({ on: dictate, draftKey, text: draft, setText: setDraft, area: input, onChange: () => {} });
  const correction = useLayoutCorrection({
    on: layoutCorrection && !dictation.active,
    text: draft,
    setText: setDraft,
    area: input,
    draftKey,
    switchLayout: switchLayoutAfterFix,
    onError: onLayoutCorrectionError,
  });
  const running = chat.turn.status === "running";
  const empty = chat.turn.blocks.length === 0;
  // A greeting per empty chat, not per render: it must not change while the user types.
  const greeting = useMemo(() => pickSuggestions(greetingsAt(new Date().getHours()), 1)[0], [chat.chatId, empty]);

  useEffect(() => input.current?.focus(), [focus]);
  // A rewound message comes back to be changed and sent again, in place of what was there.
  useArrival(chat.draft, (rewound) => {
    setDraft(rewound.text);
    input.current?.focus();
  });
  // "Fix" under the preview: the error joins what is being written, not replaces it.
  useArrival(pages?.fix ?? null, (fix) => {
    setDraft((was) => (was.trim() ? `${was.trimEnd()}\n${fix.text}` : fix.text));
    input.current?.focus();
  });
  // Kept at the newest line while it is written, until the user scrolls up to
  // read; a message they send, or another chat, follows the end again.
  const sent = chat.turn.blocks.filter((b) => b.kind === "user").length;

  const send = async () => {
    const mine = hand.current;
    if (chat.busy || waiting.current === mine || dictation.active) return;
    if (!draft.trim() && attachments.images.length === 0 && attachments.preparing === 0) return;
    // What is sent is what was in the box at the keystroke; a picture still
    // being read is waited for, so it does not end up in the next message.
    const message = draft;
    waiting.current = mine;
    try {
      const claim = attachments.claim();
      if (attachments.preparing > 0) await claim.done;
      // Another chat's box is on screen now: nothing is taken, sent or cleared —
      // the message stays in the draft of the chat it was typed in.
      if (hand.current !== mine) return;
      const attached = attachments.takeNamed(claim.slots);
      if (!message.trim() && attached.length === 0) return;
      if (attached.length > 0) pages?.onShowAssets();
      void chat.send(message, attached, pages?.pointed ?? null, imagesEnabled);
      pages?.onUnpoint();
      // What was typed after the press is not what was sent: the box keeps it.
      // The chat gets its id as the message goes: the draft to clear is this
      // one, not the one the box is about to show.
      if (typedNow.current === message) take();
    } finally {
      if (waiting.current === mine) waiting.current = null;
    }
  };
  // Pointed at in the preview: the message box is where the request about it is written.
  const pointed = pages?.pointed ?? null;
  useEffect(() => {
    if (pointed) input.current?.focus();
  }, [pointed]);
  useT();
  const role = chat.roles.find((r) => r.id === chat.role);
  const speaker = role ? roleName(role.id, role.name) : t("ui.plain.assistant");
  // The box fits what is in it, wherever it came from.
  const grownAt = useRef(0);
  /** More than one line: the text takes a row of its own at the box's full
      width, the buttons a row under it — as the agent's box does. */
  const [tall, setTall] = useState(false);
  const tallNow = useRef(false);
  const fit = useCallback((remeasure = false) => {
    const el = input.current;
    if (!el) return;
    // The cap is the stylesheet's — a narrow column gets a taller box — not a
    // number kept in step with it here.
    const style = getComputedStyle(el);
    const cap = parseFloat(style.maxHeight) || 160;
    // Collapsed to "auto" to be measured, the box takes the thread above it
    // along: the thread grows, one read at its end is clamped there, and the
    // scroll read that follows is re-stuck as if the user had scrolled — the
    // answer's tail popping out and back with every letter typed. Text that
    // only got longer cannot need less room, so a keystroke is measured in
    // place; deleting, and a column that changed width, measure as before.
    if (remeasure || el.value.length < grownAt.current) el.style.height = "auto";
    grownAt.current = el.value.length;
    el.style.height = `${Math.min(el.scrollHeight, cap)}px`;
    // A line's height is a fraction: under the cap the rounding would draw a scrollbar.
    el.style.overflowY = el.scrollHeight > cap ? "auto" : "hidden";
    // More than one line: the text takes the box's whole width and the buttons
    // a row under it (`.tall`). Back beside them only when it fits one line
    // there too, or the switch would flip with every measure (Composer.tsx).
    const oneLine = (parseFloat(style.lineHeight) || 22) + 12; // 5px padding ×2, a fraction of slack
    const bar = el.closest(".plain-composer-bar");
    if (el.scrollHeight > oneLine) {
      tallNow.current = true;
      setTall(true);
    } else if (tallNow.current && bar) {
      // What the buttons take beside the text: their own widths plus the gaps,
      // not the difference from a full row (Composer.tsx).
      const gap = parseFloat(getComputedStyle(bar).columnGap) || 6;
      let beside = gap * (bar.children.length - 1);
      for (const child of Array.from(bar.children)) {
        if (child !== el) beside += (child as HTMLElement).offsetWidth;
      }
      // In one row the textarea keeps off the box's edge only when nothing is
      // before it (no attach button); that margin is part of what the text
      // loses beside the buttons (Composer.tsx).
      const margin = bar.firstElementChild === el ? parseFloat(getComputedStyle(el).marginLeft) || 0 : 0;
      // The textarea is a flex item here: a definite flex-basis is what sets
      // its laid width — an inline `width` would be ignored and the probe
      // would always measure the full row.
      const flex = el.style.flex;
      el.style.flex = `0 0 ${bar.clientWidth - beside - margin}px`;
      const fits = el.scrollHeight <= oneLine;
      el.style.flex = flex;
      if (fits) {
        tallNow.current = false;
        setTall(false);
      }
    }
  }, []);

  useEffect(() => {
    fit();
  }, [draft, fit]);

  // The column's width moves with the layout (IDE layout): a wrapped line keeps
  // its second line, a freed one keeps the paid-for height, until the text
  // changes — the width itself is what re-fits the box.
  useEffect(() => {
    const el = input.current;
    if (!el) return;
    let width = el.clientWidth;
    const sized = new ResizeObserver(() => {
      if (el.clientWidth === width) return;
      width = el.clientWidth;
      // A wrapped line may fit now, and a freed one may not: fitted anew.
      fit(true);
    });
    sized.observe(el);
    return () => sized.disconnect();
  }, [fit]);

  // Who the model is: small chips, each its own press, as the tools under a
  // ChatGPT box are. One role per chat — what was said was said to it — so
  // once it has started only its own is left, marked and not a press: on the
  // strip beside the model, where the role's menu was; the row under the card
  // is the empty chat's pick.
  // The API role waits for its feature: off, and the row does not list it.
  const offered = chat.roles.filter((r) => !r.feature || featureOn(r.feature));
  const rolesRow = offered.length > 0 && (
    <div className="plain-roles" role="radiogroup" aria-label={t("ui.plain.role")} ref={rolesRef}>
      {(empty ? offered : offered.filter((r) => r.id === chat.role)).map((r, at) => {
        const Icon = ROLE_ICONS[r.id];
        const on = r.id === chat.role;
        return (
          <button
            key={r.id}
            type="button"
            role="radio"
            aria-checked={on}
            aria-disabled={!empty}
            // One stop for the group, as a radio group is: the arrows
            // move the choice, and the focus follows it.
            tabIndex={on ? 0 : -1}
            className={`plain-role${on ? " on" : ""}`}
            title={empty ? roleDescription(r.id, r.description) : t("ui.plain.role_title")}
            onClick={() => {
              if (empty) chat.setRole(r.id);
            }}
            onKeyDown={(e) => {
              if (!empty) return;
              const step = matches(e, "roleNext") ? 1 : matches(e, "rolePrev") ? -1 : 0;
              if (!step) return;
              e.preventDefault();
              const next = (at + step + offered.length) % offered.length;
              chat.setRole(offered[next].id);
              rolesRef.current?.querySelectorAll<HTMLButtonElement>(".plain-role")[next]?.focus();
            }}
          >
            <Icon size={12} />
            <span>{roleName(r.id, r.name)}</span>
          </button>
        );
      })}
    </div>
  );

  // A new chat keeps the settings outside the card, on a line of their own
  // above it; a chat under way keeps them under the card (Composer.tsx).
  const tabStrip = (
    <div className={`plain-tab${empty ? " above" : ""}`}>
      {!empty && rolesRow}
      {chat.role === "kubernetes" && (
        <KubePanel pin={chat.kube} onPin={chat.setPin} kube={kube} onSetUpKube={onSetUpKube} />
      )}
      {pages?.available && (
        <button
          type="button"
          className={`plain-preview-toggle${pages.open ? " on" : ""}`}
          title={pages.open ? t("ui.plain.preview.hide") : t("ui.plain.preview.show")}
          onClick={pages.onToggle}
        >
          <AppWindow size={13} />
          <span>{t("ui.plain.preview")}</span>
        </button>
      )}
      <ComposerSettings models={models} onModel={onModel} onEffort={onEffort} onLoadModels={onLoadModels} />
      {/* What the chat costs, with the rest of its numbers — the model, the
          balance — rather than among the controls that write and send: the
          agent's box keeps its ring here too. It waits for the first message:
          an empty chat's prompt and schemas are read in Overview. */}
      {!empty && chat.context && (
        <span className="plain-meter">
          <ContextMeter context={chat.context} usage={chat.turn.usage} running={chat.busy} onCompact={onCompact} up spent={chat.spent} />
        </span>
      )}
      <ProviderBalance providerId={models.current?.providerId ?? null} running={chat.busy} />
    </div>
  );

  return (
    <>
      <section className="plain-panel">
        <FollowThread
          className="plain-thread chat-text"
          empty={
            empty ? (
              <div className="plain-welcome">
                <KiboBrand />
                <h2>{t(greeting)}</h2>
              </div>
            ) : undefined
          }
          open={chat.chatId}
          sent={String(sent)}
        >
          <Transcript
            turn={chat.turn}
            chatId={chat.chatId}
            onDecide={chat.decide}
            speaker={speaker}
            preview={chat.preview}
            branchable={chat.branchable}
            onRewind={onRewind}
            onOpenVersion={pages?.onOpenVersion}
          >
            {/* Inside the turn's tail: under the spacer a reason the turn
                stopped would be out of the frame while it still runs. */}
            {chat.error && <div className="plain-error">{chat.error}</div>}
          </Transcript>
        </FollowThread>
      </section>

      <div className="plain-composer-wrap">
        {correction.suggestion && (
          <LayoutCorrectionHint corrected={correction.suggestion.corrected} onApply={correction.apply} />
        )}
        {empty && tabStrip}
        <section className={`plain-composer${attachments.dragging ? " dropping" : ""}`}>
          {attachments.dragging && (
            <div className="plain-drop" aria-hidden="true">
              {t("ui.composer.drop")}
            </div>
          )}
          <ImageThumbs images={attachments.images} preparing={attachments.preparing} onRemove={attachments.remove} />
          {pointed && (
            <div className="plain-pointed" title={pointed.text || pointed.selector}>
              <MousePointerClick size={12} />
              <code className="plain-pointed-selector">{pointed.selector}</code>
              <button type="button" className="plain-pointed-drop" title={t("ui.plain.element.drop")} onClick={pages?.onUnpoint}>
                <X size={12} />
              </button>
            </div>
          )}
          {attachments.error && (
            <ErrorNote className="plain-attach-error" message={attachments.error} onClose={attachments.clearError} />
          )}
          {dictation.error && <ErrorNote className="plain-attach-error" message={dictation.error} onClose={dictation.clearError} />}
          <div className={`plain-composer-bar${tall || !empty ? " tall" : ""}${empty ? " start" : ""}`}>
            {/* The same rule as in the agent's box: the hook decides, and
                there is no button when it refuses. */}
            {attachments.enabled && <AttachImagesButton onPick={attachments.pick} />}
            <textarea
              ref={input}
              className="chat-text"
              rows={1}
              readOnly={dictation.active}
              placeholder={t("ui.plain.placeholder")}
              value={draft}
              onPaste={(e) => attachments.paste(Array.from(e.clipboardData.files), e)}
              onChange={(e) => setDraft(e.target.value)}
              onBlur={correction.check}
              onKeyDown={(e) => {
                if (matches(e, "convertLayout") && correction.apply()) {
                  e.preventDefault();
                  return;
                }
                if (matches(e, "undo") && correction.undo()) {
                  e.preventDefault();
                  return;
                }
                if (matches(e, "send")) {
                  e.preventDefault();
                  void send();
                }
              }}
            />
            {/* Last, where the hand already is: the microphone stands beside
                the button that sends, as in the agent's box. */}
            {dictate && <DictateButton dictation={dictation} />}
            {running ? (
              <button type="button" className="plain-send stop" title={t("ui.composer.stop")} onClick={chat.stop}>
                <Square size={14} />
              </button>
            ) : (
              <button
                type="button"
                className="plain-send"
                title={t("ui.composer.send")}
                disabled={chat.busy || dictation.active || (!draft.trim() && attachments.images.length === 0 && attachments.preparing === 0)}
                onClick={send}
              >
                <SendHorizontal size={16} />
              </button>
            )}
          </div>
          {dictation.active && <DictationLine peaks={dictation.peaks} partial={dictation.partial} />}
        </section>
        {!empty && tabStrip}
        {empty && rolesRow}
      </div>
    </>
  );
}
