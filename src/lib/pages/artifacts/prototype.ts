import { t } from "../../ui/i18n";
import { invoke } from "@tauri-apps/api/core";
import { requireBackend } from "../../ui/backend";
import { opensTurn, type Block, type CanvasComment } from "../../chatTurnReducer";
import type { ImagePart } from "../../chat/images";
import { windowsFrame } from "../../window/window";

// A Prototype chat's pages (docs/31-prototype-role.md). What was presented is
// not state of its own: it is the chat's `present` calls the backend kept —
// their results say which page and which version — so the transcript, saved
// with the chat, is the list.

/** One `present` call that kept a version. */
export type Presented = { version: number; path: string; title: string; focus?: string };

/** Only the three keys forwarded by the slide sandbox can change the page. */
export function slideStep(key: unknown) {
  if (key === "ArrowLeft") return -1;
  if (key === "ArrowRight" || key === " ") return 1;
  return 0;
}

export type CanvasLayout = Record<string, { x: number; y: number }>;
export type PrototypeCanvas = {
  kind: "mobile" | "web" | "deck" | null;
  frames: {
    id: string;
    title: string;
    statusBar: "light" | "dark" | null;
    modules: string[];
    revision: string;
    path: string;
    position: CanvasLayout[string];
  }[];
  edges: { from: string; to: string }[];
  errors: string[];
};

/** The transcript also identifies the working page after a restore. */
export function prototypeCanvas(chatId: string, version: number | null = null, page?: Pick<Presented, "path" | "title">): Promise<PrototypeCanvas> {
  requireBackend();
  const legacy = page ? { path: page.path, title: page.title } : null;
  return invoke<PrototypeCanvas>("prototype_canvas", { chatId, version, legacy });
}

export function savePrototypeLayout(chatId: string, layout: CanvasLayout): Promise<void> {
  requireBackend();
  return invoke<void>("prototype_layout_save", { chatId, layout });
}

/** The page a settled `present` call showed; `null` for any other block, or one refused. */
export function presentedOf(block: Block): Presented | null {
  if (block.kind !== "tool" || block.name !== "present" || block.status !== "done") return null;
  const result = block.result as { result?: string; version?: unknown; path?: unknown; title?: unknown; focus?: unknown } | undefined;
  if (result?.result !== "presented" || typeof result.version !== "number" || typeof result.path !== "string") return null;
  const focus = typeof result.focus === "string" ? { focus: result.focus } : {};
  return { ...focus, version: result.version, path: result.path, title: typeof result.title === "string" ? result.title : result.path };
}

/**
 * Every version the chat kept, oldest first: what the model presented, and
 * what a restore made — the version put back, and the folder as it was before
 * when that had not been kept.
 */
export function versionsOf(blocks: Block[]): Presented[] {
  const versions: Presented[] = [];
  for (const block of blocks) {
    const presented = presentedOf(block);
    // Presented again unchanged, a page is the version it already was: one
    // entry, named as it was last.
    const again = presented ? versions.findIndex((v) => v.version === presented.version) : -1;
    if (presented && again >= 0) versions[again] = presented;
    else if (presented) versions.push(presented);
    if (block.kind !== "restored") continue;
    const from = versions.find((v) => v.version === block.from);
    const path = from?.path ?? versions[versions.length - 1]?.path ?? "index.html";
    const last = versions[versions.length - 1]?.path ?? path;
    if (block.before !== null) versions.push({ version: block.before, path: last, title: t("ui.proto.version.before", { version: block.from }) });
    versions.push({ version: block.version, path, title: t("ui.proto.version.restored", { version: block.from }) });
  }
  return versions;
}

/**
 * What the model is told with the next message when the user restored the
 * folder since their last one — what it remembers of the files is out of
 * date. `null` when nothing was restored since.
 */
export function restoreNote(blocks: Block[]): string | null {
  const lastUser = blocks.map((b) => b.kind).lastIndexOf("user");
  const restored = blocks.slice(lastUser + 1).filter((b): b is Extract<Block, { kind: "restored" }> => b.kind === "restored");
  const last = restored[restored.length - 1];
  if (!last) return null;
  return `[The user restored the chat's folder to version ${last.from} (now kept as version ${last.version}). The files are not what you last saw: read them before you edit them.]`;
}

/** Calls that change the working folder: each done one is a reason to draw it again. */
const CHANGES_FILES = new Set(["writeFile", "editFile", "delete", "move"]);

/** How many times the working folder has changed in the transcript — a key that moves with every edit. */
export function edits(blocks: Block[]): number {
  return blocks.filter((block) => block.kind === "tool" && block.status === "done" && CHANGES_FILES.has(block.name)).length;
}

/**
 * Where the preview loads `path` from: the working folder (`version` null) or
 * a presented version. The scheme's address is the platform's — Windows
 * serves an app's scheme as `http://<scheme>.localhost`.
 */
export function pageUrl(chatId: string, version: number | null, path: string, windows = windowsFrame): string {
  const root = windows ? "http://artifact.localhost" : "artifact://localhost";
  const where = version === null ? "files" : `versions/${version}`;
  return `${root}/${encodeURIComponent(chatId)}/${where}/${path.split("/").map(encodeURIComponent).join("/")}`;
}

/** What restoring a version did: mirrors `domain::pages::prototype::Restored`. */
export type Restored = { from: number; version: number; before: number | null };

/** Puts the chat's folder back to `version`; the result is a new version, and nothing is lost. */
export async function restorePrototype(chatId: string, version: number): Promise<Restored> {
  requireBackend();
  return invoke<Restored>("prototype_restore", { chatId, version });
}

/** Shows the chat's working folder in Finder or Explorer. */
export async function revealPrototype(chatId: string): Promise<void> {
  requireBackend();
  return invoke<void>("prototype_reveal", { chatId });
}

/**
 * Saves `page` — of the working folder (`version` null) or of a version — as
 * one HTML file at `path`, the libraries inside it: it opens in any browser,
 * from disk, with no network.
 */
export async function exportPrototype(chatId: string, version: number | null, page: string, path: string): Promise<void> {
  requireBackend();
  return invoke<void>("prototype_export", { chatId, version, page, path });
}

/** An element the user pointed at on a page in the preview, to ask for a change to it alone. */
export type Discussion = CanvasComment & {
  id: string;
  status: "draft" | "running" | "sent";
  reply?: string;
  shared?: boolean;
};

// Walk one turn at a time. Never attach a later turn's answer to an older pin.
export function canvasDiscussions(blocks: Block[], running: boolean): Discussion[] {
  const result: Discussion[] = [];
  let message: Extract<Block, { kind: "message" }> | undefined;
  for (let i = blocks.length - 1; i >= 0; i--) {
    const block = blocks[i];
    if (block.kind === "message" && !message && !running) message = block;
    if (!opensTurn(block)) continue;
    const pins = block.kind === "user" ? block.canvasComments ?? [] : [];
    if (block.kind === "user" && pins.length) {
      const answer = message && block.canvasReplyId === message.id ? message.text.trim() : "";
      const replies = new Map<number, string>();
      for (const line of answer.split("\n")) {
        const match = /^\s*#(\d+)\s*(?:—|:|-)\s*(.+)/.exec(line);
        if (match) replies.set(Number(match[1]), match[2]);
      }
      for (const pin of pins) {
        const specific = replies.get(pin.number);
        result.push({
          ...pin, id: block.id + "/" + pin.number, status: running ? "running" : "sent",
          reply: specific ?? (replies.size ? undefined : answer || undefined),
          shared: !replies.size && pins.length > 1,
        });
      }
    }
    running = false;
    message = undefined;
  }
  return result;
}

export type Pointed = {
  page: string;
  selector: string;
  html: string;
  text: string;
  frame?: string;
  version?: number;
  anchor?: string;
  source?: string;
  sharedWith?: string[];
  comment?: string;
};

/** The most of the element's HTML the model is sent: enough to find it, not the page. */
const POINTED_HTML = 800;

/**
 * What the preview's pointer said it picked on `page`, if that is what it is.
 * The page is the model's code, so it is checked like anything else it sends.
 */
export function pointedOf(data: unknown, page: string): Pointed | null {
  const d = data as { kibo?: unknown; selector?: unknown; html?: unknown; text?: unknown } | null;
  if (d?.kibo !== "picked" || typeof d.selector !== "string" || typeof d.html !== "string" || typeof d.text !== "string") return null;
  const selector = d.selector.trim().slice(0, 300);
  if (!selector) return null;
  const html = d.html.length > POINTED_HTML ? `${d.html.slice(0, POINTED_HTML)}…` : d.html;
  return { page, selector, html, text: d.text.trim().slice(0, 200) };
}

/** A frame may only name a source in its own dependency graph. */
export function canvasPoint(data: unknown, canvas: PrototypeCanvas, id: string): Pointed | null {
  const frame = canvas.frames.find(item => item.id === id);
  if (!frame) return null;
  const point = pointedOf(data, frame.path);
  if (!point) return null;
  point.frame = id;
  // The model receives a short label. Preserve the full CSS path for markers.
  const selector = (data as { selector: string }).selector.trim();
  if (selector.length > point.selector.length) point.anchor = selector.slice(0, 4096);
  const { source } = data as { source?: unknown };
  if (typeof source !== "string") return point;
  const path = /^([^\r\n]+):[1-9]\d*:[1-9]\d*$/.exec(source)?.[1];
  if (path && frame.modules.includes(path)) {
    point.source = source;
    point.sharedWith = canvas.frames.filter(item => item.id !== id && item.modules.includes(path)).map(item => item.id);
  }
  return point;
}

/** What the model is told with the message, after what the user typed, about the element it is about. */
export function pointNote(pointed: Pointed, index = 0): string {
  if (pointed.frame) {
    return [
      `[Comment #${index + 1} on frame ${pointed.frame}, element ${pointed.selector}`,
      pointed.version && `Reference from saved version ${pointed.version}. Source and selector are historical. Inspect the current files and apply the requested change only to the working version. Do not restore or edit the snapshot.`,
      pointed.source && `Source: ${pointed.source}`,
      pointed.sharedWith?.length && `Shared component: edits may also affect frames ${pointed.sharedWith.join(", ")}. Tell the user about this.`,
      "Rendered HTML:",
      "```html",
      pointed.html,
      "```",
      `User comment: ${pointed.comment}]`,
    ].filter(Boolean).join("\n");
  }
  return [
    `[The user pointed at an element on the page ${pointed.page}: \`${pointed.selector}\`. As the browser drew it:`,
    "```html",
    pointed.html,
    "```",
    "Their message is about this element: change it, and only what they ask, with editFile — do not write the page again. " +
      "On a React page this is the rendered HTML: find the element in the source by its text and classes.]",
  ].join("\n");
}

/** A file in the chat's `assets/`: mirrors `domain::pages::prototype::Asset`. */
export type Asset = { name: string; bytes: number; width: number | null; height: number | null };

/** What `assets/` holds, and how full the folder is: mirrors `domain::pages::prototype::Assets`. */
export type Assets = { assets: Asset[]; folderBytes: number; limitBytes: number };

export async function prototypeAssets(chatId: string): Promise<Assets> {
  requireBackend();
  return invoke<Assets>("prototype_assets", { chatId });
}

/** Puts a sanitized picture into the chat's `assets/`, named after `name`; the name it got comes back. */
export async function addPrototypeAsset(chatId: string, name: string, image: ImagePart): Promise<Asset> {
  requireBackend();
  return invoke<Asset>("prototype_asset_add", { chatId, name, image });
}

export async function removePrototypeAsset(chatId: string, name: string): Promise<void> {
  requireBackend();
  return invoke<void>("prototype_asset_remove", { chatId, name });
}

/** Where the drawer shows a picture from: the working folder, as a page names it. */
export const assetUrl = (chatId: string, name: string, windows = windowsFrame) => pageUrl(chatId, null, `assets/${name}`, windows);

/** A picture as a message names it to the model: its path and, when known, its size. */
export const assetLine = (asset: Asset) =>
  `\`assets/${asset.name}\`${asset.width !== null && asset.height !== null ? ` (${asset.width}×${asset.height})` : ""}`;

/** What the model is told with the message about the pictures attached to it, now in its folder. */
export function assetsNote(assets: Asset[]): string | null {
  if (assets.length === 0) return null;
  return `[Attached ${assets.length === 1 ? "picture, now in your folder" : "pictures, now in your folder"}: ${assets.map(assetLine).join(", ")}.]`;
}

/** A size as the drawer says it: kilobytes under a megabyte, else megabytes to one decimal. */
export function sizeLabel(bytes: number): string {
  if (bytes < 1024 * 1024) return `${Math.max(bytes > 0 ? 1 : 0, Math.round(bytes / 1024))} KB`;
  if (bytes < 1024 ** 3) return `${(bytes / (1024 * 1024)).toFixed(1).replace(/\.0$/, "")} MB`;
  return `${(bytes / 1024 ** 3).toFixed(1).replace(/\.0$/, "")} GB`;
}

/** Tool arguments can still be streaming. Only complete file names are useful. */
export function canvasActivity(blocks: Block[]) {
  const working = new Set<string>();
  let shared = 0;
  let presentations = 0;
  for (const block of blocks) {
    if (block.kind !== "tool") continue;
    if (presentedOf(block)) presentations++;
    if (!CHANGES_FILES.has(block.name) && block.name !== "readFile") continue;
    if (block.status === "failed" || (block.name === "readFile" && block.status === "done")) continue;
    // A JSX change has its own per-frame revision. Theme and asset changes
    // affect every shell, even when no module source changed.
    if (block.status === "done") {
      if (!/\.jsx$/i.test((block.changes?.[0]?.path ?? "") || filePath(block.arguments))) shared++;
      continue;
    }
    try {
      const args = JSON.parse(block.arguments);
      const paths = [args.path, ...(Array.isArray(args.paths) ? args.paths : [args.paths])];
      for (const path of paths) {
        if (typeof path === "string") working.add(path.replace(/\\/g, "/").replace(/^\.\//, ""));
      }
    } catch { /* Partial arguments. */ }
  }
  return { working, shared, presentations };
}

function filePath(raw: string): string {
  try {
    const path = JSON.parse(raw)?.path;
    return typeof path === "string" ? path : "";
  } catch {
    return "";
  }
}
