import { useEffect, useMemo, useReducer, useRef, useState } from "react";
import { type FileTarget, fileWrite } from "../../lib/workspace/git";
import { onWindowClose } from "../../lib/window/window";

/**
 * The viewer's tabs, in the order they were opened, and the one showing.
 * `preview` is the tab a single click opened, which the next single click
 * reuses — clicking down a list leaves one tab, not one per file — until it
 * is pinned by a double click.
 */
export type OpenFiles = { files: FileTarget[]; active: FileTarget | null; preview: FileTarget | null };

type Action =
  | { kind: "open"; target: FileTarget; pin: boolean }
  | { kind: "pin"; target: FileTarget }
  | { kind: "close"; target: FileTarget }
  | { kind: "closeAll" };

/** The same file on the same side: one tab, however often it is opened. */
export const sameFile = (a: FileTarget, b: FileTarget) => a.path === b.path && a.side === b.side;

/**
 * The file `step` places from `current` in `list`, going round at the ends.
 * From a file not in the list, forward is the first and back the last.
 */
export function stepThrough(list: FileTarget[], current: FileTarget, step: 1 | -1): FileTarget | null {
  if (list.length === 0) return null;
  const at = list.findIndex((f) => sameFile(f, current));
  if (at < 0) return step > 0 ? list[0] : list[list.length - 1];
  return list[(at + step + list.length) % list.length];
}

const none: OpenFiles = { files: [], active: null, preview: null };
const unpin = (preview: FileTarget | null, target: FileTarget) => (preview && sameFile(preview, target) ? null : preview);

/**
 * Opening a file already open shows its tab, and pins it if asked. A new file
 * opened to pin gets a tab of its own; opened with a single click it takes
 * the preview tab's place. Closing the tab showing moves to the one after it,
 * or before it when it was the last.
 */
export function openFilesReducer(state: OpenFiles, action: Action): OpenFiles {
  switch (action.kind) {
    case "open": {
      const open = state.files.find((f) => sameFile(f, action.target));
      if (open) return { ...state, active: open, preview: action.pin ? unpin(state.preview, open) : state.preview };
      const target = action.target;
      if (action.pin) return { ...state, files: [...state.files, target], active: target };
      const files = state.preview
        ? state.files.map((f) => (sameFile(f, state.preview!) ? target : f))
        : [...state.files, target];
      return { files, active: target, preview: target };
    }
    case "pin":
      return { ...state, preview: unpin(state.preview, action.target) };
    case "close": {
      const at = state.files.findIndex((f) => sameFile(f, action.target));
      if (at < 0) return state;
      const files = state.files.filter((_, i) => i !== at);
      const showing = state.active && sameFile(state.active, action.target);
      return {
        files,
        active: showing ? (files[at] ?? files[at - 1] ?? null) : state.active,
        preview: unpin(state.preview, action.target),
      };
    }
    case "closeAll":
      return none;
  }
}

/**
 * An edit not saved yet, by the file it is for: closing its tab, switching
 * layouts or folders keeps it, and opening the file again shows it. `base` is
 * the file as it was on disk when the edit began — what saving checks the
 * disk against — or `null` once the user chose to keep an edit of a file
 * deleted since.
 */
export type Draft = { base: string | null; text: string };

type DraftAction =
  | { kind: "edit"; key: string; base: string | null; text: string }
  | { kind: "rebase"; key: string; base: string | null }
  | { kind: "drop"; key: string };

/** An editor hands its text back with `\n`; the file on disk may have `\r\n`. */
export const sameText = (base: string | null, text: string) => base !== null && base.replace(/\r\n/g, "\n") === text;

/**
 * The tabs on screen and the other layout's, put away: the IDE layout and the
 * chat's each keep their own, and switching swaps them. A folder opened
 * elsewhere empties both — "Close all" only the ones on screen. Drafts are
 * kept through all of it, each under its folder and path.
 */
type Viewer = { shown: OpenFiles; other: OpenFiles; drafts: Record<string, Draft> };

export function viewerReducer(state: Viewer, action: Action | DraftAction | { kind: "swap" } | { kind: "reset" }): Viewer {
  // What changes nothing returns the state it was given: the drafts live in
  // `App`, and every blur of the editor passes its text up.
  const without = (key: string) => {
    if (!(key in state.drafts)) return state;
    const { [key]: _, ...drafts } = state.drafts;
    return { ...state, drafts };
  };
  switch (action.kind) {
    case "swap":
      return { ...state, shown: state.other, other: state.shown };
    case "reset":
      return { ...state, shown: none, other: none };
    // An edit back to what is on disk is no edit: the file reads as saved.
    case "edit": {
      // Not `??`: a draft kept over a file deleted since has `null` for its base.
      const base = action.key in state.drafts ? state.drafts[action.key].base : action.base;
      if (sameText(base, action.text)) return without(action.key);
      if (state.drafts[action.key]?.text === action.text) return state;
      return { ...state, drafts: { ...state.drafts, [action.key]: { base, text: action.text } } };
    }
    case "rebase": {
      const draft = state.drafts[action.key];
      if (!draft) return state;
      if (sameText(action.base, draft.text)) return without(action.key);
      return { ...state, drafts: { ...state.drafts, [action.key]: { ...draft, base: action.base } } };
    }
    case "drop":
      return without(action.key);
    default: {
      const shown = openFilesReducer(state.shown, action);
      return shown === state.shown ? state : { ...state, shown };
    }
  }
}

/** A draft's key: the same path in another folder is another file. */
export const draftKey = (workspace: string | null, path: string) => `${workspace ?? ""}\0${path}`;

/**
 * The lines a link asked the viewer to show. Not part of the tab — `a.ts:12`
 * and `a.ts:40` are one tab — and `seq` makes the same place asked again a
 * new ask, so a second click scrolls back to it.
 */
export type Reveal = { path: string; line: number; endLine: number; seq: number };
/** How long the lines shown stay lit; the CSS fades them over the same time. */
export const REVEAL_MS = 1600;

/** The files open in the viewer beside the chat; a folder opened elsewhere closes them all. */
export function useOpenFiles(workspace: string | null) {
  const [state, dispatch] = useReducer(viewerReducer, { shown: none, other: none, drafts: {} });
  const [reveal, setReveal] = useState<Reveal | null>(null);
  const asked = useRef(0);
  useEffect(() => {
    dispatch({ kind: "reset" });
    setReveal(null);
  }, [workspace]);
  // Another file showing is done with the place: coming back to this one
  // later does not jump to it again.
  const activePath = state.shown.active?.path;
  useEffect(() => setReveal((r) => (r && r.path !== activePath ? null : r)), [activePath]);
  // Stable, so a callback built on them does not re-render every answer.
  const actions = useMemo(
    () => ({
      /** A single click previews; `pin`, from a double click, keeps the tab. */
      open: (target: FileTarget, pin = false) => dispatch({ kind: "open", target, pin }),
      /** A file a link names, scrolled to its lines if the link has them. */
      openAt: ({ path, line, endLine }: FileLink) => {
        dispatch({ kind: "open", target: { path, side: "worktree" }, pin: false });
        setReveal(line ? { path, line, endLine: endLine ?? line, seq: ++asked.current } : null);
      },
      pin: (target: FileTarget) => dispatch({ kind: "pin", target }),
      close: (target: FileTarget) => dispatch({ kind: "close", target }),
      closeAll: () => dispatch({ kind: "closeAll" }),
      /** Shows the other layout's tabs, putting these away until the next swap. */
      swap: () => dispatch({ kind: "swap" }),
    }),
    [],
  );
  // Closing the window saves the folder's edits first; one that cannot be
  // saved keeps it open, once, on its tab — `leaving` is that once. While the
  // viewer is on screen it does this itself: it has the editor's newest text
  // and the save under way. Without it the drafts are written from here, as
  // they outlive it — a layout or mode switched to, a window too narrow.
  const [leaving, setLeaving] = useState(false);
  const viewerClose = useRef<(() => Promise<boolean>) | null>(null);
  const latest = useRef({ drafts: state.drafts, workspace, leaving });
  latest.current = { drafts: state.drafts, workspace, leaving };
  useEffect(
    () =>
      onWindowClose(async () => {
        if (viewerClose.current) return viewerClose.current();
        const { drafts, workspace, leaving } = latest.current;
        if (leaving) return false;
        const prefix = draftKey(workspace, "");
        let kept: string | null = null;
        for (const [key, { base, text }] of Object.entries(drafts)) {
          if (!key.startsWith(prefix)) continue;
          const path = key.slice(prefix.length);
          const saved = await fileWrite(workspace ?? "", path, base, text).then((done) => done.kind === "saved", () => false);
          if (saved) dispatch({ kind: "drop", key });
          else kept ??= path;
        }
        if (kept === null) return false;
        setLeaving(true);
        dispatch({ kind: "open", target: { path: kept, side: "worktree" }, pin: true });
        return true;
      }),
    [],
  );
  const closing = useMemo(
    () => ({
      setLeaving,
      /** The viewer's own save on closing, while it is on screen; returns the unsubscribe. */
      whileShown: (handler: () => Promise<boolean>) => {
        viewerClose.current = handler;
        return () => void (viewerClose.current === handler && (viewerClose.current = null));
      },
    }),
    [],
  );
  // This folder's drafts by path, and what changes them.
  const edits = useMemo(() => {
    const prefix = draftKey(workspace, "");
    const drafts: Record<string, Draft> = {};
    for (const [key, draft] of Object.entries(state.drafts)) {
      if (key.startsWith(prefix)) drafts[key.slice(prefix.length)] = draft;
    }
    return {
      drafts,
      /** `base` is the file on disk now; a draft already begun keeps its own. */
      edit: (path: string, base: string | null, text: string) =>
        dispatch({ kind: "edit", key: draftKey(workspace, path), base, text }),
      /** Keeps the edit over what is on disk now: the next save writes over it. */
      rebase: (path: string, base: string | null) => dispatch({ kind: "rebase", key: draftKey(workspace, path), base }),
      drop: (path: string) => dispatch({ kind: "drop", key: draftKey(workspace, path) }),
      /** The window was kept open over an edit not saved: the next close leaves it. */
      leaving,
      ...closing,
    };
  }, [state.drafts, workspace, leaving, closing]);
  return { ...state.shown, ...actions, edits, reveal };
}

export type Edits = ReturnType<typeof useOpenFiles>["edits"];

/** A file of the open folder and, if the link named one, the lines in it. */
export type FileLink = { path: string; line?: number; endLine?: number };

/**
 * The file a link in an answer names — `src/a.ts`, `./src/a.ts`, the absolute
 * path, `file://` — or `null` for one outside the open folder. Its lines come
 * apart from it: `:42`, `:42-50`, `:42:7` (the column is dropped), `#L42`,
 * `#L42-L50`. Any other `#…` is dropped.
 */
export function fileLink(link: string, workspace: string): FileLink | null {
  let rest = link.replace(/^file:\/\//, "");
  let lines: [string, string | undefined] | null = null;
  const hash = rest.indexOf("#");
  if (hash >= 0) {
    const m = /^L(\d+)(?:C\d+)?(?:-L?(\d+))?/.exec(rest.slice(hash + 1));
    if (m) lines = [m[1], m[2]];
    rest = rest.slice(0, hash);
  }
  const colon = /:(\d+)(?:-(\d+))?(?::\d+)*$/.exec(rest);
  if (colon) {
    lines ??= [colon[1], colon[2]];
    rest = rest.slice(0, colon.index);
  }
  const path = filePath(rest, workspace);
  if (path === null) return null;
  const line = lines ? Number(lines[0]) : 0;
  if (line < 1) return { path };
  const end = Number(lines![1] ?? 0);
  return end > line ? { path, line, endLine: end } : { path, line };
}

function filePath(link: string, workspace: string): string | null {
  let path = link;
  try {
    path = decodeURIComponent(path);
  } catch {
    return null;
  }
  const root = workspace.replace(/\/+$/, "") + "/";
  if (path.startsWith(root)) path = path.slice(root.length);
  const parts = path.split("/").filter((part) => part !== "" && part !== ".");
  if (path.startsWith("/") || parts.length === 0 || parts.includes("..")) return null;
  return parts.join("/");
}
