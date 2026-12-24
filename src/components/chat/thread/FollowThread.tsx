import { Component, useLayoutEffect, useRef, type ReactNode } from "react";
import { useFollowBottom, type FollowBottom } from "../../../hooks/ui/useFollowBottom";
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
 * The session key survives the first save. Only a new local send should
 * reclaim a reader's position. Rewind and withdrawal can both expose an
 * older message at the end of the list.
 */
export function FollowThread({
  className,
  empty,
  open,
  sendRevision,
  queueList,
  children,
}: {
  /** The box's classes, as the panel names them. */
  className: string;
  /** What the thread shows while the conversation is still empty. */
  empty?: ReactNode;
  /** The chat on screen: a change of it opens a thread at its end at once. */
  open: string | null;
  sendRevision: number;
  /** Cards above the composer take space from the thread without growing its content. */
  queueList?: HTMLElement | null;
  children: ReactNode;
}) {
  const follow = useFollowBottom(queueList);
  const { scrollRef, scrollToBottom } = follow;
  const seen = useRef<{ open: string | null; sendRevision: number } | null>(null);
  useLayoutEffect(() => {
    const previous = seen.current;
    seen.current = { open, sendRevision };
    if (!previous || previous.open !== open) scrollToBottom(true);
    else if (sendRevision > previous.sendRevision) scrollToBottom();
  }, [open, sendRevision, scrollToBottom]);
  return (
    <>
      <div ref={scrollRef} className={className}>
        {empty ?? <ThreadContent follow={follow} open={open}>{children}</ThreadContent>}
      </div>
      <ScrollToBottomButton follow={follow} />
    </>
  );
}
