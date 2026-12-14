import { useState } from "react";

const END_SLOP = 2;
const BUTTON_DISTANCE = 70;

function nestedScroll(event: WheelEvent, box: HTMLElement) {
  for (let node = event.target as HTMLElement | null; node && node !== box; node = node.parentElement) {
    const style = getComputedStyle(node);
    if (style.overflowY !== "auto" && style.overflowY !== "scroll") continue;
    if (node.scrollHeight <= node.clientHeight) continue;
    if (node.scrollTop > 0 || ["contain", "none"].includes(style.overscrollBehaviorY)) return true;
  }
  return false;
}

/** One owner of scrollTop. While reading, native anchoring handles reflows
 * above the viewport. While following, one animation tracks the moving end.
 * The button alone subscribes to changes, even during a long stream. */
function createFollower() {
  let box: HTMLElement | null = null;
  let following = true;
  let atBottom = true;
  const listeners = new Set<() => void>();
  let frame: number | null = null;
  let lastTime = 0;
  let position = 0;

  function setAtBottom(atEnd: boolean) {
    if (atBottom === atEnd) return;
    atBottom = atEnd;
    for (const listener of listeners) listener();
  }

  function cancel() {
    if (frame !== null) cancelAnimationFrame(frame);
    frame = null;
  }

  function follow(value: boolean) {
    following = value;
    if (!value) cancel();
    if (box) box.style.overflowAnchor = value ? "none" : "auto";
  }

  function end(el: HTMLElement) {
    return Math.max(0, el.scrollHeight - el.clientHeight);
  }

  // Integrate from our last write. A delayed WebKit scroll event must not
  // rewind the animation. Exponential easing cannot overshoot the target.
  function step(now: number) {
    frame = null;
    if (!box || !following) return;
    const target = end(box);
    const gap = target - position;
    const elapsed = Math.max(0, now - lastTime);
    lastTime = now;
    position = gap <= 0.5 ? target : target - gap * Math.exp(-elapsed / 75);
    box.scrollTop = position;
    if (position < target) frame = requestAnimationFrame(step);
  }

  function scrollToBottom(instant = false) {
    if (!box) return;
    follow(true);
    setAtBottom(true);
    const target = end(box);
    if (instant || box.scrollTop >= target || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      cancel();
      position = target;
      box.scrollTop = target;
    } else if (frame === null) {
      position = box.scrollTop;
      lastTime = performance.now();
      frame = requestAnimationFrame(step);
    }
  }

  function contentRef(content: HTMLElement | null) {
    if (!content) return;
    let initial = true;
    const observer = new ResizeObserver(() => {
      if (!box) return;
      if (following) scrollToBottom(initial);
      else if (box.scrollTop >= end(box) - END_SLOP) scrollToBottom(true);
      else setAtBottom(end(box) - box.scrollTop <= BUTTON_DISTANCE);
      initial = false;
    });
    observer.observe(content);
    return () => observer.disconnect();
  }

  function scrollRef(el: HTMLElement | null) {
    if (!el) return;
    box = el;
    follow(true);
    const measure = () => {
      const style = getComputedStyle(el);
      const padding = (parseFloat(style.paddingTop) || 0) + (parseFloat(style.paddingBottom) || 0);
      el.style.setProperty("--thread-space", `${Math.max(0, Math.round(el.clientHeight - padding))}px`);
    };
    const observer = new ResizeObserver(measure);
    observer.observe(el);
    measure();

    let pressed = false;
    let previous = el.scrollTop;
    const press = () => {
      previous = el.scrollTop;
      pressed = true;
    };
    const release = () => { pressed = false; };
    const detach = () => {
      if (el.scrollTop <= 0 || end(el) === 0) return;
      follow(false);
      setAtBottom(end(el) - el.scrollTop <= BUTTON_DISTANCE);
    };
    const wheel = (event: WheelEvent) => {
      if (event.deltaY < 0 && !event.ctrlKey && !nestedScroll(event, el)) detach();
    };
    const key = (event: KeyboardEvent) => {
      if (event.defaultPrevented || (event.target as Element).closest("input,textarea,[contenteditable=true]")) return;
      if (["PageUp", "ArrowUp", "Home"].includes(event.key)) detach();
    };
    const scroll = () => {
      const top = el.scrollTop;
      const gap = end(el) - top;
      // A native scrollbar can bypass pointer events. Two consecutive
      // backwards reads distinguish a drag from a single layout clamp.
      if (gap <= END_SLOP) {
        follow(true);
        setAtBottom(true);
      } else if (!following || (top < previous && (pressed || previous < position - END_SLOP))) {
        follow(false);
        setAtBottom(gap <= BUTTON_DISTANCE);
      } else if (frame === null) {
        setAtBottom(gap <= BUTTON_DISTANCE);
      }
      previous = top;
    };
    el.addEventListener("scroll", scroll);
    el.addEventListener("wheel", wheel, { passive: true });
    el.addEventListener("keydown", key);
    el.addEventListener("pointerdown", press);
    window.addEventListener("pointerup", release);
    window.addEventListener("pointercancel", release);
    return () => {
      observer.disconnect();
      cancel();
      box = null;
      el.removeEventListener("scroll", scroll);
      el.removeEventListener("wheel", wheel);
      el.removeEventListener("keydown", key);
      el.removeEventListener("pointerdown", press);
      window.removeEventListener("pointerup", release);
      window.removeEventListener("pointercancel", release);
    };
  }

  return {
    scrollRef,
    contentRef,
    scrollToBottom,
    subscribeAtBottom(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    getAtBottom: () => atBottom,
  };
}

export type FollowBottom = ReturnType<typeof createFollower>;

export function useFollowBottom(): FollowBottom {
  return useState(createFollower)[0];
}
