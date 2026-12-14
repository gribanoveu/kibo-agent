import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";
import { act, fireEvent, render } from "@testing-library/react";
import { FollowThread } from "../components/FollowThread";

// Drive the viewport and its content independently, as the browser does.
let resized: { target: Element; cb: ResizeObserverCallback; height: number }[] = [];
const RealObserver = globalThis.ResizeObserver;
beforeEach(() => {
  resized = [];
  painted = 0;
  pending.clear();
  globalThis.ResizeObserver = class {
    constructor(private cb: ResizeObserverCallback) {}
    observe(target: Element) {
      resized.push({ target, cb: this.cb, height: 0 });
    }
    unobserve() {}
    disconnect() {}
  } as unknown as typeof ResizeObserver;
});
afterEach(() => {
  globalThis.ResizeObserver = RealObserver;
});

/** The panel as the app composes it: the thread owns the following hook and
 *  the button, and `painted` counts how often the panel around it renders —
 *  a scroll must not repaint the conversation. */
let painted = 0;
function Page({ open = "chat", sent = "0", notes }: { open?: string; sent?: string; notes?: string[] }) {
  painted += 1;
  return (
    <FollowThread className="thread" open={open} sent={sent} notes={notes}>
      <div data-testid="content" />
    </FollowThread>
  );
}

// The frames are the test's, not the machine's: the follower writes the scroll in
// `requestAnimationFrame` and measures each step by `performance.now`, so both are
// stubbed here and the frames are stepped by hand. A loaded runner no longer
// changes what these tests see — and the file runs in seconds instead of a minute.
let clock = 0;
const pending = new Map<number, FrameRequestCallback>();
let nextFrame = 0;
const realCancel = globalThis.cancelAnimationFrame;
const realRaf = globalThis.requestAnimationFrame;
const realNow = globalThis.performance.now;
beforeAll(() => {
  globalThis.cancelAnimationFrame = (id) => { pending.delete(id); };
  globalThis.requestAnimationFrame = ((callback: FrameRequestCallback) => {
    pending.set(++nextFrame, callback);
    return nextFrame;
  }) as typeof globalThis.requestAnimationFrame;
  Object.defineProperty(globalThis.performance, "now", { value: () => clock, configurable: true, writable: true });
});
afterAll(() => {
  globalThis.cancelAnimationFrame = realCancel;
  globalThis.requestAnimationFrame = realRaf;
  Object.defineProperty(globalThis.performance, "now", { value: realNow, configurable: true, writable: true });
});

const frame = async () => {
  clock += 1000 / 60;
  const due = [...pending.values()];
  pending.clear();
  await act(async () => {
    for (const callback of due) callback(clock);
  });
};

const settle = async (ms = 80) => {
  for (let waited = 0; waited < Math.max(1, ms); waited += 1000 / 60) await frame();
};
/** Let the glide catch up: from far up it approaches the end over ~1.5s. */
const glide = () => settle(1600);

function setup(start = 1000) {
  const view = render(<Page />);
  const box = view.container.querySelector(".thread") as HTMLElement;
  const content = view.container.querySelector(".thread-content") as HTMLElement;
  box.style.overflowY = "auto";
  box.style.overflowX = "hidden";
  let height = start;
  let shown = 300;
  Object.defineProperty(box, "scrollHeight", { get: () => height });
  Object.defineProperty(box, "clientHeight", { get: () => shown });
  const fire = (target: Element) => {
    for (const entry of resized) {
      if (entry.target !== target) continue;
      entry.height = height;
      entry.cb([{ contentRect: { height } } as ResizeObserverEntry], {} as ResizeObserver);
    }
  };
  // The answer grows a word longer; the frames pin the box to the new end.
  const grow = async (by: number) => {
    height += by;
    act(() => fire(content));
    await settle();
  };
  // A tool card swapping its preview for a result: the thread shorter.
  const shrink = async (by: number) => {
    height -= by;
    act(() => fire(content));
    await settle();
  };
  const userScrollsTo = async (top: number) => {
    box.scrollTop = top;
    act(() => {
      box.dispatchEvent(new Event("scroll"));
    });
    await settle();
  };
  // A hand on the thread — a selection begun, a pressed scrollbar — is a
  // gesture the hook can see.
  const pointerDown = async () => {
    act(() => {
      box.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
    });
    await settle();
  };
  // A hand on the scrollbar: reads in a row, which is what tells a drag of the
  // reader's from the browser moving the box once. The first read is where the
  // box already stood — the browser reported the glide's last write — and the
  // rest are the drag itself.
  const dragTo = async (...tops: number[]) => {
    act(() => {
      box.dispatchEvent(new Event("scroll"));
      for (const top of tops) {
        box.scrollTop = top;
        box.dispatchEvent(new Event("scroll"));
      }
    });
    await settle();
  };
  // The box itself gets taller — the composer shrank after a send, the window
  // grew: the browser clamps scrollTop back with the content unchanged.
  const boxGrowsTo = async (next: number) => {
    shown = next;
    box.scrollTop = Math.max(0, height - shown);
    act(() => {
      box.dispatchEvent(new Event("scroll"));
    });
    await settle();
  };
  const wheelUp = async () => {
    act(() => {
      box.dispatchEvent(new WheelEvent("wheel", { deltaY: -40 }));
    });
    await settle();
  };
  const end = () => Math.max(0, height - shown);
  // A preview or a diff inside the thread, scrolling inside its own box.
  const nested = (top: number) => {
    const inner = document.createElement("div");
    inner.style.overflowY = "auto";
    Object.defineProperty(inner, "scrollHeight", { get: () => 500 });
    Object.defineProperty(inner, "clientHeight", { get: () => 100 });
    inner.scrollTop = top;
    content.appendChild(inner);
    return inner;
  };
  const wheelOn = async (target: Element, deltaY = -40) => {
    act(() => {
      target.dispatchEvent(new WheelEvent("wheel", { deltaY, bubbles: true }));
    });
    await settle();
  };
  // Another chat is opened: the panel hands the thread a new `open`.
  const openChat = async (name: string, ms = 80) => {
    view.rerender(<Page open={name} />);
    await settle(ms);
  };
  // The reader sends a message, or steers a note (`note`); a note a round has
  // read is the same call with it left out.
  const show = async (next: { open?: string; sent?: string; notes?: string[] }, ms = 80) => {
    view.rerender(<Page {...next} />);
    await settle(ms);
  };
  return {
    box,
    content,
    grow,
    shrink,
    fire,
    userScrollsTo,
    boxGrowsTo,
    wheelUp,
    wheelOn,
    nested,
    dragTo,
    pointerDown,
    show,
    end,
    openChat,
    queryByTitle: view.queryByTitle,
    getByTitle: view.getByTitle,
    unmount: view.unmount,
    painted: () => painted,
  };
}

describe("following the end of the thread", () => {
  test("the first growth snaps to the end, later growth glides after it", async () => {
    const { box, grow, end } = setup();
    await grow(200); // the first growth takes the initial animation: instant
    expect(box.scrollTop).toBe(end());
    await grow(400); // the next takes the resize glide: mid-glide, not snapped
    expect(box.scrollTop).toBeGreaterThan(end() - 400);
    expect(box.scrollTop).toBeLessThan(end());
    await glide();
    expect(box.scrollTop).toBeCloseTo(end(), 0);
  });

  test("the thread hands its own height to the last turn", async () => {
    // The turn's space is the thread's own height, handed over as a variable: a
    // percentage needs a box pinned to the thread's height (and a pinned box
    // stops the growth this hook follows), and a size container is sized as if
    // it had no contents (which collapses the thread on a start screen)
    // (`docs/75-top-anchored-turn.md`).
    const { box, boxGrowsTo, fire } = setup();
    // The hook writes on observe and on every resize of the box; the harness
    // gives the box its height after the ref has run, as a first layout does.
    act(() => fire(box));
    expect(box.style.getPropertyValue("--thread-space")).toBe("300px");
    await boxGrowsTo(360);
    act(() => fire(box));
    expect(box.style.getPropertyValue("--thread-space")).toBe("360px");
  });

  test("a wheel turned up lets go, and growth leaves the reader put", async () => {
    const { box, grow, wheelUp } = setup();
    await grow(0);
    await wheelUp();
    const put = box.scrollTop;
    await grow(200);
    expect(box.scrollTop).toBe(put);
  });

  test("a key that scrolls up lets go at once", async () => {
    const { box, grow } = setup();
    await grow(0);
    act(() => {
      box.dispatchEvent(new KeyboardEvent("keydown", { key: "PageUp" }));
    });
    await settle();
    const put = box.scrollTop;
    await grow(200);
    expect(box.scrollTop).toBe(put);
  });

  test("a wheel turned down does not let go", async () => {
    const { box, grow, wheelOn, end } = setup();
    await grow(0);
    await wheelOn(box, 40);
    await grow(200);
    await glide();
    expect(box.scrollTop).toBeCloseTo(end(), 0);
  });

  /// At the very top the wheel moves nothing; a let go there would stop the
  /// following with no scroll able to pick it back up.
  test("a wheel turned up at the very top keeps following", async () => {
    const { box, grow, wheelOn, end } = setup();
    await grow(0);
    box.scrollTop = 0; // no scroll event: the guard is about the wheel itself
    await wheelOn(box);
    await grow(200);
    await glide();
    expect(box.scrollTop).toBeCloseTo(end(), 0);
  });

  /// A preview or a diff scrolls inside its own box; its wheel bubbles up to
  /// the thread without moving it, and must not stop the following.
  test("a wheel over a nested scrollable is its own, not the thread's", async () => {
    const { box, grow, wheelOn, nested, end } = setup();
    await grow(0);
    await wheelOn(nested(200));
    await grow(200);
    await glide();
    expect(box.scrollTop).toBeCloseTo(end(), 0);
  });

  /// At the nested box's own top the wheel chains up to the thread — that
  /// scroll is the thread's, and it lets go.
  test("a wheel over a nested scrollable at its top chains to the thread", async () => {
    const { box, grow, wheelOn, nested } = setup();
    await grow(0);
    const put = box.scrollTop;
    await wheelOn(nested(0));
    await grow(200);
    expect(box.scrollTop).toBe(put);
  });

  /// A box that keeps its overscroll to itself chains nothing past its top:
  /// the wheel there never moves the thread. happy-dom computes no
  /// overscroll-behavior, so the style is posed as the real browser reports it.
  test("a wheel over a nested scrollable with overscroll contain stays its own at its top", async () => {
    const { box, grow, wheelOn, nested, end } = setup();
    await grow(0);
    const inner = nested(0);
    const real = globalThis.getComputedStyle;
    globalThis.getComputedStyle = ((el: Element) => {
      const style = real(el);
      if (el !== inner) return style;
      return new Proxy(style, {
        get: (t, k) => (k === "overscrollBehaviorY" ? "contain" : Reflect.get(t, k)),
      });
    }) as typeof real;
    try {
      await wheelOn(inner);
      await grow(200);
      await glide();
      expect(box.scrollTop).toBeCloseTo(end(), 0);
    } finally {
      globalThis.getComputedStyle = real;
    }
  });

  /// A thread shorter than its box has nowhere to scroll up to: a let go
  /// there would stop the following with no scroll able to pick it back up.
  test("a wheel turned up on a thread shorter than its box keeps following", async () => {
    const { box, grow, wheelUp, end } = setup(200);
    await grow(0);
    await wheelUp();
    await grow(500);
    await glide();
    expect(box.scrollTop).toBeCloseTo(end(), 0);
  });

  test("a drag up lets go, and the thread stays where the reader left it", async () => {
    const { box, grow, dragTo } = setup();
    await grow(200);
    await dragTo(400, 380);
    await grow(200);
    expect(box.scrollTop).toBe(380);
  });

  /// A single step back with nobody's hand on the thread is not the reader's:
  /// WebKit moves the box itself — the clamp of a box that grew, a commit that
  /// lands a frame late. A reader's scroll is a gesture (the wheel, the keys) or
  /// a drag, and a drag reads step by step.
  test("a lone step back nobody asked for does not let go", async () => {
    const { box, grow, userScrollsTo, end } = setup();
    await grow(0);
    await userScrollsTo(end()); // a read at the end, as the glide leaves constantly
    await userScrollsTo(400); // one step back, unasked
    await grow(200);
    await glide();
    expect(box.scrollTop).toBeCloseTo(end(), 0);
  });

  /// At the end wins over a gesture: a hand on the thread while the box is
  /// still at its end — an overscroll easing back — must not let go of it.
  test("a hand on the thread at the end does not let go", async () => {
    const { box, grow, dragTo, pointerDown, end } = setup();
    await grow(200);
    await settle();
    await pointerDown();
    await dragTo(end() + 20, end() + 2, end() + 1);
    await grow(200);
    await glide();
    expect(box.scrollTop).toBeCloseTo(end(), 0);
  });

  /// The box beyond its end — an overscroll — eases back down, and every step
  /// of that settle is a step back while the box is at its end. Taken for the
  /// reader's, two of them stopped the following in the live log this rule came
  /// from.
  test("an overscroll settling back onto the end does not let go", async () => {
    const { box, grow, dragTo, end } = setup();
    await grow(200);
    await settle();
    await dragTo(end() + 20, end() + 8, end() - 4);
    await grow(200);
    await glide();
    expect(box.scrollTop).toBeCloseTo(end(), 0);
  });

  /// The case this rule was written for (`docs/65-stick-to-bottom.md`, SB-1e):
  /// a note steered into a running turn is read by a round and becomes a `steer`
  /// block in its place, and WebKit's scroll anchoring moves the position 459px
  /// up in one read with the thread's height unchanged. Not the reader's — and
  /// the following used to stop there for the rest of the turn.
  test("a block replaced at the end steps the box back, and the following holds", async () => {
    const { box, grow, userScrollsTo, end } = setup();
    await grow(0);
    await userScrollsTo(end());
    await userScrollsTo(box.scrollTop - 459);
    await grow(120);
    await glide();
    expect(box.scrollTop).toBeCloseTo(end(), 0);
  });

  /// A hand on the thread is a gesture the hook can see, so a step back after
  /// it is the reader's at once, without waiting for the second read.
  test("a step back right after a press on the thread lets go", async () => {
    const { box, grow, pointerDown, userScrollsTo, end } = setup();
    await grow(0);
    await userScrollsTo(end());
    await pointerDown();
    await userScrollsTo(400);
    await grow(200);
    expect(box.scrollTop).toBe(400);
  });

  /// The reader steered a note and then went up to read what came before: a
  /// round reading the note (it becomes a `steer` block and leaves the pending
  /// list) is not a send, and the thread must not drag them back down.
  test("a note the round has read does not drag the reader down", async () => {
    const { box, grow, userScrollsTo, wheelUp, show, end } = setup();
    await grow(200);
    await show({ sent: "u1", notes: ["n1"] }); // steered: the reader is looking at it
    await settle();
    expect(box.scrollTop).toBeCloseTo(end(), 0);
    await wheelUp();
    await userScrollsTo(300); // up to read the answer the note interrupted
    await show({ sent: "u1" }); // the round reads the note
    await settle(400);
    expect(box.scrollTop).toBe(300);
  });

  /// A note the reader steers is where they are looking, as a message they
  /// send is: the thread glides back to the end for it.
  test("a note just steered is followed again", async () => {
    const { box, grow, userScrollsTo, wheelUp, show, end } = setup();
    await grow(200);
    await wheelUp();
    await userScrollsTo(300);
    await show({ sent: "u1", notes: ["n1"] });
    await glide();
    expect(box.scrollTop).toBeCloseTo(end(), 0);
  });

  test("withdrawing the newest note does not re-send the older one", async () => {
    const { box, grow, wheelUp, userScrollsTo, show } = setup();
    await grow(0);
    await show({ notes: ["one", "two"] });
    await wheelUp();
    await userScrollsTo(180);
    await show({ notes: ["one"] });
    await grow(100);
    expect(box.scrollTop).toBe(180);
  });

  test("a wheel cancels an active glide before its next frame", async () => {
    const { box, grow, wheelUp, userScrollsTo } = setup();
    await grow(0);
    await grow(800);
    const before = box.scrollTop;
    await wheelUp();
    expect(box.scrollTop).toBe(before);
    await userScrollsTo(before - 30);
    await grow(300);
    expect(box.scrollTop).toBe(before - 30);
  });

  /// WebKit's scroll anchoring moved the box on its own when the pending note
  /// became a `steer` block — 459px up, with nobody asking — so the box carries
  /// no anchor while the thread follows: the glide writes the position, and
  /// the browser's move under a replaced block is the bounce at the moment a
  /// round reads the note (`docs/65-stick-to-bottom.md`, SB-1f). Away from the
  /// end nothing writes, and there the anchor is what keeps the text the reader
  /// is reading still while a block above it changes height.
  test("the thread's box keeps the browser's anchor only away from the end", async () => {
    const { box, grow, userScrollsTo, wheelUp, end } = setup();
    await grow(200);
    expect(box.style.overflowAnchor).toBe("none"); // following
    await wheelUp();
    await userScrollsTo(300); // away: a picture loads above, a tool card grows
    expect(box.style.overflowAnchor).toBe("auto");
    await userScrollsTo(end()); // back at the end, following again
    expect(box.style.overflowAnchor).toBe("none");
  });

  test("returning to the end picks following back up", async () => {
    const { box, grow, userScrollsTo, wheelUp, end } = setup();
    await grow(0);
    await wheelUp();
    await userScrollsTo(400);
    await grow(200);
    await userScrollsTo(end());
    await grow(100);
    await glide();
    expect(box.scrollTop).toBeCloseTo(end(), 0);
  });

  test("a shrink that clamps the reader onto the end resumes following", async () => {
    const { box, grow, shrink, wheelUp, end } = setup();
    await grow(0);
    await wheelUp();
    await shrink(650); // the end moves above the reader; the box is clamped onto it
    expect(box.scrollTop).toBe(end());
    await grow(100);
    await glide();
    expect(box.scrollTop).toBeCloseTo(end(), 0);
  });

  /// The composer shrank after a send: the box got taller, and the browser
  /// clamped `scrollTop` back with the content unchanged. Not the reader
  /// scrolling up — the follower observes the content alone and would read the
  /// step as one, stopping the following with the thread still at its end.
  test("a box grown under the reader does not let go of the end", async () => {
    const { box, grow, boxGrowsTo, end } = setup();
    await grow(200);
    await settle();
    await boxGrowsTo(400); // +100px of box, the clamp pulls scrollTop back
    await grow(300);
    await glide();
    expect(box.scrollTop).toBeCloseTo(end(), 0);
  });

  /// WebKit hands the position over late: a read can report a position the
  /// glide left a frame or two ago. One of ours, not the reader's — the
  /// library would take the step back for scrolling up and let go.
  test("a commit of our own write a frame late does not let go", async () => {
    const { box, grow, end } = setup();
    await grow(200);
    await settle();
    await grow(400); // the glide is on its way to the new end
    const written = box.scrollTop;
    await settle(20); // a frame or two more of writes
    box.scrollTop = written; // the event reads the earlier commit
    act(() => {
      box.dispatchEvent(new Event("scroll"));
    });
    await settle();
    await grow(400);
    await glide();
    expect(box.scrollTop).toBeCloseTo(end(), 0);
  });

  /// The glide writes every frame and the browser reports each write, so a
  /// read of ours is the frame before, not the whole stream behind it. A drag
  /// that lands where the glide passed must still let go.
  test("a drag inside the ground the glide covered lets go", async () => {
    const { box, grow, dragTo } = setup();
    for (let i = 0; i < 20; i += 1) {
      await grow(30); // a word of the answer, over and over
      // The browser reports each write of the glide; this read stands in.
      act(() => {
        box.dispatchEvent(new Event("scroll"));
      });
      await settle(10);
    }
    const put = box.scrollTop;
    await dragTo(put - 100, put - 110); // a throw up through it
    const left = box.scrollTop;
    expect(left).toBeLessThan(put);
    await grow(30);
    expect(box.scrollTop).toBe(left);
  });

  /// Under load the commits come late one after another: the first is ours, and
  /// the next reports the write that followed it — a trail thrown away with
  /// every read would lose it and let go.
  test("a second late commit in a row does not let go", async () => {
    const { box, grow, end } = setup();
    await grow(200);
    await settle();
    await grow(600); // the glide is on its way
    const first = box.scrollTop;
    await settle(20);
    const second = box.scrollTop;
    await settle(20);
    for (const late of [first, second]) {
      box.scrollTop = late;
      act(() => {
        box.dispatchEvent(new Event("scroll"));
      });
      await settle();
    }
    await grow(400);
    await glide();
    expect(box.scrollTop).toBeCloseTo(end(), 0);
  });

  /// Opening a chat is not a read through it: the thread lands at its end at
  /// once, where a glide through a long history reads as a lag.
  test("an opened chat lands at the end at once", async () => {
    const { box, grow, userScrollsTo, end, openChat } = setup();
    await grow(0);
    await userScrollsTo(0);
    await openChat("another");
    expect(box.scrollTop).toBe(end());
  });

  /// Only the content's growth is followed; the box is observed as well, and
  /// only to hand its height to CSS (`--thread-space`) — the space the last turn
  /// asks for. What grows is still the content, which is what the follower
  /// chases.
  test("the box is watched for its height, the content for its growth", async () => {
    const { box, content } = setup();
    expect(resized.some((r) => r.target === content)).toBe(true);
    expect(resized.some((r) => r.target === box)).toBe(true);
  });

  test("unmount removes the hook's own listeners from the box", () => {
    const ops: { target: EventTarget; type: string; delta: number }[] = [];
    // The method lives on happy-dom's internal EventTarget prototype, which
    // the global EventTarget does not name — find its real owner by the chain.
    let owner: object = document.createElement("div");
    while (!Object.prototype.hasOwnProperty.call(owner, "addEventListener")) {
      owner = Object.getPrototypeOf(owner);
    }
    const proto = owner as { addEventListener: typeof EventTarget.prototype.addEventListener; removeEventListener: typeof EventTarget.prototype.removeEventListener };
    const realAdd = proto.addEventListener;
    const realRemove = proto.removeEventListener;
    proto.addEventListener = function (type: string, ...rest: unknown[]) {
      ops.push({ target: this, type, delta: 1 });
      return (realAdd as (...a: unknown[]) => void).call(this, type, ...rest);
    } as typeof realAdd;
    proto.removeEventListener = function (type: string, ...rest: unknown[]) {
      ops.push({ target: this, type, delta: -1 });
      return (realRemove as (...a: unknown[]) => void).call(this, type, ...rest);
    } as typeof realRemove;
    try {
      const rendered = setup();
      rendered.unmount();
      const balance = new Map<string, number>();
      for (const op of ops) {
        if (op.target !== rendered.box) continue;
        balance.set(op.type, (balance.get(op.type) ?? 0) + op.delta);
      }
      expect([...balance.keys()].sort()).toEqual(["keydown", "pointerdown", "scroll", "wheel"]);
      expect([...balance.values()].every((n) => n === 0)).toBe(true);
    } finally {
      proto.addEventListener = realAdd;
      proto.removeEventListener = realRemove;
    }
  });
});

describe("the back-to-bottom button", () => {
  test("is hidden at the end and shown away from it", async () => {
    const { grow, userScrollsTo, end, queryByTitle } = setup();
    await grow(0);
    expect(queryByTitle("Back to the end of the conversation")).toBeNull();
    await userScrollsTo(400);
    expect(queryByTitle("Back to the end of the conversation")).not.toBeNull();
    await userScrollsTo(end());
    expect(queryByTitle("Back to the end of the conversation")).toBeNull();
  });

  test("a click glides back to the end, and following carries on", async () => {
    const { box, grow, userScrollsTo, end, queryByTitle, getByTitle } = setup();
    await grow(0);
    await userScrollsTo(400);
    fireEvent.click(getByTitle("Back to the end of the conversation"));
    // The reader has asked for the end: the button goes at once, not when the
    // glide arrives.
    expect(queryByTitle("Back to the end of the conversation")).toBeNull();
    // Mid-glide: the glide is on its way, not snapped to the end.
    await settle();
    expect(box.scrollTop).toBeGreaterThan(0);
    expect(box.scrollTop).toBeLessThan(end());
    await glide();
    expect(box.scrollTop).toBeCloseTo(end(), 0);
    expect(queryByTitle("Back to the end of the conversation")).toBeNull();
    await grow(100);
    await glide();
    expect(box.scrollTop).toBeCloseTo(end(), 0);
  });

  /// The button subscribes to the thread's end itself: the panel around it is
  /// the whole conversation, and showing or hiding it must not repaint that.
  test("showing and hiding it does not repaint the conversation", async () => {
    const { grow, userScrollsTo, end, painted: repaints } = setup();
    await grow(0);
    const before = repaints();
    await userScrollsTo(400);
    await userScrollsTo(end());
    expect(repaints()).toBe(before);
  });
});
