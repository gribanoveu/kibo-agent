import { useEffect, useRef, useState } from "react";
import { t, useT, type PluralBase } from "../../../lib/ui/i18n";
import {
  Plus,
  Trash2,
} from "lucide-react";
import { useHttpSet } from "../../../hooks/pages/http/useHttpSet";
import type { SetChanged } from "../../../hooks/pages/http/useHttpSet";
import type { HttpSet } from "../../../lib/pages/http/httpCommands";
import { matches } from "../../../lib/shortcuts";

/**
 * A collection's shared headers (`docs/78`): its sets, the values living in the collection's own
 * variables — so what is typed here is a change to the file, and every request that writes
 * `{{hdr.…}}` follows.
 */
export function SetSheet({ collection, on }: { collection: string; on: SetChanged }) {
  useT();
  const { sets, problem, saveRow, removeRow, removeSet, renameKey, renameSet } = useHttpSet(collection, on);
  // A set is no set until it has a row: a new one is a name, `headers_1` and on, waiting for its
  // first — and a draft nobody typed into is no set at all.
  const [drafts, setDrafts] = useState<string[]>([]);
  const addSet = () => {
    const taken = new Set([...(sets ?? []).map((set) => set.name), ...drafts]);
    let at = 1;
    while (taken.has(`headers_${at}`)) at++;
    setDrafts((all) => [...all, `headers_${at}`]);
  };
  const renameDraft = (from: string, to: string) => setDrafts((all) => all.map((name) => (name === from ? to : name)));
  const dropDraft = (name: string) => setDrafts((all) => all.filter((found) => found !== name));
  if (sets === null) return <p className="http-quiet">{problem ?? t("ui.http.reading")}</p>;
  // A draft whose first row was written is a set of the file, and the file's to show.
  const waiting = drafts.filter((name) => !sets.some((set) => set.name === name));
  return (
    <div className="http-set">
      {sets.map((set) => (
        <SetBlock key={set.name} set={set} saveRow={saveRow} removeRow={removeRow} renameKey={renameKey} renameSet={renameSet} removeSet={removeSet} />
      ))}
      {waiting.map((name) => (
        <SetBlock
          key={`draft:${name}`}
          set={{ name, rows: [] }}
          saveRow={saveRow}
          removeRow={() => {}}
          renameKey={() => {}}
          renameSet={renameDraft}
          removeSet={dropDraft}
        />
      ))}
      <div className="http-set-add">
        <button type="button" className="http-bar-button" title={t("ui.http.set_new_set_why")} onClick={addSet}>
          <Plus size={13} />
          {t("ui.http.set_new_set")}
        </button>
      </div>
      {problem && <p className="http-quiet http-set-problem">{problem}</p>}
    </div>
  );
}

/** One set: its rows, a key renamed within it, a row added, and the set itself renamed or gone. */
export function SetBlock({
  set,
  saveRow,
  removeRow,
  renameKey,
  renameSet,
  removeSet,
}: {
  set: HttpSet;
  saveRow: (set: string, key: string, value: string) => void;
  removeRow: (set: string, key: string) => void;
  renameKey: (set: string, from: string, to: string) => void;
  renameSet: (from: string, to: string) => void;
  removeSet: (set: string) => void;
}) {
  useT();
  // A key of this set being renamed, the set's own name being renamed, and the row being typed.
  const [renaming, setRenaming] = useState<{ from: string; to: string } | null>(null);
  const [naming, setNaming] = useState<{ from: string; to: string } | null>(null);
  const [fresh, setFresh] = useState({ key: "", value: "" });
  const typed = useRef(fresh);
  typed.current = fresh;
  const commitNow = useRef<() => void>(() => {});
  commitNow.current = () => {
    const { key, value } = typed.current;
    if (!key.trim()) return;
    saveRow(set.name, key.trim(), value);
    setFresh({ key: "", value: "" });
  };
  useEffect(
    () => () => {
      const { key, value } = typed.current;
      if (key.trim() && value !== "") commitNow.current();
    },
    [],
  );
  const renameKeyNow = () => {
    if (!renaming) return;
    const to = renaming.to.trim();
    if (to && to !== renaming.from) renameKey(set.name, renaming.from, to);
    setRenaming(null);
  };
  const renameSetNow = () => {
    if (!naming) return;
    const to = naming.to.trim();
    if (to && to !== naming.from) renameSet(naming.from, to);
    setNaming(null);
  };
  return (
    <section className="http-set-block">
      <header className="http-set-head">
        {naming?.from === set.name ? (
          <input
            className="http-mono"
            aria-label={t("ui.http.set_rename")}
            autoFocus
            value={naming.to}
            onChange={(e) => setNaming({ from: set.name, to: e.target.value })}
            onBlur={renameSetNow}
            onKeyDown={(e) => {
              if (!matches(e, "accept")) return;
              e.preventDefault();
              renameSetNow();
            }}
          />
        ) : (
          <button type="button" className="http-mono http-set-name" title={t("ui.http.set_rename_set_why")} aria-label={t("ui.http.set_rename_set", { name: set.name })} onClick={() => setNaming({ from: set.name, to: set.name })}>
            {set.name}
          </button>
        )}
        <button type="button" className="http-icon-button" title={t("ui.http.set_delete_why")} aria-label={t("ui.http.set_delete", { name: set.name })} onClick={() => removeSet(set.name)}>
          <Trash2 size={13} />
        </button>
      </header>
      <table className="http-pairs">
        <thead>
          <tr>
            <th>{t("ui.http.set_key")}</th>
            <th>{t("ui.http.value")}</th>
            <th className="http-set-uses">{t("ui.http.set_used")}</th>
            <th aria-label={t("ui.http.remove")} />
          </tr>
        </thead>
        <tbody>
          {set.rows.map((row) => (
            <tr key={row.key}>
              <td>
                {renaming?.from === row.key ? (
                  <input
                    className="http-mono"
                    aria-label={t("ui.http.set_rename")}
                    autoFocus
                    value={renaming.to}
                    onChange={(e) => setRenaming({ from: row.key, to: e.target.value })}
                    onBlur={renameKeyNow}
                    onKeyDown={(e) => {
                      if (!matches(e, "accept")) return;
                      e.preventDefault();
                      renameKeyNow();
                    }}
                  />
                ) : (
                  <button type="button" className="http-mono http-set-key" title={t("ui.http.set_rename_why")} aria-label={t("ui.http.set_rename_named", { name: row.key })} onClick={() => setRenaming({ from: row.key, to: row.key })}>
                    {row.key}
                  </button>
                )}
              </td>
              <td>
                <input
                  key={`${row.key}:${row.value}`}
                  className="http-mono"
                  aria-label={t("ui.http.value")}
                  defaultValue={row.value}
                  onBlur={(e) => {
                    if (e.target.value !== row.value) saveRow(set.name, row.key, e.target.value);
                  }}
                  onKeyDown={(e) => {
                    if (matches(e, "accept")) e.currentTarget.blur();
                  }}
                />
              </td>
              <td className="http-set-uses" title={t("ui.http.set_uses" as PluralBase, { count: row.uses })}>
                {row.uses}
              </td>
              <td>
                <button type="button" className="http-icon-button" title={t("ui.http.remove")} aria-label={t("ui.http.remove_named", { name: row.key })} onClick={() => removeRow(set.name, row.key)}>
                  <Trash2 size={13} />
                </button>
              </td>
            </tr>
          ))}
          <tr>
            <td>
              <input className="http-mono" aria-label={t("ui.http.set_new_key")} placeholder={t("ui.http.set_new_key")} value={fresh.key} onChange={(e) => setFresh({ ...fresh, key: e.target.value })} onKeyDown={(e) => { if (!matches(e, "accept")) return; e.preventDefault(); commitNow.current(); }} />
            </td>
            <td>
              <input
                className="http-mono"
                aria-label={t("ui.http.set_new_value")}
                placeholder={t("ui.http.set_new_value")}
                value={fresh.value}
                onChange={(e) => setFresh({ ...fresh, value: e.target.value })}
                onBlur={() => commitNow.current()}
                onKeyDown={(e) => {
                  if (!matches(e, "accept")) return;
                  e.preventDefault();
                  commitNow.current();
                }}
              />
            </td>
            <td />
            <td>
              <button type="button" className="http-icon-button" title={t("ui.http.set_add_row")} aria-label={t("ui.http.set_add_row")} onClick={() => commitNow.current()}>
                <Plus size={13} />
              </button>
            </td>
          </tr>
        </tbody>
      </table>
    </section>
  );
}

