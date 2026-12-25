import { type ReactNode } from "react";
import { t, useT, type MessageKey, type PluralBase } from "../../../lib/ui/i18n";
import {
  ChevronDown,
  ChevronRight,
  FileCode2,
  FilePen,
  Folder,
  FolderOpen,
  Layers,
  MoreHorizontal,
} from "lucide-react";
import { Dropdown } from "../../ui/Dropdown";
import type { HttpScriptDraft, HttpScriptState } from "../../../lib/pages/http/httpCommands";
import {
  type Collection,
  type HttpMethod,
  type Item,
} from "../../../lib/pages/http/httpClient";

// Focused with the name selected, as a new name replaces it more often than not. Outside
// the component: a new function each render would be called again, and select again.
export const selectAll = (input: HTMLInputElement | null) => input?.select();

/** A curl command, as DevTools and docs write it. */
export const CURL = /^\s*curl\s/;

/** What the name dialog names: a node there is, or one made on Create. */
export type Naming =
  | { kind: "rename"; id: string; name: string }
  | { kind: "collection"; name: string }
  | { kind: "request" | "folder"; parent: string; name: string };

export const NAMING_TITLE: Record<Naming["kind"], MessageKey> = { rename: "ui.common.rename", collection: "ui.http.new_collection", request: "ui.http.new_request", folder: "ui.http.new_folder" };

export function MethodBadge({ method }: { method: HttpMethod }) {
  return <span className={`http-method http-method-${method.toLowerCase()}`}>{method === "DELETE" ? "DEL" : method === "OPTIONS" ? "OPT" : method}</span>;
}

export type TreeNode = { id: string; name: string; kind: "collection" | "folder" | "request" };
export type Action = { value: string; label: string; hint?: string; icon?: ReactNode; disabled?: boolean; run: () => void };
export type TreeProps = {
  expanded: Set<string>;
  toggle: (id: string) => void;
  active: string | null;
  open: (id: string) => void;
  menu: (node: TreeNode) => Action[];
  /** A level's own scripts, by its id or its collection's: "off" when any of them is. */
  marks: Map<string, Mark>;
  /** The model's drafts waiting, each marked on its request. */
  drafts: HttpScriptDraft[];
};
export type Mark = "on" | "off";

/** Says a level carries Postman scripts and whether they run — on hover, in words. */
export function ScriptsMark({ mark }: { mark: Mark | undefined }) {
  useT();
  if (!mark) return null;
  const said = mark === "on" ? t("ui.http.scripts_mark_on") : t("ui.http.scripts_mark_off");
  const where = mark === "on" ? t("ui.http.scripts_mark_on_why") : t("ui.http.scripts_mark_off_why");
  return (
    <span className={`http-tree-mark${mark === "off" ? " off" : ""}`} title={t("ui.http.said_where", { said, where })} aria-label={said}>
      <FileCode2 size={12} />
    </span>
  );
}

/** Says a chat's script draft waits on this request (HC-11d). */
export function DraftMark({ count }: { count: number }) {
  useT();
  if (!count) return null;
  const said = t("ui.http.drafts_waiting" as PluralBase, { count });
  return (
    <span className="http-tree-mark draft" title={t("ui.http.draft_where", { said })} aria-label={said}>
      <FilePen size={12} />
    </span>
  );
}

/** The drafts waiting on the requests in `folder`, however deep. */
export function draftsUnder(drafts: HttpScriptDraft[], collection: string, folder: Item): number {
  const requests = new Set<string>();
  const walk = (item: Item): void => void (item.kind === "request" ? requests.add(item.id) : item.items.forEach(walk));
  walk(folder);
  return drafts.filter((d) => d.collection === collection && requests.has(d.request)).length;
}

export const NO_SCRIPTS: HttpScriptState[] = [];
export const NO_DRAFTS: HttpScriptDraft[] = [];

/** Each level's mark: its own scripts' states, "off" when any is. */
export function scriptMarks(collections: Collection[], states: Record<string, HttpScriptState[]>): Map<string, Mark> {
  const marks = new Map<string, Mark>();
  for (const c of collections)
    for (const s of states[c.id] ?? []) {
      const at = s.item ?? c.id;
      if (marks.get(at) !== "off") marks.set(at, s.on ? "on" : "off");
    }
  return marks;
}

/** A row of the tree, and beside it what can be done to it. */
export function TreeRow({ node, menu, children }: { node: TreeNode; menu: TreeProps["menu"]; children: ReactNode }) {
  useT();
  const actions = menu(node);
  return (
    <div className="http-tree-item">
      {children}
      <span className="http-tree-menu">
        <Dropdown
          label={<MoreHorizontal size={14} aria-label={t("ui.http.actions_for", { name: node.name })} />}
          title={t("ui.http.actions_for", { name: node.name })}
          options={actions.map(({ value, label, hint, icon, disabled }) => ({ value, label, hint, icon, disabled }))}
          value=""
          onPick={(value) => actions.find((a) => a.value === value)?.run()}
          below
          right
        />
      </span>
    </div>
  );
}

export function CollectionNode({ collection, ...tree }: { collection: Collection } & TreeProps) {
  useT();
  const isOpen = tree.expanded.has(collection.id);
  return (
    <li>
      <TreeRow node={{ id: collection.id, name: collection.name, kind: "collection" }} menu={tree.menu}>
        <button type="button" className="http-tree-row http-tree-collection" aria-expanded={isOpen} onClick={() => tree.toggle(collection.id)}>
          {isOpen ? <ChevronDown size={13} className="http-tree-chevron" /> : <ChevronRight size={13} className="http-tree-chevron" />}
          <Layers size={13} className="http-tree-icon" />
          <span className="http-tree-name">{collection.name}</span>
          <ScriptsMark mark={tree.marks.get(collection.id)} />
          <DraftMark count={tree.drafts.filter((d) => d.collection === collection.id).length} />
        </button>
      </TreeRow>
      {isOpen &&
        (collection.error ? (
          <p className="http-error http-tree-empty">{t("ui.http.does_not_read", { reason: collection.error })}</p>
        ) : collection.items.length > 0 ? (
          <Items items={collection.items} collection={collection.id} {...tree} />
        ) : (
          <p className="http-quiet http-tree-empty">{t("ui.http.no_requests_yet")}</p>
        ))}
    </li>
  );
}

export function Items({ items, collection, ...tree }: { items: Item[]; collection: string } & TreeProps) {
  useT();
  return (
    <ul className="http-tree-list">
      {items.map((item) =>
        item.kind === "folder" ? (
          <li key={item.id}>
            <TreeRow node={{ id: item.id, name: item.name, kind: "folder" }} menu={tree.menu}>
              <button type="button" className="http-tree-row" aria-expanded={tree.expanded.has(item.id)} onClick={() => tree.toggle(item.id)}>
                {tree.expanded.has(item.id) ? <FolderOpen size={13} className="http-tree-icon" /> : <Folder size={13} className="http-tree-icon" />}
                <span className="http-tree-name">{item.name}</span>
                <ScriptsMark mark={tree.marks.get(item.id)} />
                <DraftMark count={draftsUnder(tree.drafts, collection, item)} />
              </button>
            </TreeRow>
            {tree.expanded.has(item.id) && <Items items={item.items} collection={collection} {...tree} />}
          </li>
        ) : (
          <li key={item.id}>
            <TreeRow node={{ id: item.id, name: item.name, kind: "request" }} menu={tree.menu}>
              <button type="button" className={`http-tree-row${tree.active === item.id ? " on" : ""}`} data-tree-request={item.id} onClick={() => tree.open(item.id)}>
                <MethodBadge method={item.method} />
                <span className="http-tree-name">{item.name}</span>
                <ScriptsMark mark={tree.marks.get(item.id)} />
                <DraftMark count={tree.drafts.filter((d) => d.collection === collection && d.request === item.id).length} />
              </button>
            </TreeRow>
          </li>
        ),
      )}
    </ul>
  );
}

