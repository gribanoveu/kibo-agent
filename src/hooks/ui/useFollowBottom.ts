import { useCallback, useEffect, useRef } from "react";
import { useStickToBottom } from "use-stick-to-bottom";

/** The library's own "at the end" zone: past it the button shows, so a pixel
 *  of drag does not make it flicker. */
const AT_END_PX = 70;
export function nearThreadEnd(el: Element): boolean {
  return el.scrollHeight - el.clientHeight - el.scrollTop <= AT_END_PX;
}
/** A pixel of slack: `scrollTop` is fractional on a Retina screen. */
const SLACK = 2;
/** How long a position we wrote still reads as ours. Six hundred milliseconds
 *  is tens of frames of streaming — far past any commit lag seen under load. */
const LOG_MS = 600;
/** How many of our writes the log keeps, as a ceiling on memory: the age window
 *  is what bounds it at a browser's frame rate (a few dozen), and the count only
 *  matters where frames come faster than they should. */
const LOG_MAX = 4096;
/** Frames of sampling past the last animation the sampler knows of: the
 *  library starts its own a frame or two after the growth that causes it. */
const SAMPLE_GRACE = 4;
/** How long a hand on the thread counts as the reader's: a selection drag, or
 *  a scrollbar pressed and held. */
const GESTURE_MS = 500;

type ReadingPosition = { row: Element; top: number; y: number };

// Keyed rows survive prepending history and replacing a pending note.
// Hit-test a few points instead of measuring every row in a long chat.
function readingPosition(box: HTMLElement): ReadingPosition | null {
  const rect = box.getBoundingClientRect();
  for (const fraction of [0.15, 0.5, 0.85]) {
    const node = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height * fraction);
    const row = node?.closest(".turn, .turn-end");
    if (row && box.contains(row)) {
      return { row, top: box.scrollTop, y: row.getBoundingClientRect().top - rect.top };
    }
  }
  return null;
}

export type FollowBottom = {
  /** Goes on the scrolling box. */
  scrollRef: (el: HTMLElement | null) => (() => void) | undefined;
  /** Goes on the one child that holds everything inside it. */
  contentRef: (el: HTMLElement | null) => void;
  /** Preserve a spring or a nearby reading position across a transcript update. */
  snapshotTop: () => number | null;
  restoreTop: (top: number) => void;
  /** Back to the end and following again: a send, the button. `instant` is for
   *  a chat being opened rather than read through. */
  scrollToBottom: (instant?: boolean) => void;
  /** For `useSyncExternalStore` — the flag lives outside React's state, so the
   *  panel around the button does not re-render on a scroll. */
  subscribeAtBottom: (onChange: () => void) => () => void;
  getAtBottom: () => boolean;
};

/**
 * Keeps a scrolling box at its end while it grows — until the user scrolls
 * away from the end. The spring owns writes while following. While reading,
 * use browser anchoring where supported and keep a visible row steady in
 * older WKWebView versions without overflow-anchor.
 *
 * `scrollRef` goes on the scrolling box, `contentRef` on the one child that
 * holds everything inside it. The content is what is observed, never the box:
 * the box's own height changes whenever a line is typed into the message box,
 * and sticking on that shoves what is being read up by a line per line typed.
 *
 * The growth is chased by the library's spring, not snapped to: an instant
 * pin lands a frame after the ResizeObserver that saw the growth, so every
 * streamed word paints one frame below the edge and then jumps. The spring
 * writes every frame and glides after the answer instead. An explicit
 * `scrollToBottom` — a send, the button — rides the same spring, so the way
 * back to the end is a glide the wheel can cancel. Opening a chat is the one
 * exception: it asks for `instant`, because a glide through a long history on
 * every chat switch reads as a lag, not a delight.
 *
 * The wheel and the scroll keys let go through listeners of our own, before
 * any scroll event: the library's wheel path finds the scrolling element by
 * its computed `overflow` shorthand, which the thread's `overflow-x: hidden`
 * turns into "hidden auto" — past the library's check — and it has no keyboard
 * path at all. Left to the scroll event alone, a let go waits a millisecond
 * while the pin keeps writing, and the wheel fights the stream. The wheel
 * only lets go when it is the thread's own: approval previews, diffs and tool
 * output scroll inside their own boxes, and their wheel events bubble up here
 * without the thread moving a pixel.
 *
 * The box is moved by others too, and each step back of theirs is taken by the
 * library for the reader scrolling up — which stops the following with the
 * button hidden, the box no further from its end than before:
 *
 * - the clamp of a box that grew. The composer shrank after a send, the window
 *   got taller, a panel closed: `scrollTop` is pulled back a step with the
 *   content unchanged, and the library observes the content alone — it sees no
 *   resize to explain the step, and reads it as scrolling up.
 * - a commit that lands a frame or two behind our latest write. WebKit hands
 *   the position over late, so the read reports a position the spring left a
 *   moment ago: one this hook wrote, not one the reader moved to.
 * - a block replaced at the end of the thread. A note steered into a running
 *   turn is read by a round and becomes a `steer` block in its place, and
 *   WebKit's scroll anchoring moves the position by the difference — 459px in
 *   one read, with the thread's height unchanged and no resize event to say so
 *   (`docs/65-stick-to-bottom.md`, SB-1e). That mover is gone while the thread
 *   follows — the box's anchoring is off there (`setReading`) — and the claim stays
 *   for the two above.
 * - the box shrinking at the end, which clamps it back as the end moves up —
 *   the `steer` block being shorter than the pending note it replaced.
 *
 * So the release belongs to the reader's gestures, not to the direction of a
 * read. The wheel and the scroll keys let go by themselves, above. What is left
 * is a hand on the thread — a selection started, a scrollbar pressed — which
 * this hook can see and the library cannot: a step back within a moment of one
 * is the reader's at once. And a step back nobody gestured for is claimed as
 * the thread's own — one of the movers above — as `ignoreScrollToTop` before the
 * library's scroll listener runs, which is the library's own way of saying
 * "this read is mine". A second step back in a row is the reader's: a scrollbar
 * dragged is a gesture nobody here can see, and it moves the box read after
 * read. A read at the end, or at a position the spring wrote (`writes`), is the
 * thread's whatever came before. Scrolling back to the end resumes the
 * following.
 *
 * `atBottom` — the library's own 70px zone, read off the box — is what the
 * back-to-bottom button shows by. It goes when the reader asks for the end (a
 * send, a click) and comes back when a read of theirs says they are away from
 * it: the spring's own writes never put it back mid-glide. It is kept outside
 * React's state for the button alone: the panel around it is the whole
 * conversation, and a scroll that changes nothing but the button must not
 * re-render it.
 */
export function useFollowBottom(queueList?: HTMLElement | null): FollowBottom {
  const {
    scrollRef: stickRef,
    contentRef: stickContentRef,
    scrollToBottom: stick,
    stopScroll,
    state,
  } = useStickToBottom({
    initial: "instant",
  });

  const box = useRef<HTMLElement | null>(null);
  const contentObserver = useRef<ResizeObserver | null>(null);
  // Where our spring left the box, and when: the reads that are ours.
  const writes = useRef<{ top: number; at: number }[]>([]);
  const sampling = useRef(0);
  const sampleLeft = useRef(0);
  // The button's flag and who to tell. Not React state: see the note above.
  const atBottom = useRef({ value: true, listeners: new Set<() => void>() });

  // A reader can be detached inside the button's 70px zone. Keep the
  // previous mode across the library's resize callback (which runs first).
  const reading = useRef(false);
  const position = useRef<ReadingPosition | null>(null);
  const remember = useCallback((el: HTMLElement) => {
    if (!CSS.supports("overflow-anchor", "auto")) position.current = readingPosition(el);
  }, []);

  const setReading = useCallback((next: boolean) => {
    const el = box.current;
    if (!el || next === reading.current) return;
    reading.current = next;
    el.style.overflowAnchor = next ? "auto" : "none";
    if (next) remember(el);
    else position.current = null;
  }, [remember]);

  /** The button's flag, told to whoever listens — only when it flips. */
  const setAtBottom = useCallback((next: boolean) => {
    const flag = atBottom.current;
    if (flag.value === next) return;
    flag.value = next;
    for (const onChange of flag.listeners) onChange();
  }, []);

  const announce = useCallback(() => {
    const el = box.current;
    setAtBottom(!el || nearThreadEnd(el));
  }, [setAtBottom]);

  const ours = useCallback((top: number) => {
    const now = performance.now();
    return writes.current.some((w) => now - w.at <= LOG_MS && Math.abs(w.top - top) < SLACK);
  }, []);

  // The library's own record of what its spring left, sampled a frame at a
  // time: a late commit reports one of these, and by the time the read arrives
  // the log is the only place that position is still known. Sampling runs
  // while the spring writes and a few frames past the growth that started it,
  // then stops — a thread at rest costs nothing.
  const sample = useCallback(() => {
    sampling.current = 0;
    // The library decides a drag or return asynchronously. Sync anchoring
    // after the scroll, when WebKit can choose a row at the new position.
    setReading(!state.isAtBottom);
    const top = state.ignoreScrollToTop;
    const now = performance.now();
    const log = writes.current;
    while (log.length > 0 && now - log[0].at > LOG_MS) log.shift();
    if (top !== undefined && log[log.length - 1]?.top !== top) {
      log.push({ top, at: now });
      if (log.length > LOG_MAX) log.shift();
      // A write of ours may go without a scroll event of its own, and the end
      // is the button's to say: it goes when the thread lands there.
      const el = box.current;
      if (el && nearThreadEnd(el)) setAtBottom(true);
    }
    if (state.animation || sampleLeft.current > 0) {
      sampleLeft.current = Math.max(0, sampleLeft.current - 1);
      sampling.current = requestAnimationFrame(sample);
    }
  }, [state, setAtBottom, setReading]);

  const startSampling = useCallback(() => {
    sampleLeft.current = SAMPLE_GRACE;
    if (!sampling.current) sampling.current = requestAnimationFrame(sample);
  }, [sample]);

  const followResize = useCallback(() => {
    if (!state.isAtBottom) return;
    void stick({ animation: "smooth", preserveScrollPosition: true, wait: true });
    startSampling();
  }, [state, stick, startSampling]);

  // A queued card shrinks the viewport, often without a content resize to
  // wake the spring. Follow that change only while still locked. Typing in
  // the composer and reading older messages must leave the reader in place.
  useEffect(() => {
    if (!queueList) return;
    let previous = 0;
    const observer = new ResizeObserver(([entry]) => {
      const height = entry.contentRect.height;
      const grew = height > previous;
      previous = height;
      if (grew) followResize();
    });
    observer.observe(queueList);
    return () => observer.disconnect();
  }, [queueList, followResize]);

  const scrollRef = useCallback(
    (el: HTMLElement | null) => {
      if (!el) {
        stickRef(null);
        box.current = null;
        return;
      }
      box.current = el;
      el.style.overflowAnchor = state.isAtBottom ? "none" : "auto";
      // The last turn asks this box for its own height: `--thread-space` is what
      // a short turn's tail is kept as tall as, so the thread's end is the turn's
      // start (`docs/75-top-anchored-turn.md`). Not `cqh`: a size container is
      // sized as if it had no contents, and the thread on a start screen takes
      // its height from them. Not a percentage either: that needs a box pinned
      // to the thread's height, and a pinned box stops the growth this hook
      // follows. One write per resize of the box costs nothing.
      const column = el.closest<HTMLElement>(".main");
      let columnHeight = column?.clientHeight;
      let previousWidth = el.clientWidth;
      let previousHeight = el.clientHeight;
      const measureSpace = () => {
        const style = getComputedStyle(el);
        const px = (value: string) => {
          const n = parseFloat(value);
          return Number.isFinite(n) ? n : 0;
        };
        const viewport = el.clientHeight;
        // Clearing a multiline draft grows the viewport before the spacer.
        // WebKit can already have clamped the thread to this temporary end.
        // Restore only the space the tail actually gained, before paint.
        const clamped = viewport > previousHeight && state.isAtBottom &&
          el.scrollHeight - viewport - el.scrollTop <= SLACK;
        // A window or side-panel resize can leave the content untouched.
        // Typing changes only the thread's height inside the same column.
        const resized = el.clientWidth !== previousWidth || column?.clientHeight !== columnHeight;
        previousWidth = el.clientWidth;
        columnHeight = column?.clientHeight;
        previousHeight = viewport;
        const height = viewport - px(style.paddingTop) - px(style.paddingBottom);
        el.style.setProperty("--thread-space", `${Math.max(0, Math.round(height))}px`);
        if (clamped && el.scrollHeight - viewport - el.scrollTop > SLACK) {
          state.scrollTop = state.targetScrollTop;
        } else if (resized && state.isAtBottom && state.scrollDifference > SLACK) {
          followResize();
        }
      };
      const spaceObserver = new ResizeObserver(measureSpace);
      spaceObserver.observe(el);
      measureSpace();
      // Where the last read left the box, whether it was a step back nobody has
      // accounted for, and when the reader last gestured — the three facts the
      // release is decided by.
      let lastTop: number | null = null;
      let stepped = false;
      let gesturedAt = -Infinity;
      // A synchronous measurement can grow the viewport and return it to
      // its original size before ResizeObserver ever sees it. Only restore
      // a known position when the measured element's style was restored too.
      const measurement = new MutationObserver((changes) => {
        if (!state.isAtBottom || changes.length < 2 || lastTop === null ||
            performance.now() - gesturedAt <= GESTURE_MS) return;
        // Setup and measurement may share a task. Find the start of the
        // temporary change even if the first record was initial sizing.
        const restored = changes.some(({ target, oldValue }, i) => {
          const next = changes[i + 1];
          return next?.target === target && next.oldValue !== oldValue &&
            oldValue === (target as Element).getAttribute("style");
        });
        if (!restored) return;
        const target = Math.min(lastTop, state.targetScrollTop);
        if (el.scrollTop < target - SLACK) state.scrollTop = target;
      });
      const observeStyle = { attributeFilter: ["style"], attributeOldValue: true };
      if (column) {
        measurement.observe(column, observeStyle);
        const draft = column.querySelector(".composer textarea");
        if (draft) measurement.observe(draft, observeStyle);
      }
      const gesture = () => {
        gesturedAt = performance.now();
      };
      // Only where there is something to scroll up to: a wheel turned up on a
      // thread shorter than its box moves nothing, and a let go there would
      // stop the following with no scroll able to pick it back up.
      const letGo = () => {
        if (el.scrollHeight > el.clientHeight) {
          stopScroll();
          startSampling();
        }
      };
      const onWheel = (e: WheelEvent) => {
        // The wheel belongs to the innermost box it can scroll: a preview or
        // a diff with its own scrollbar takes it, and the thread must not let
        // go for a scroll that never moves it. At the inner box's own top the
        // wheel chains up to the thread — that one is ours — unless the box
        // keeps its overscroll to itself (contain/none): then the browser
        // chains nothing past it, and the wheel stays its own even there.
        let node = e.target as HTMLElement | null;
        while (node && node !== el) {
          const style = getComputedStyle(node);
          if (style.overflowY === "auto" || style.overflowY === "scroll") {
            const chains = style.overscrollBehaviorY !== "contain" && style.overscrollBehaviorY !== "none";
            if (node.scrollHeight > node.clientHeight && (node.scrollTop > 0 || !chains)) return;
          }
          node = node.parentElement;
        }
        // Up only, and only where the thread can move: a wheel turned up at
        // the very top scrolls nothing, and a let go there would stop the
        // following with no scroll able to pick it back up.
        if (e.deltaY >= 0 || el.scrollTop <= 0) return;
        letGo();
      };
      // These keys scroll the box natively; the app answers to no shortcut
      // here — the hook only notices them to let go of the end.
      const onKey = (e: KeyboardEvent) => {
        if (e.key === "PageUp" || e.key === "ArrowUp" || e.key === "Home") letGo();
      };
      // A hand on the thread: dragging its scrollbar, or selecting what is in
      // it. The drag of an overlay scrollbar never reaches the document, so it
      // is the second read in a row that tells that one apart (see `onScroll`).
      const onPointer = (e: PointerEvent) => {
        if (e.type === "pointermove" && e.buttons === 0) return;
        gesture();
      };
      const onScroll = () => {
        const top = el.scrollTop;
        const toEnd = el.scrollHeight - el.clientHeight - top;
        const gest = performance.now() - gesturedAt <= GESTURE_MS;
        const back = lastTop !== null && top < lastTop - SLACK;
        // A spring tick can overwrite the drag before WebKit delivers the
        // scroll. Even that latest write moved backwards under the pointer.
        // Stop it here because the library ignores its own writes.
        const dragged = gest && back && toEnd > SLACK && !state.resizeDifference;
        if (dragged && state.isAtBottom) stopScroll();
        const oursNow = toEnd <= SLACK || top === state.ignoreScrollToTop || ours(top);
        const theirs = dragged || (back && !oursNow && (gest || stepped));
        // Claimed before the library's listener runs: this is what makes it skip
        // the read, exactly as it does its own writes.
        const mine = state.isAtBottom && !theirs && (oursNow || back);
        if (mine) {
          state.ignoreScrollToTop = top;
          if (toEnd <= AT_END_PX) setAtBottom(true);
          // The browser is at least where it just said: a read still on its way
          // reports a write above this one, and the ground behind this read is
          // no longer ours to claim — kept, the trail would widen into the
          // reader's way, the spring writing every frame.
          writes.current = writes.current.filter((w) => w.top >= top - SLACK);
        } else {
          // The reader's read: where the spring went is nothing to do with it.
          writes.current = [];
          setAtBottom(toEnd <= AT_END_PX);
        }
        startSampling();
        if (!state.isAtBottom) {
          if (reading.current) remember(el);
          else setReading(true);
        }
        lastTop = top;
        stepped = back && !oursNow && !theirs;
      };
      // The scroll listener goes on first: the claim above holds only if it is
      // already made when the library's own listener looks at the read.
      el.addEventListener("scroll", onScroll, { passive: true });
      el.addEventListener("wheel", onWheel, { passive: true });
      el.addEventListener("keydown", onKey);
      el.addEventListener("pointerdown", onPointer, { passive: true });
      el.addEventListener("pointermove", onPointer, { passive: true });
      stickRef(el);
      return () => {
        el.removeEventListener("scroll", onScroll);
        el.removeEventListener("wheel", onWheel);
        el.removeEventListener("keydown", onKey);
        el.removeEventListener("pointerdown", onPointer);
        el.removeEventListener("pointermove", onPointer);
        // React runs a returned cleanup instead of calling the ref with null.
        // Nulling the library's current makes its handlers ignore this box;
        // their physical removal the library leaves to the detached element's
        // garbage — its own unmount does the same.
        stickRef(null);
        box.current = null;
        position.current = null;
        reading.current = false;
        measurement.disconnect();
        spaceObserver.disconnect();
        el.style.removeProperty("--thread-space");
        cancelAnimationFrame(sampling.current);
        sampling.current = 0;
      };
    },
    [stickRef, stopScroll, state, ours, setAtBottom, setReading, remember, startSampling, followResize],
  );

  const contentRef = useCallback(
    (el: HTMLElement | null) => {
      contentObserver.current?.disconnect();
      contentObserver.current = null;
      stickContentRef(el);
      if (!el) return;
      contentObserver.current = new ResizeObserver(() => {
        const viewport = box.current;
        if (!viewport) return;
        // A shorter answer can bring the end near the reader. Only resume
        // when the browser actually clamped the viewport onto the end.
        if (reading.current && state.resizeDifference < 0 && state.isAtBottom &&
            viewport.scrollHeight - viewport.clientHeight - viewport.scrollTop > SLACK) {
          stopScroll();
        }
        if (!state.isAtBottom) {
          const saved = position.current;
          if (saved && viewport.contains(saved.row) && Math.abs(viewport.scrollTop - saved.top) < SLACK) {
            const shift = saved.row.getBoundingClientRect().top - viewport.getBoundingClientRect().top - saved.y;
            // The library tags its setter. A bare DOM write here can be
            // mistaken for a manual return to the end on a later frame.
            if (Math.abs(shift) >= 1) {
              state.scrollTop = Math.max(0, Math.min(saved.top + shift, viewport.scrollHeight - viewport.clientHeight));
            }
          }
          remember(viewport);
          announce();
        }
        startSampling();
      });
      contentObserver.current.observe(el);
    },
    [stickContentRef, state, announce, startSampling, remember, stopScroll],
  );

  /** Back to the end, following again — a send, or the button; instant for a
   *  chat being opened rather than read through. */
  const scrollToBottom = useCallback(
    (instant = false) => {
      setReading(false);
      // The library schedules even its instant write for the next frame.
      // Set the new transcript’s position before paint, then let it follow
      // subsequent layout changes (images, composer height) as usual.
      if (instant) state.scrollTop = Math.max(0, state.targetScrollTop);
      void stick(instant ? "instant" : "smooth");
      // The reader has asked for the end: the button goes now, not when the
      // spring gets there.
      setAtBottom(true);
      startSampling();
    },
    [stick, state, setAtBottom, startSampling, setReading],
  );

  const subscribeAtBottom = useCallback((onChange: () => void) => {
    const flag = atBottom.current;
    flag.listeners.add(onChange);
    return () => {
      flag.listeners.delete(onChange);
    };
  }, []);

  const getAtBottom = useCallback(() => atBottom.current.value, []);

  // React can remove enough of the live answer to clamp even a detached
  // reader close to the end. Restore that transient loss before the next
  // scroll event overwrites the reading position. A real shrink still wins.
  const snapshotTop = () => {
    if (!state.isAtBottom && !atBottom.current.value) return null;
    return box.current?.scrollTop ?? null;
  };
  const restoreTop = (top: number) => {
    const el = box.current;
    if (!el || el.scrollTop >= top - SLACK) return;
    // Restore only the lost ground. Genuine shrinkage limits the position,
    // and any new content below the old position is still for the spring.
    const target = Math.min(top, el.scrollHeight - el.clientHeight);
    if (target > el.scrollTop + SLACK) state.scrollTop = target;
  };

  return { scrollRef, contentRef, scrollToBottom, subscribeAtBottom, getAtBottom, snapshotTop, restoreTop };
}
