import { useEffect, useId, useLayoutEffect, useRef, useState, type InputHTMLAttributes, type KeyboardEvent } from "react";
import { Decoration, keymap, MatchDecorator, tooltips, ViewPlugin, type DecorationSet, type EditorView, type ViewUpdate } from "@codemirror/view";
import { Prec, type Extension } from "@codemirror/state";
import { t } from "../../../lib/ui/i18n";
import { acceptCompletion, autocompletion, closeCompletion, moveCompletionSelection, type CompletionContext, type CompletionResult } from "@codemirror/autocomplete";
import { pmCompletions, pmVariableAt, type PmScope } from "../../../lib/pages/http/pmCompletions";
import { windowsFrame } from "../../../lib/window/window";
import { matches } from "../../../lib/shortcuts";
import {
  VARIABLE,
  putVariable,
  variableAt,
  variableHints,
  variableParts,
  variableValue,
} from "../../../lib/pages/http/httpClient";

/** What a variable is said to be on hover: its value, or that nothing in scope has it. */
export const variableTitle = (name: string, value: string | null) =>
  name.startsWith("$")
    ? value === null
      ? t("ui.http.var_unknown_dynamic", { name })
      : t("ui.http.var_dynamic", { name, value })
    : value === null
      ? t("ui.http.var_unset", { name })
      : t("ui.http.var_value", { name, value });

/** What a path variable is said to be on hover: the value Params holds, or that it has none. */
export const pathTitle = (name: string, value: string | null) =>
  value === null ? t("ui.http.path_unset", { name: `:${name}` }) : t("ui.http.path_value", { name: `:${name}`, value });

/** `{{variables}}` in an editor, found or not, their value on hover. */
export function variableMarks(values: ReadonlyMap<string, string>): Extension {
  const decorator = new MatchDecorator({
    regexp: new RegExp(VARIABLE.source, "g"),
    decoration: (m) => {
      const value = variableValue(m[1], values);
      return Decoration.mark({ class: value === null ? "cm-variable missing" : "cm-variable", attributes: { title: variableTitle(m[1], value) } });
    },
  });
  return ViewPlugin.fromClass(
    class {
      decorations: DecorationSet;
      constructor(view: EditorView) {
        this.decorations = decorator.createDeco(view);
      }
      update(update: ViewUpdate) {
        this.decorations = decorator.updateDeco(update, this.decorations);
      }
    },
    { decorations: (plugin) => plugin.decorations },
  );
}

/**
 * The list a `{{` opens in an editor — the body — of the variables in scope, a
 * secret masked; picked, `{{name}}` replaces what was typed, the closer kept once.
 * Its keys by the registry, as the field's list has them.
 */
export function variableCompletion(values: ReadonlyMap<string, string>): Extension {
  const source = (context: CompletionContext) => {
    const at = context.matchBefore(/\{\{\s*[^{}\s]*/);
    if (!at) return null;
    return {
      from: at.from,
      filter: false,
      options: variableHints(values, variableAt(at.text, at.text.length)?.typed ?? "").map(({ name, value }) => ({
        label: `{{${name}}}`,
        detail: value,
        apply: (view: EditorView, _: unknown, from: number, to: number) => {
          const text = view.state.sliceDoc(from, Math.min(view.state.doc.length, to + 200));
          const put = putVariable(text, 0, to - from, name);
          view.dispatch({ changes: { from, to: from + text.length, insert: put.text }, selection: { anchor: from + put.caret } });
        },
      })),
    };
  };
  return completionList(source);
}

/**
 * An editor's list of `source`: drawn into the page's body, where the editor's box does not
 * cut it or what it says beside it, and moved, picked and closed by the registry's keys, as a
 * field's list is.
 */
export function completionList(source: (context: CompletionContext) => CompletionResult | null): Extension {
  return [
    autocompletion({ override: [source], icons: false, defaultKeymap: false, tooltipClass: () => "http-completions" }),
    tooltips({ parent: document.body }),
    COMPLETION_KEYS,
  ];
}

export const COMPLETION_KEYS = Prec.highest(
  keymap.of([
    {
      any: (view, e) =>
        matches(e, "httpVarNext")
          ? moveCompletionSelection(true)(view)
          : matches(e, "httpVarPrev")
            ? moveCompletionSelection(false)(view)
            : matches(e, "httpVarPick")
              ? acceptCompletion(view)
              : matches(e, "close") && closeCompletion(view),
    },
  ]),
);

/**
 * What a script's own editor offers as it is typed: Postman's `pm.*` (`pmApi.json`), what a
 * script running at `listen` has — the response only after it — each with its arguments and what it does.
 */
export function scriptCompletion(listen: "prerequest" | "test", variables: Record<PmScope, ReadonlyMap<string, string>>): Extension {
  const source = (context: CompletionContext) => {
    const before = context.state.sliceDoc(Math.max(0, context.pos - 2000), context.pos);
    // The name in `pm.environment.get('…`: that scope's variables, each by its value, a secret masked.
    const named = pmVariableAt(before);
    if (named) {
      return {
        from: context.pos - (before.length - named.from),
        validFor: /^[^'"`\\\n]*$/,
        options: [...variables[named.scope]].map(([name, value]) => ({ label: name, type: "variable", detail: value })),
      };
    }
    const found = pmCompletions(before, listen);
    if (!found) return null;
    return {
      from: context.pos - (before.length - found.from),
      validFor: /^[\w$]*$/,
      options: found.members.map((m) => ({ label: m.name, type: m.kind, detail: m.detail, info: m.info })),
    };
  };
  return completionList(source);
}

/**
 * Whether a one-line `input` pulls its own text along while a selection is dragged past its
 * edge: Chromium does, the Windows webview (WebView2) among them. WebKit scrolls a
 * `textarea` that way and an `input` not (bugs 74346, 119760), and on macOS it does not
 * even scroll the page at its edge (317717) — there the field is moved by the drag itself.
 */
export const FIELD_SCROLLS_ITSELF = windowsFrame;

/**
 * A text field whose `{{variables}}` are drawn found or not. A field cannot
 * colour part of its text, so while it holds a variable its own text is made
 * invisible and drawn again over it — the caret, the selection and the
 * field's look stay the field's. The value of each is on the field's hover.
 */
export function VarInput({ values, value, className, pathValues, ...field }: InputHTMLAttributes<HTMLInputElement> & { value: string; values: ReadonlyMap<string, string>; pathValues?: ReadonlyMap<string, string> }) {
  const input = useRef<HTMLInputElement>(null);
  const over = useRef<HTMLSpanElement>(null);
  const id = useId();
  // Where the caret is while the field has focus; `null` keeps the list closed.
  const [caret, setCaret] = useState<number | null>(null);
  const [active, setActive] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  const typing = caret === null || dismissed ? null : variableAt(value, caret);
  const hints = typing ? variableHints(values, typing.typed) : [];
  const picked = hints[Math.min(active, hints.length - 1)];
  // The hint the keys moved to stays in sight: `{{$` lists a hundred.
  const pickedAt = picked ? hints.indexOf(picked) : -1;
  useEffect(() => {
    if (pickedAt >= 0) document.getElementById(`${id}-${pickedAt}`)?.scrollIntoView({ block: "nearest" });
  }, [id, pickedAt]);
  // The caret a pick leaves, set once React has put the new text in.
  const after = useRef<number | null>(null);
  useLayoutEffect(() => {
    if (after.current === null || !input.current) return;
    input.current.setSelectionRange(after.current, after.current);
    setCaret(after.current);
    after.current = null;
  });
  // Put in as typing would be — the field's own onChange gets it — so every caller takes it as it takes a key.
  const pick = (name: string) => {
    if (!typing || caret === null || !input.current) return;
    const put = putVariable(value, typing.from, caret, name);
    after.current = put.caret;
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")?.set?.call(input.current, put.text);
    input.current.dispatchEvent(new Event("input", { bubbles: true }));
  };
  const keyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (picked) {
      const moves = matches(e, "httpVarNext") ? 1 : matches(e, "httpVarPrev") ? -1 : 0;
      if (moves) {
        e.preventDefault();
        return setActive((active + moves + hints.length) % hints.length);
      }
      if (matches(e, "httpVarPick")) {
        e.preventDefault();
        return pick(picked.name);
      }
      if (matches(e, "close")) {
        e.stopPropagation();
        return setDismissed(true);
      }
    }
    field.onKeyDown?.(e);
  };
  const parts = variableParts(value, values, pathValues);
  const marked = parts.some((part) => part.variable || part.path);
  // The drawn text sits where the field's would: its font, padding and border, and where it is scrolled to.
  const follow = () => {
    if (input.current && over.current) over.current.scrollLeft = input.current.scrollLeft;
  };
  useLayoutEffect(() => {
    if (!input.current || !over.current) return;
    const s = getComputedStyle(input.current);
    Object.assign(over.current.style, {
      fontFamily: s.fontFamily,
      fontSize: s.fontSize,
      fontWeight: s.fontWeight,
      letterSpacing: s.letterSpacing,
      color: s.color,
      textDecorationLine: s.textDecorationLine,
      paddingTop: s.paddingTop,
      paddingRight: s.paddingRight,
      paddingBottom: s.paddingBottom,
      paddingLeft: s.paddingLeft,
      borderTopWidth: s.borderTopWidth,
      borderRightWidth: s.borderRightWidth,
      borderBottomWidth: s.borderBottomWidth,
      borderLeftWidth: s.borderLeftWidth,
    });
    follow();
  });
  // A selection dragged past the field's edge pulls the text under it along, so that what
  // the drag reaches is what the drag shows. Only the field is moved here, and never the
  // selection: the browser's drag owns that, and a range written back into it comes out
  // from the wrong end — the next move takes its anchor to be where the range says.
  const drag = useRef<{ at: number } | null>(null);
  const [dragging, setDragging] = useState(false);
  useLayoutEffect(() => {
    const el = input.current;
    if (!dragging || !el || FIELD_SCROLLS_ITSELF) return;
    let frame = requestAnimationFrame(function step() {
      const held = drag.current;
      if (held) {
        const box = el.getBoundingClientRect();
        const out = held.at < box.left ? held.at - box.left : held.at > box.right ? held.at - box.right : 0;
        // Faster the further out the pointer is — a scroll at an edge, not a step.
        const by = Math.sign(out) * Math.min(24, Math.max(4, Math.abs(out) / 3));
        if (by !== 0) el.scrollLeft = Math.max(0, Math.min(el.scrollLeft + by, el.scrollWidth - el.clientWidth));
      }
      frame = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(frame);
  }, [dragging]);
  // Where the pointer is, taken from the window: dragging a selection past the field's edge
  // takes it out of the field, and a pointer up out there ends the drag all the same.
  useEffect(() => {
    if (!dragging) return;
    const moved = (e: PointerEvent) => {
      if (drag.current) drag.current.at = e.clientX;
    };
    const letGo = () => {
      drag.current = null;
      setDragging(false);
    };
    window.addEventListener("pointermove", moved);
    window.addEventListener("pointerup", letGo);
    window.addEventListener("pointercancel", letGo);
    return () => {
      window.removeEventListener("pointermove", moved);
      window.removeEventListener("pointerup", letGo);
      window.removeEventListener("pointercancel", letGo);
    };
  }, [dragging]);
  const title = parts.flatMap((part) => (part.variable ? [variableTitle(part.variable.name, part.variable.value)] : part.path ? [pathTitle(part.path.name, part.path.value)] : [])).join("\n");
  return (
    <span className="http-var-field">
      <input
        {...field}
        ref={input}
        value={value}
        title={title || field.title}
        className={`${className ?? ""}${marked ? " http-var-hidden" : ""}`}
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={!!picked}
        aria-controls={picked ? `${id}-list` : undefined}
        aria-activedescendant={picked ? `${id}-${hints.indexOf(picked)}` : undefined}
        autoComplete="off"
        onChange={(e) => {
          field.onChange?.(e);
          setCaret(e.target.selectionStart);
          setActive(0);
          setDismissed(false);
        }}
        onKeyDown={keyDown}
        onBlur={(e) => {
          setCaret(null);
          field.onBlur?.(e);
        }}
        onScroll={follow}
        onPointerDown={(e) => {
          field.onPointerDown?.(e);
          if (e.button !== 0) return;
          // Where the pointer is until it is let go; the text it drags is the field's own.
          drag.current = { at: e.clientX };
          setDragging(true);
        }}
        onSelect={(e) => {
          follow();
          setCaret(e.currentTarget.selectionStart);
        }}
        onKeyUp={follow}
      />
      {picked && (
        <div className="http-var-list" role="listbox" id={`${id}-list`} aria-label={t("ui.http.variables")}>
          {hints.map((hint, i) => (
            <div
              key={hint.name}
              id={`${id}-${i}`}
              role="option"
              aria-selected={hint === picked}
              className={`http-var-option${hint === picked ? " active" : ""}`}
              // Picked without taking the focus from the field.
              onPointerDown={(e) => {
                e.preventDefault();
                pick(hint.name);
              }}
            >
              <span className="http-mono">{`{{${hint.name}}}`}</span>
              <span className="http-var-value">{hint.value}</span>
            </div>
          ))}
        </div>
      )}
      {marked && (
        <span ref={over} className="http-var-over" aria-hidden="true">
          <span className="http-var-line">
            {parts.map((part, i) =>
              part.variable ? (
                <span key={i} className={`http-var${part.variable.value === null ? " missing" : ""}`}>
                  {part.text}
                </span>
              ) : part.path ? (
                <span key={i} className={`http-var http-path${part.path.value === null ? " missing" : ""}`}>
                  {part.text}
                </span>
              ) : (
                part.text
              ),
            )}
          </span>
        </span>
      )}
    </span>
  );
}

