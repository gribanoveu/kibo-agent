import { useState, type ReactNode } from "react";
import { ChevronRight, Pencil, Plus, Search, Trash2 } from "lucide-react";
import type { PanelItem } from "../../types";
import "./ItemList.css";
import { t, useT } from "../../lib/ui/i18n";
import { matches } from "../../lib/shortcuts";

/** A list short enough to see whole needs no field over it. */
const SEARCH_FROM = 6;

type ItemProps = {
  item: PanelItem;
  onToggle?: (id: string, enabled: boolean) => void;
  onToggleRow?: (id: string, row: string, enabled: boolean) => void;
  onOpen?: (id: string) => void;
  /** The row opens a sheet over the chat instead of expanding in place. */
  opensSheet?: boolean;
  onEdit?: (id: string) => void;
  onRemove?: (id: string) => void;
};

function Item({ item, onToggle, onToggleRow, onOpen, opensSheet, onEdit, onRemove }: ItemProps) {
  const [open, setOpen] = useState(false);
  // Removing asks once more, in the row itself: it rewrites the user's file.
  const [confirming, setConfirming] = useState(false);
  const enabled = item.enabled ?? false;

  return (
    <div className={`item${open ? " open" : ""}${item.dim ? " dim" : ""}`}>
      <div
        className="item-head"
        onClick={() => {
          if (opensSheet) {
            onOpen?.(item.id);
            return;
          }
          if (!open) onOpen?.(item.id);
          setOpen((v) => !v);
        }}
      >
        <span className={`item-ico ${item.kind}`}>{item.badge}</span>
        <div className="item-body">
          <div className="item-title">
            {item.title}
            {item.status && (
              <span className={`item-status ${item.status.tone}`} title={item.status.label}>
                <span className="item-dot" role="img" aria-label={item.status.label} />
                {(item.status.tone !== "ok" || item.status.count !== undefined) && (
                  <span className="item-status-text">
                    {item.status.tone === "ok" ? item.status.count : item.status.label}
                  </span>
                )}
              </span>
            )}
          </div>
          <div className="item-desc" title={item.desc}>{item.desc}</div>
          {(item.meta || item.tags) && (
            <div className="item-meta" title={item.meta}>
              {item.meta}
              {item.tags?.map((tag) => (
                <span className="skill-tag" key={tag}>
                  {tag}
                </span>
              ))}
            </div>
          )}
        </div>
        <div className="item-actions">
          {item.enabled !== undefined && onToggle && (
            <button
              type="button"
              className={`toggle${enabled ? " on" : ""}`}
              aria-pressed={enabled}
              aria-label={enabled ? t("ui.list.enabled") : t("ui.list.disabled")}
              onClick={(e) => {
                e.stopPropagation();
                onToggle(item.id, !enabled);
              }}
            />
          )}
          <ChevronRight className="item-chev" size={12} />
        </div>
      </div>
      {open && (
        <div className="item-detail">
          {item.rows?.map((row) => (
            <div className={`tool-row${row.enabled === false ? " off" : ""}`} key={row.id ?? row.name}>
              <span className="tname">{row.name}</span>
              <span className="tdesc">{row.desc}</span>
              {row.enabled !== undefined && onToggleRow && (
                <button
                  type="button"
                  className={`toggle${row.enabled ? " on" : ""}`}
                  aria-pressed={row.enabled}
                  aria-label={t(row.enabled ? "ui.list.offered" : "ui.list.hidden", { name: row.id ?? row.name })}
                  onClick={() => onToggleRow(item.id, row.id ?? row.name, !row.enabled)}
                />
              )}
            </div>
          ))}
          {item.note &&
            (item.kind === "rule" ? (
              <div className="rule-block">{item.note}</div>
            ) : (
              <div className="empty item-note">{item.note}</div>
            ))}
          {item.source && <div className="rule-source">{item.source}</div>}
          {(onEdit || onRemove) && (
            <div className="item-row-actions">
              {confirming ? (
                <>
                  <span className="item-confirm">{t("ui.itemlist.remove.title", { name: item.title })}</span>
                  <button type="button" className="link-btn danger" onClick={() => onRemove?.(item.id)}>
                    {t("ui.itemlist.remove")}
                  </button>
                  <button type="button" className="link-btn" onClick={() => setConfirming(false)}>
                    {t("ui.itemlist.keep")}
                  </button>
                </>
              ) : (
                <>
                  {onEdit && (
                    <button type="button" className="link-btn" onClick={() => onEdit(item.id)}>
                      <Pencil size={11} />
                      {t("ui.itemlist.edit")}
                    </button>
                  )}
                  {onRemove && (
                    <button type="button" className="link-btn danger" onClick={() => setConfirming(true)}>
                      <Trash2 size={11} />
                      {t("ui.itemlist.remove")}
                    </button>
                  )}
                </>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
}

type Props = {
  label: string;
  count: string;
  items: PanelItem[];
  emptyLabel: string;
  addLabel?: string;
  onAdd?: () => void;
  /** Under the Add button: another way to fill the list, inside the section its own button is in. */
  extra?: ReactNode;
  /** Without it the items have no switch: the list cannot change what it shows. */
  onToggle?: (id: string, enabled: boolean) => void;
  /** A switch on each row of an item's detail that has `enabled`. */
  onToggleRow?: (id: string, row: string, enabled: boolean) => void;
  /** Called when a row is expanded, for details that are fetched rather than held. */
  onOpen?: (id: string) => void;
  /** Rows open a sheet over the chat (`onOpen`) instead of expanding in place. */
  opensSheet?: boolean;
  /** Per-row actions in the expanded row. Remove asks to confirm first. */
  onEdit?: (id: string) => void;
  onRemove?: (id: string) => void;
  /** A link in the heading to the whole file the list is read from. */
  onEditFile?: () => void;
};

export function ItemList({
  label,
  count,
  items,
  emptyLabel,
  addLabel,
  onAdd,
  extra,
  onToggle,
  onToggleRow,
  onOpen,
  opensSheet,
  onEdit,
  onRemove,
  onEditFile,
}: Props) {
  useT();
  const [query, setQuery] = useState("");
  const wanted = query.trim().toLowerCase();
  // The name is what the list is scanned by; the command or description finds
  // a server by its package too.
  const shown = wanted ? items.filter((item) => `${item.title} ${item.desc}`.toLowerCase().includes(wanted)) : items;
  return (
    <div className="panel-section">
      <div className="section-label">
        <span>{label}</span>
        <span className="section-tail">
          {onEditFile && (
            <button type="button" className="link-btn" onClick={onEditFile}>
              {t("ui.itemlist.edit_json")}
            </button>
          )}
          <span className="count">{count}</span>
        </span>
      </div>
      {items.length > SEARCH_FROM && (
        <label className="item-search">
          <Search size={13} />
          <input
            type="text"
            value={query}
            placeholder={t("ui.itemlist.search")}
            aria-label={t("ui.itemlist.search")}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => {
              if (matches(e, "close")) setQuery("");
            }}
          />
        </label>
      )}
      {items.length === 0 && <div className="empty">{emptyLabel}</div>}
      {items.length > 0 && shown.length === 0 && <div className="empty">{t("ui.itemlist.none")}</div>}
      {shown.map((item) => (
        <Item
          key={item.id}
          item={item}
          onToggle={onToggle}
          onToggleRow={onToggleRow}
          onOpen={onOpen}
          opensSheet={opensSheet}
          onEdit={onEdit}
          onRemove={onRemove}
        />
      ))}
      {addLabel && (
        <button className="add-btn" type="button" onClick={onAdd}>
          <Plus size={12} />
          {addLabel}
        </button>
      )}
      {extra}
    </div>
  );
}
