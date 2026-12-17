import { Component, useEffect, useRef, type ReactNode } from "react";
import { useFollowBottom, type FollowBottom } from "../hooks/useFollowBottom";
import { ScrollToBottomButton } from "./ScrollToBottomButton";

type ContentProps = { follow: FollowBottom; open: string | null; children: ReactNode };

// A layout effect alone is too late to read the old position. WebKit can
// lay out the thread between React removing a row and inserting its replacement.
class ThreadContent extends Component<ContentProps, {}, number | null> {
  getSnapshotBeforeUpdate(previous: ContentProps) {
    if (previous.open !== this.props.open || previous.children === this.props.children) return null;
    return this.props.follow.snapshotTop();
  }

  componentDidUpdate(_previous: ContentProps, _state: {}, top: number | null) {
    if (top !== null) this.props.follow.restoreTop(top);
  }

  render() {
    return <div ref={this.props.follow.contentRef} className="thread-content">{this.props.children}</div>;
  }
}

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
 * and `note` the note they steered into the running turn: another chat lands at
 * its end at once, while what they just sent glides there
 * (`docs/65-stick-to-bottom.md`, SB-1c). A note a round has read drops out of
 * `note` — that is not a send, and the thread stays where it is, so a reader
 * who scrolled up while the round worked is not dragged back down (SB-1f).
 */
export function FollowThread({
  className,
  empty,
  open,
  sent,
  note,
  queueList,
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
  /** The note they steered that no round has read yet: follows it too. */
  note?: string;
  /** Cards above the composer take space from the thread without growing its content. */
  queueList?: HTMLElement | null;
  children: ReactNode;
}) {
  const follow = useFollowBottom(queueList);
  const { scrollRef, scrollToBottom } = follow;
  const seen = useRef<{ open: string | null; sent: string | undefined; note: string | undefined } | null>(null);
  useEffect(() => {
    const was = seen.current;
    seen.current = { open, sent, note };
    // A chat no thread has followed yet is being opened, even the first one.
    const opening = was === null || was.open !== open;
    // Something new to look at: a message sent, or a note steered. A note that
    // is gone was read by a round — nobody sent anything, and the reader may
    // have scrolled up while that round worked.
    const arrived = was === null || was.sent !== sent || (note !== undefined && was.note !== note);
    if (opening || arrived) scrollToBottom(opening);
  }, [open, sent, note, scrollToBottom]);
  return (
    <>
      <div ref={scrollRef} className={className}>
        {empty ?? <ThreadContent follow={follow} open={open}>{children}</ThreadContent>}
      </div>
      <ScrollToBottomButton follow={follow} />
    </>
  );
}
