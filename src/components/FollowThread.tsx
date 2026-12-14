import { useLayoutEffect, useRef, type ReactNode } from "react";
import { useFollowBottom } from "../hooks/useFollowBottom";
import { ScrollToBottomButton } from "./ScrollToBottomButton";

/** Both chat modes use the same viewport. A new send resumes following.
 * Removing a queued note must never count as sending the previous one again. */
export function FollowThread({
  className,
  empty,
  open,
  sent,
  notes = [],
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
  notes?: string[];
  children: ReactNode;
}) {
  const follow = useFollowBottom();
  const { scrollRef, contentRef, scrollToBottom } = follow;
  const seen = useRef<{ open: string | null; sent?: string; notes: string[] } | null>(null);
  useLayoutEffect(() => {
    const was = seen.current;
    seen.current = { open, sent, notes };
    if (!was || was.open !== open) scrollToBottom(true);
    else if (was.sent !== sent || notes.some((id) => !was.notes.includes(id))) scrollToBottom();
  }, [open, sent, notes, scrollToBottom]);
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
