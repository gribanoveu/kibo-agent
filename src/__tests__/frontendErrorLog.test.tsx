import { afterAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { render, screen, waitFor } from "@testing-library/react";

// The window's own failures: what the two global listeners send to the log,
// and the card the ErrorBoundary keeps where a blank window would be.

const calls: { command: string; args: unknown }[] = [];
let failAppend = false;

mock.module("@tauri-apps/api/core", () => ({
  invoke: (command: string, args?: unknown) => {
    calls.push({ command, args });
    if (command === "logs_path") return Promise.resolve("/home/u/.kibo/logs.db");
    if (failAppend) return Promise.reject(new Error("disk full"));
    return Promise.resolve(null);
  },
  transformCallback: (callback: unknown) => callback,
}));

(window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
afterAll(() => {
  delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
});

const { errorEntry, rejectionEntry, reportFrontendError, watchFrontendErrors } = await import("../lib/window/frontendLog");
const { ErrorBoundary } = await import("../components/ui/ErrorBoundary");

/** What the log was sent: one entry per call of the backend's command. */
const logged = () =>
  calls.filter((c) => c.command === "frontend_log_append").map((c) => (c.args as { error: Record<string, unknown> }).error);

// Installed once, as the window installs it: on `window`, before anything renders.
watchFrontendErrors();

beforeEach(() => {
  calls.length = 0;
  failAppend = false;
});

describe("what the global listeners report", () => {
  test("an uncaught error goes to the log with the script and the place the browser named", async () => {
    const thrown = new Error("boom");
    const event = Object.assign(new Event("error"), {
      message: "boom",
      error: thrown,
      filename: "index-abc.js",
      lineno: 7,
      colno: 9,
    });
    window.dispatchEvent(event);

    await waitFor(() => expect(logged().length).toBe(1));
    expect(logged()[0]).toEqual({
      kind: "error",
      message: "boom",
      stack: thrown.stack,
      source: "index-abc.js",
      line: 7,
      column: 9,
    });
  });

  test("a promise nobody caught goes to the log too", async () => {
    const reason = new Error("no answer");
    window.dispatchEvent(Object.assign(new Event("unhandledrejection"), { reason }));

    await waitFor(() => expect(logged().length).toBe(1));
    expect(logged()[0]).toEqual({ kind: "rejection", message: "no answer", stack: reason.stack });
  });

  /// A rejection may carry anything: a string, an object, even one that will
  /// not stringify. All of them reach the log as a message, none throws.
  test("a rejection that is not an Error still says what it carried", () => {
    expect(rejectionEntry("just a string")).toEqual({ kind: "rejection", message: "just a string", stack: undefined });
    expect(rejectionEntry({ code: 42 })).toEqual({ kind: "rejection", message: '{"code":42}', stack: undefined });
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(rejectionEntry(circular).message).toBe("[object Object]");
    expect(rejectionEntry(undefined).message).toBe("undefined");
    // A value `String` cannot take either: no prototype, and a `toJSON` that
    // throws. It must not take the listener down — the row says what it was.
    const nasty = Object.assign(Object.create(null) as object, {
      toJSON() {
        throw new Error("toJSON blew up");
      },
    });
    expect(rejectionEntry(nasty)).toEqual({ kind: "rejection", message: "[object Object]", stack: undefined });
  });

  /// The event's own words are what is kept: an `error` whose `error` is not an
  /// Error still has a message, and no stack to give.
  test("an error event without an Error behind it keeps its message", () => {
    const event = Object.assign(new Event("error"), { message: "Script error.", error: null, filename: "", lineno: 0, colno: 0 });
    expect(errorEntry(event as unknown as ErrorEvent)).toEqual({
      kind: "error",
      message: "Script error.",
      stack: undefined,
      source: undefined,
      line: undefined,
      column: undefined,
    });
  });
});

describe("the log that cannot be written", () => {
  test("a failed append is dropped rather than raised at the broken window", async () => {
    failAppend = true;
    await reportFrontendError({ kind: "error", message: "boom" });
    expect(logged().length).toBe(1);
  });

  test("outside the app there is no backend, so nothing is called", async () => {
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
    try {
      await reportFrontendError({ kind: "error", message: "boom" });
      expect(calls).toEqual([]);
    } finally {
      (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__ = {};
    }
  });
});

describe("the error boundary", () => {
  function Boom(): never {
    throw new Error("render boom");
  }

  function ThrowsNull(): never {
    throw null;
  }

  function ThrowsString(): never {
    throw "just a string";
  }

  function ThrowsUnprintable(): never {
    throw Object.assign(Object.create(null) as object, { code: 500 });
  }

  test("children draw while nothing has thrown", () => {
    render(
      <ErrorBoundary>
        <p>the interface</p>
      </ErrorBoundary>,
    );
    expect(screen.getByText("the interface")).toBeTruthy();
    expect(calls).toEqual([]);
  });

  /// The whole point: React 19 unmounts the tree on an exception, so without
  /// the boundary the window held nothing but its traffic lights.
  test("a render that throws keeps a card that says so, and names the log", async () => {
    const quiet = spyOn(console, "error").mockImplementation(() => {});
    try {
      render(
        <ErrorBoundary>
          <Boom />
        </ErrorBoundary>,
      );

      await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
      const card = screen.getByRole("alert");
      expect(card.textContent).toContain("Something went wrong");
      expect(card.textContent).toContain("render boom");
      expect(screen.getByText("Reload")).toBeTruthy();
      await waitFor(() => expect(card.textContent).toContain("/home/u/.kibo/logs.db"));
    } finally {
      quiet.mockRestore();
    }
  });

  test("the render failure is logged with the React component stack, which the browser's event never has", async () => {
    const quiet = spyOn(console, "error").mockImplementation(() => {});
    try {
      render(
        <ErrorBoundary>
          <Boom />
        </ErrorBoundary>,
      );

      await waitFor(() => expect(logged().length).toBe(1));
      const sent = logged()[0];
      expect(sent.kind).toBe("render");
      expect(sent.message).toBe("render boom");
      expect(String(sent.stack)).toContain("ErrorBoundary");
      expect(String(sent.stack)).toContain("render boom");
    } finally {
      quiet.mockRestore();
    }
  });

  /// React hands `componentDidCatch` what was thrown, not the Error that
  /// `getDerivedStateFromError` made of it: a `throw null` must not crash the
  /// lifecycle itself, or React unmounts the boundary with the rest of the tree.
  test("a component that throws null keeps the card, and the log says what was thrown", async () => {
    const quiet = spyOn(console, "error").mockImplementation(() => {});
    try {
      render(
        <ErrorBoundary>
          <ThrowsNull />
        </ErrorBoundary>,
      );

      await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
      expect(screen.getByRole("alert").textContent).toContain("Something went wrong");
      await waitFor(() => expect(logged().length).toBe(1));
      const sent = logged()[0];
      expect(sent.kind).toBe("render");
      expect(sent.message).toBe("null");
    } finally {
      quiet.mockRestore();
    }
  });

  /// A thrown string or object has no `message` to read: an entry without one
  /// the backend refuses, and the failure is in no log at all.
  test("a component that throws a string is logged with its message, as an Error would be", async () => {
    const quiet = spyOn(console, "error").mockImplementation(() => {});
    try {
      render(
        <ErrorBoundary>
          <ThrowsString />
        </ErrorBoundary>,
      );

      await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
      expect(screen.getByRole("alert").textContent).toContain("just a string");
      await waitFor(() => expect(logged().length).toBe(1));
      const sent = logged()[0];
      expect(sent.kind).toBe("render");
      expect(sent.message).toBe("just a string");
      expect(String(sent.stack)).toContain("ErrorBoundary");
    } finally {
      quiet.mockRestore();
    }
  });

  /// A thrown value with no prototype makes `String(value)` throw. Inside the
  /// boundary's own render that takes the boundary down with the tree — the
  /// blank window the boundary exists to prevent.
  test("a value that will not stringify still leaves the card, and a message to log", async () => {
    const quiet = spyOn(console, "error").mockImplementation(() => {});
    try {
      render(
        <ErrorBoundary>
          <ThrowsUnprintable />
        </ErrorBoundary>,
      );

      await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
      expect(screen.getByRole("alert").textContent).toContain("Something went wrong");
      await waitFor(() => expect(logged().length).toBe(1));
      const sent = logged()[0];
      expect(sent.kind).toBe("render");
      expect(sent.message).toBe("[object Object]");
    } finally {
      quiet.mockRestore();
    }
  });
});
