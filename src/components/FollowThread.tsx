import { useEffect, useRef, type ReactNode } from "react";
import { useFollowBottom } from "../hooks/useFollowBottom";
import { ScrollToBottomButton } from "./ScrollToBottomButton";

/** No note is waiting: one array for every thread that has none. */
const NONE: readonly string[] = [];

/**
 * The thread of a chat: the scrolling box, what is in it, and the button back
 * to its end.
 *
 * It owns the following hook, and with it every state a scroll moves — the
 * library's own and the button's — so the panel around the whole conversation
 * does not repaint when the reader scrolls. `children` is what the panel put in
 * the thread, and is left alone: the same element comes back on every re-render
 * here, which React reconciles away.
 *
 * `open` names the chat on screen, `sent` is the last message the reader sent
 * and `notes` the notes they steered into the running turn that no round has
 * read yet: another chat lands at its end at once, while what they just sent
 * glides there (`docs/65-stick-to-bottom.md`, SB-1c). A note that leaves the
 * list — a round read it, it was taken back, or a newer one is the last id
 * now — is not a send, and the thread stays where it is, so a reader who
 * scrolled up while the round worked is not dragged back down (SB-1f,
 * `docs/81-thread-notes-and-fit.md`). */
export function FollowThread({
  className,
  empty,
  open,
  sent,
  notes,
  children,
}: {
  /** The box's classes, as the panel names them. */
  className: string;
  /** What the thread shows while the conversation is still empty. */
  empty?: ReactNode;
  /** The chat on screen: a change of it opens a thread at its end at once. */
  open: string | null;
  /** What the reader last sent: follows the end again. */
  sent: string | undefined;
  /** The notes they steered that no round has read yet: a new one follows too. */
  notes?: readonly string[];
  children: ReactNode;
}) {
  const follow = useFollowBottom();
  const { scrollRef, contentRef, scrollToBottom } = follow;
  const waiting = notes ?? NONE;
  const seen = useRef<{ open: string | null; sent: string | undefined; notes: readonly string[] } | null>(null);
  useEffect(() => {
    const was = seen.current;
    seen.current = { open, sent, notes: waiting };
    // A chat no thread has followed yet is being opened, even the first one.
    const opening = was === null || was.open !== open;
    // Something new to look at: a message sent, or a note steered — an id that
    // was not waiting before. A note that is gone was read by a round, and one
    // that gave way to an older waiting note was taken back: nobody sent
    // anything, and the reader may have scrolled up meanwhile.
    const arrived = was === null || was.sent !== sent || waiting.some((id) => !was.notes.includes(id));
    if (opening || arrived) scrollToBottom(opening);
  }, [open, sent, waiting, scrollToBottom]);
  return (
    <>
      <div ref={scrollRef} className={className}>
        {empty ?? (
          <div ref={contentRef} className="thread-content">
            {children}
          </div>
        )}
      </div>
      <ScrollToBottomButton follow={follow} />
    </>
  );
}
