import { errorText, t, type PluralBase } from "../../../lib/ui/i18n";
import { InfoTip } from "../../ui/InfoTip";
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { Check, ChevronDown, ChevronLeft, ChevronRight, ChevronsDownUp, ChevronsUpDown, Copy, CopyPlus, Database, Eye, History, Lightbulb, Loader2, Minus, MoreHorizontal, Pencil, Play, Plus, RefreshCw, Search, Table, Trash2, X } from "lucide-react";
import { Dropdown } from "../../ui/Dropdown";
import { ErrorNote } from "../../ui/ErrorNote";
import { Modal } from "../../ui/Modal";
import { Page, PageEmpty } from "../../ui/Page";
import { Switch } from "../../ui/Switch";
import { Tabs } from "../../ui/Tabs";
import { useCopied } from "../../../hooks/ui/useCopied";
import { useMongoAggregation, useMongoConnections, useMongoDocuments, useMongoForest, useMongoIndexes, type ConnectionTree } from "../../../hooks/pages/mongo/useMongo";
import { useStoredState } from "../../../hooks/ui/useStoredState";
import { sizeLabel } from "../../../lib/pages/artifacts/prototype";
import { forgetHistory, historyKey, isHistory, mongoConnectionString, newDocument, newObjectId, pageRange, ranAgo, remember, withoutId, type QueryRan, type QueryRun, type FindRequest, type IndexView, type MongoConnection, type FieldChange, type MongoDocument, type MongoTarget, type Shown } from "../../../lib/pages/mongo/mongo";
import { apply, erased, EXAMPLES, knownFields, suggest, typed, type Edit as TextEdit, type KnownField, type QueryKind, type Suggestion } from "../../../lib/pages/mongo/mongoQuery";
import { matches } from "../../../lib/shortcuts";
import type { PageContext } from "../../pages";
import "./MongoPage.css";

type View = "documents" | "aggregations" | "indexes";

/** A collection open in a tab. */
type Open = { database: string; collection: string };

/** A database's name has no dot, so this names one collection. */
const keyOf = (open: Open) => `${open.database}.${open.collection}`;

/** The connection form: a new one, or a saved one changed — its URI is never shown, only typed again. */
type Form = { id?: string; name: string; uri: string; agent: boolean; saved?: string };

/** A step that cannot be taken back, asked about first. */
// A collection to drop names its connection: the one asked about, whatever is chosen when Drop is pressed.
type Confirm = { what: "connection"; connection: MongoConnection } | { what: "collection"; target: MongoTarget };

const LIMITS = [10, 20, 50, 100];

/** Documents past this many fields are folded until asked for. */
const FOLDED_FIELDS = 14;

/** A connection whose tree has not been read yet. */
const asleepTree = (): ConnectionTree => ({ expanded: false, connected: false, busy: false, error: null, databases: [], collections: {}, open: [] });

/**
 * MongoDB, in the spirit of Compass but only what is used every day
 * (docs/44-mongodb.md): a saved connection's databases and collections on the
 * left; on the right a collection's documents — found with a filter, a sort
 * and a projection, edited, added, deleted — its aggregations and its indexes.
 * Query text is mongosh's. Connection strings are sealed in the backend: the
 * page sees them masked, and a full one crosses only while the connection's menu
 * is open for its explicit copy into the clipboard, which hands it on and shows
 * nothing of it (docs/68).
 */
export function MongoPage(_: PageContext) {
  const store = useMongoConnections();
  // Bumped per connection when a saved one gets a new URI: same id, another
  // server — what was read from the last one goes.
  const [servers, setServers] = useState<Record<string, number>>({});
  const forest = useMongoForest(store.connections, servers);
  const connKey = (id: string) => `${id}#${servers[id] ?? 0}`;
  // The sidebar lists every connection (docs/68), so nothing is "chosen": the
  // open tabs say which connection reads, and they belong to the one they were
  // opened on — another one's tabs never read from it.
  const [opened, setOpened] = useState<{ connection: string | null; tabs: Open[]; active: string | null }>({ connection: null, tabs: [], active: null });
  const { tabs, active } = opened;
  const setActive = (key: string | null) => setOpened((was) => ({ ...was, active: key }));
  const selected = tabs.find((t) => keyOf(t) === active) ?? null;
  const shown = store.connections.find((c) => connKey(c.id) === opened.connection) ?? null;
  // A connection given a new URI is another server: tabs opened on the last one
  // close with it, as a deleted connection's do.
  useEffect(() => {
    setOpened((was) =>
      was.connection !== null && !store.connections.some((c) => connKey(c.id) === was.connection)
        ? { connection: null, tabs: [], active: null }
        : was,
    );
  }, [store.connections, servers]);
  const [form, setForm] = useState<Form | null>(null);
  const [creating, setCreating] = useState<{ connection: string; database: string; collection: string } | null>(null);
  const [confirm, setConfirm] = useState<Confirm | null>(null);
  // What the tree is narrowed to: a database or a collection by its name.
  const [query, setQuery] = useState("");

  // What became of the last connection copy, under its row for a moment: the
  // string goes to the clipboard, so nothing on screen would say it arrived —
  // and a clipboard that refuses it must not go unsaid either (docs/68).
  const [note, setNote] = useState<{ connection: string; text: string; failed: boolean } | null>(null);
  const noteTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(noteTimer.current), []);
  const say = (connection: string, text: string, failed = false) => {
    setNote({ connection, text, failed });
    clearTimeout(noteTimer.current);
    noteTimer.current = setTimeout(() => setNote(null), 2200);
  };
  // The saved string is read as the connection's menu opens and held only while
  // it is open, so the copy writes inside the click itself: WKWebView refuses
  // navigator.clipboard.writeText once the click's gesture is spent on an await
  // (the backend round-trip), and the copy would say the clipboard refused it.
  const strings = useRef(new Map<string, string>());
  const warming = useRef<string | null>(null);
  const warmString = (id: string) => {
    warming.current = id;
    if (strings.current.has(id)) return;
    mongoConnectionString(id).then(
      (text) => {
        if (warming.current === id) strings.current.set(id, text);
      },
      () => {}, // the copy itself asks again and says why
    );
  };
  const forgetStrings = () => {
    warming.current = null;
    strings.current.clear();
  };
  /** The saved string straight to the clipboard, never to the screen. */
  const copyString = (id: string) => {
    const ready = strings.current.get(id);
    strings.current.delete(id);
    if (ready !== undefined) {
      navigator.clipboard.writeText(ready).then(
        () => say(id, t("ui.mongo.copied")),
        () => say(id, t("ui.mongo.copy_failed"), true),
      );
      return;
    }
    // Picked before the read came back: the wait may cost the write in WKWebView.
    void (async () => {
      let text: string;
      try {
        text = await mongoConnectionString(id);
      } catch (e) {
        say(id, errorText(e), true);
        return;
      }
      try {
        await navigator.clipboard.writeText(text);
        say(id, t("ui.mongo.copied"));
      } catch {
        say(id, t("ui.mongo.copy_failed"), true);
      }
    })();
  };

  // From the state as it is by then: both also run after an await.
  const openTab = (id: string, open: Open) =>
    setOpened((was) => {
      const key = connKey(id);
      const all = was.connection === key ? was.tabs : [];
      return { connection: key, tabs: all.some((t) => keyOf(t) === keyOf(open)) ? all : [...all, open], active: keyOf(open) };
    });
  const closeTab = (open: Open, key: string | null = opened.connection) =>
    setOpened((was) => {
      if (was.connection !== key) return was;
      const rest = was.tabs.filter((t) => keyOf(t) !== keyOf(open));
      const active = was.active !== keyOf(open) ? was.active : rest.length > 0 ? keyOf(rest[rest.length - 1]) : null;
      return { connection: key, tabs: rest, active };
    });

  // Let a connection go: its tabs read from a server it is no longer joined
  // to, so they close with it (docs/68); the next expand joins again.
  const disconnect = async (id: string) => {
    const key = connKey(id);
    const done = await forest.disconnect(id);
    if (done) setOpened((was) => (was.connection === key ? { connection: null, tabs: [], active: null } : was));
  };

  // One at a time: a held or doubled Enter would make it again, and the second's "already exists" would show.
  const making = useRef(false);
  const createCollection = async () => {
    if (!creating || making.current) return;
    making.current = true;
    const made = await forest.createCollection(creating.connection, creating.database.trim(), creating.collection.trim()).finally(() => (making.current = false));
    if (made) {
      openTab(creating.connection, { database: creating.database.trim(), collection: creating.collection.trim() });
      setCreating(null);
    }
  };

  const confirmed = async (c: Confirm) => {
    if (c.what === "connection" && (await store.remove(c.connection.id))) {
      forgetHistory(c.connection.id);
      setForm(null);
    }
    if (c.what === "collection" && (await forest.dropCollection(c.target))) closeTab(c.target, connKey(c.target.connection));
  };

  // A database's collections are read only when something asks for them, so a
  // search reads them all — the ones in databases nobody opened included, or a
  // name nobody opened would be found nowhere. `readAllCollections` skips what
  // is already kept, so a keystroke costs a round trip at most. The pass runs
  // again as the tree changes: the first goes out once the databases arrive.
  const q = query.trim().toLowerCase();
  const searching = q !== "";
  useEffect(() => {
    if (!searching) return;
    for (const c of store.connections) void forest.readAllCollections(c.id);
  }, [searching, store.connections, forest.trees, forest.readAllCollections]);

  const hitQuery = (text: string) => text.toLowerCase().includes(q);
  // The tree as the search draws it: a database for its own name or a collection
  // in it, a connection that matches itself or holds a match — and a connection
  // still folded, which nothing was read from, so it can be opened to search it.
  const blocks = store.connections
    .map((c) => {
      const tree = forest.trees[c.id] ?? asleepTree();
      // A connection or a database found by its own name is drawn whole: what
      // was asked for is the thing, not one collection inside it.
      const named = hitQuery(c.name);
      const databases = tree.databases
        .map((db) => {
          const all = tree.collections[db.name] ?? [];
          const whole = named || hitQuery(db.name);
          return { db, whole, collections: whole ? all : all.filter((coll) => hitQuery(coll.name)) };
        })
        .filter((d) => d.whole || d.collections.length > 0);
      return { c, tree, databases };
    })
    .filter((b) => !searching || !b.tree.expanded || b.databases.length > 0);

  // What the search is doing, or why nothing is on screen: its reads take a
  // moment, and a folded connection was never searched at all. A folded
  // connection still stands in the tree, so it is `found` — not the number of
  // blocks — that says whether anything matched.
  const found = blocks.some((b) => b.databases.length > 0);
  const reading = searching && store.connections.some((c) => forest.trees[c.id]?.expanded && forest.trees[c.id]?.busy);
  const folded = store.connections.some((c) => !(forest.trees[c.id]?.expanded ?? false));

  return (
    <Page
      title="MongoDB"
      bar={
        store.connections.length > 0 && (
          <>
            <button type="button" className="btn btn-ghost" onClick={() => setForm({ name: "", uri: "", agent: false })}>
              <Plus size={14} />
              {t("ui.mongo.new_connection")}
            </button>
          </>
        )
      }
    >
      {store.error && <p className="mongo-error">{store.error}</p>}
      {store.connections.length === 0 ? (
        <PageEmpty
          icon={Database}
          action={
            <button type="button" className="btn btn-primary" onClick={() => setForm({ name: "", uri: "", agent: false })}>
              <Plus size={14} />
              {t("ui.mongo.add_connection")}
            </button>
          }
        >
          {t("ui.mongo.no_connections")}
        </PageEmpty>
      ) : (
        <div className="mongo-layout">
          <div className="mongo-side">
            {/* The search stands over the list, not in it: the rows that head
                the list are pinned to its top, and a box of their own inside
                would be a third header sliding under them. */}
            <div className="mongo-search">
              <Search size={13} className="mongo-search-icon" />
              <input
                value={query}
                spellCheck={false}
                placeholder={t("ui.mongo.search")}
                aria-label={t("ui.mongo.search")}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (!matches(e, "close") || query === "") return;
                  e.preventDefault();
                  e.stopPropagation();
                  setQuery("");
                }}
              />
              {query !== "" && (
                <button type="button" className="mongo-search-clear" title={t("ui.mongo.search.clear")} aria-label={t("ui.mongo.search.clear")} onClick={() => setQuery("")}>
                  <X size={12} />
                </button>
              )}
            </div>
            <nav className="mongo-tree" aria-label={t("ui.mongo.connections")}>
              {/* Every saved connection a row, as Compass's sidebar: asleep until
                  expanded, and the place its disconnect / copy / edit / delete
                  live. A search leaves only what it names. */}
              {blocks.map(({ c, tree, databases }) => (
                <div key={c.id} className="mongo-conn-block" role="group" aria-label={c.name}>
                  <div className="mongo-conn">
                    <button type="button" className="mongo-conn-toggle" aria-expanded={tree.expanded} title={c.address} onClick={() => forest.expand(c.id)}>
                      {tree.expanded ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                      <span className="mongo-conn-name">{c.name}</span>
                    </button>
                    {/* Reading the list again belongs to the connection it reads:
                        on its own line, beside the name. */}
                    {tree.expanded && (
                      <button type="button" className="mongo-icon-button" title={t("ui.mongo.read_again")} aria-label={t("ui.mongo.read_again.aria")} disabled={tree.busy || !tree.connected} onClick={() => void forest.refresh(c.id)}>
                        <RefreshCw size={13} />
                      </button>
                    )}
                    <Dropdown
                      label={<MoreHorizontal size={14} aria-label={t("ui.mongo.connection_actions")} />}
                      title={t("ui.mongo.connection_actions")}
                      options={[
                        { value: "disconnect", label: t("ui.mongo.disconnect") },
                        { value: "copy", label: t("ui.mongo.copy_string") },
                        { value: "edit", label: t("ui.mongo.edit") },
                        { value: "delete", label: t("ui.common.delete") },
                      ]}
                      value=""
                      onOpen={() => warmString(c.id)}
                      onClose={forgetStrings}
                      onPick={(what) => {
                        if (what === "disconnect") void disconnect(c.id);
                        else if (what === "copy") copyString(c.id);
                        else if (what === "edit") setForm({ id: c.id, name: c.name, uri: "", agent: c.agent, saved: c.address });
                        else setConfirm({ what: "connection", connection: c });
                      }}
                      below
                    />
                  </div>
                  {note?.connection === c.id && (
                    <p className={`mongo-conn-note ${note.failed ? "mongo-error" : "mongo-ok"}`}>{note.text}</p>
                  )}
                  {tree.expanded && (
                    <>
                      {tree.error && <p className="mongo-error">{tree.error}</p>}
                      {!tree.error && tree.busy && tree.databases.length === 0 && <p className="mongo-quiet">{t("ui.mongo.connecting")}</p>}
                      <ul className="mongo-tree-list">
                        {databases.map(({ db, collections }) => {
                          // What was found inside a database is drawn open: it is
                          // the match that put the database on screen.
                          const open = searching || tree.open.includes(db.name);
                          return (
                            <li key={db.name}>
                              <div className="mongo-tree-row">
                                <button type="button" className="mongo-tree-db" aria-expanded={open} onClick={() => !searching && forest.toggle(c.id, db.name)}>
                                  {open ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
                                  <Database size={13} className="mongo-tree-icon" />
                                  <span className="mongo-tree-name">{db.name}</span>
                                  <span className="mongo-quiet">{sizeLabel(db.sizeOnDisk)}</span>
                                </button>
                                {/* A collection is made in the database whose row it
                                    stands on: the dialog opens naming this one, not
                                    whichever database a tab happens to be open on. */}
                                <button
                                  type="button"
                                  className="mongo-icon-button mongo-tree-add"
                                  title={t("ui.mongo.new_collection")}
                                  aria-label={t("ui.mongo.new_collection_in", { database: db.name })}
                                  onClick={() => setCreating({ connection: c.id, database: db.name, collection: "" })}
                                >
                                  <Plus size={13} />
                                </button>
                              </div>
                              {open && (
                                <ul className="mongo-tree-list" aria-label={t("ui.mongo.collections_of", { database: db.name })}>
                                  {collections.map((coll) => {
                                    const on = shown?.id === c.id && selected?.database === db.name && selected.collection === coll.name;
                                    return (
                                      <li key={coll.name}>
                                        <button
                                          type="button"
                                          className={`mongo-tree-collection${on ? " on" : ""}`}
                                          aria-current={on ? "true" : undefined}
                                          onClick={() => openTab(c.id, { database: db.name, collection: coll.name })}
                                        >
                                          {coll.kind === "view" ? <Eye size={13} className="mongo-tree-icon" /> : <Table size={13} className="mongo-tree-icon" />}
                                          <span className="mongo-tree-name">{coll.name}</span>
                                          {coll.kind !== "collection" && <span className="mongo-kind">{coll.kind}</span>}
                                        </button>
                                      </li>
                                    );
                                  })}
                                  {
                                    /* A search that emptied a database drew it for
                                       another reason (its own name) — not for being empty. */
                                  }
                                  {!searching && tree.collections[db.name]?.length === 0 && <li className="mongo-quiet mongo-tree-empty">{t("ui.mongo.no_collections")}</li>}
                                </ul>
                              )}
                            </li>
                          );
                        })}
                      </ul>
                    </>
                  )}
                </div>
              ))}
              {searching && !found && (
                <>
                  <p className="mongo-quiet mongo-tree-empty">{t(reading ? "ui.mongo.search.reading" : "ui.mongo.search.none")}</p>
                  {!reading && folded && <p className="mongo-quiet mongo-tree-empty">{t("ui.mongo.search.folded")}</p>}
                </>
              )}
            </nav>
          </div>

          <section className="mongo-main" aria-label={selected ? keyOf(selected) : t("ui.mongo.collection")}>
            {tabs.length > 0 && (
              <div className="mongo-tabs" role="tablist" aria-label={t("ui.mongo.open_collections")}>
                {tabs.map((tab) => {
                  const on = keyOf(tab) === active;
                  return (
                    <div key={keyOf(tab)} className={`mongo-tab${on ? " active" : ""}`} title={keyOf(tab)} onAuxClick={(e) => e.button === 1 && closeTab(tab)}>
                      <button type="button" role="tab" aria-selected={on} className="mongo-tab-name" onClick={() => setActive(keyOf(tab))}>
                        {tab.collection}
                      </button>
                      <button
                        type="button"
                        className="mongo-tab-close"
                        title={t("ui.mongo.close")}
                        aria-label={t("ui.mongo.close_tab", { tab: keyOf(tab) })}
                        onClick={() => closeTab(tab)}
                      >
                        <X size={12} />
                      </button>
                    </div>
                  );
                })}
              </div>
            )}
            {/* Every open tab stays mounted, so its query and page are there when it comes back. */}
            {shown &&
              tabs.map((tab) => (
                <div key={keyOf(tab)} className="mongo-open" hidden={keyOf(tab) !== active}>
                  <Collection target={{ connection: shown.id, ...tab }} onDrop={() => setConfirm({ what: "collection", target: { connection: shown.id, ...tab } })} />
                </div>
              ))}
            {tabs.length === 0 && <p className="mongo-quiet mongo-pick">{shown && (forest.trees[shown.id]?.databases.length ?? 0) > 0 ? t("ui.mongo.pick") : ""}</p>}
          </section>
        </div>
      )}

      <ConnectionForm form={form} onChange={setForm} store={store} onSaved={(id, moved) => {
          if (moved) setServers((s) => ({ ...s, [id]: (s[id] ?? 0) + 1 }));
        }} onDelete={(c) => setConfirm({ what: "connection", connection: c })} />

      <Modal
        title={t("ui.mongo.new_collection")}
        open={creating !== null}
        onClose={() => setCreating(null)}
        footer={
          <>
            <button type="button" className="btn btn-ghost" onClick={() => setCreating(null)}>
              {t("ui.common.cancel")}
            </button>
            <button type="button" className="btn btn-primary" disabled={!creating?.database.trim() || !creating?.collection.trim() || (creating ? forest.trees[creating.connection]?.busy : false)} onClick={() => void createCollection()}>
              {t("ui.mongo.create")}
            </button>
          </>
        }
      >
        <label className="mongo-field">
          <span>{t("ui.mongo.database.new")}</span>
          <input autoFocus spellCheck={false} value={creating?.database ?? ""} onChange={(e) => creating && setCreating({ ...creating, database: e.target.value })} />
        </label>
        <label className="mongo-field">
          <span>{t("ui.mongo.collection")}</span>
          <input
            spellCheck={false}
            value={creating?.collection ?? ""}
            onChange={(e) => creating && setCreating({ ...creating, collection: e.target.value })}
            onKeyDown={(e) => {
              if (!matches(e, "accept")) return;
              e.preventDefault();
              void createCollection();
            }}
          />
        </label>
        {creating && forest.trees[creating.connection]?.error && <p className="mongo-error">{forest.trees[creating.connection]?.error}</p>}
      </Modal>

      <ConfirmModal
        title={
          confirm?.what === "connection"
            ? t("ui.mongo.delete_connection.title", { name: confirm.connection.name })
            : confirm?.what === "collection"
              ? t("ui.mongo.drop_collection.title", { database: confirm.target.database, collection: confirm.target.collection })
              : ""
        }
        action={confirm?.what === "collection" ? t("ui.mongo.drop") : t("ui.common.delete")}
        subject={confirm}
        onClose={() => setConfirm(null)}
        onConfirm={(c) => void confirmed(c)}
      >
        <p className="mongo-confirm">
          {confirm?.what === "connection" && t("ui.mongo.delete_connection.text")}
          {confirm?.what === "collection" && t("ui.mongo.drop_collection.text", { collection: confirm.target.collection })}
        </p>
      </ConfirmModal>
    </Page>
  );
}

/** A step that cannot be taken back: open while `subject` is set; Cancel, or the one button that takes it. */
function ConfirmModal<T>({ title, action, subject, onClose, onConfirm, children }: { title: string; action: string; subject: T | null; onClose: () => void; onConfirm: (subject: T) => void; children: ReactNode }) {
  return (
    <Modal
      title={title}
      open={subject !== null}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            {t("ui.common.cancel")}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            onClick={() => {
              onClose();
              if (subject !== null) onConfirm(subject);
            }}
          >
            {action}
          </button>
        </>
      }
    >
      {children}
    </Modal>
  );
}

/** One open collection: its documents, aggregations and indexes. */
function Collection({ target, onDrop }: { target: MongoTarget; onDrop: () => void }) {
  const [view, setView] = useState<View>("documents");
  return (
    <>
      <header className="mongo-main-head">
        <h2 className="mongo-namespace">
          <span className="mongo-namespace-database">{target.database}</span>
          <ChevronRight size={14} className="mongo-namespace-gap" aria-label="›" />
          {target.collection}
        </h2>
        <Tabs<View>
          label={t("ui.mongo.view")}
          tabs={[
            { id: "documents", label: t("ui.mongo.view.documents") },
            { id: "aggregations", label: t("ui.mongo.view.aggregations") },
            { id: "indexes", label: t("ui.mongo.view.indexes") },
          ]}
          value={view}
          onChange={setView}
        />
        <Dropdown
          label={<MoreHorizontal size={14} aria-label={t("ui.mongo.actions")} />}
          title={t("ui.mongo.actions")}
          options={[{ value: "drop", label: t("ui.mongo.drop.ellipsis"), hint: t("ui.mongo.drop.hint") }]}
          value=""
          onPick={onDrop}
          below
          right
        />
      </header>
      {view === "documents" && <Documents target={target} />}
      {view === "aggregations" && <Aggregations target={target} />}
      {view === "indexes" && <Indexes target={target} />}
    </>
  );
}

type FormProps = {
  form: Form | null;
  onChange: (form: Form | null) => void;
  store: ReturnType<typeof useMongoConnections>;
  /** `moved`: a saved connection now goes to another server. */
  onSaved: (id: string, moved: boolean) => void;
  onDelete: (connection: MongoConnection) => void;
};

/** Add or change a connection: a name and a connection string, tested before or after saving. */
function ConnectionForm({ form, onChange, store, onSaved, onDelete }: FormProps) {
  const [tested, setTested] = useState<{ ok: boolean; text: string } | null>(null);
  const [testing, setTesting] = useState(false);
  const uriId = useId();
  // One save at a time: a second Enter or click before the first is back would seal the connection twice.
  const saving = useRef(false);
  useEffect(() => {
    setTested(null);
    store.clearError();
  }, [form?.id, form === null]);

  if (!form) return null;
  const draft = { id: form.id, name: form.name, uri: form.uri.trim() || undefined, agent: form.agent };
  const editing = form.id !== undefined;

  const test = async () => {
    setTesting(true);
    const result = await store.test(draft);
    setTesting(false);
    setTested(result.ok ? { ok: true, text: t("ui.mongo.connected", { version: result.version }) } : { ok: false, text: result.error });
  };
  const save = async () => {
    if (saving.current) return;
    saving.current = true;
    const before = new Set(store.connections.map((c) => c.id));
    const list = await store.save(draft).finally(() => (saving.current = false));
    if (!list) return;
    onSaved(form.id ?? list.find((c) => !before.has(c.id))?.id ?? list[list.length - 1].id, editing && draft.uri !== undefined);
    onChange(null);
  };
  const saved = store.connections.find((c) => c.id === form.id);

  return (
    <Modal
      title={editing ? t("ui.mongo.edit_connection", { name: saved?.name ?? form.name }) : t("ui.mongo.new_connection")}
      open
      onClose={() => onChange(null)}
      footer={
        <>
          {editing && saved && (
            <button type="button" className="btn btn-ghost mongo-foot-left" onClick={() => onDelete(saved)}>
              <Trash2 size={14} />
              {t("ui.common.delete")}
            </button>
          )}
          <button type="button" className="btn btn-ghost" disabled={testing || (!editing && !draft.uri)} onClick={() => void test()}>
            {testing ? t("ui.mongo.testing") : t("ui.mongo.test")}
          </button>
          <button type="button" className="btn btn-ghost" onClick={() => onChange(null)}>
            {t("ui.common.cancel")}
          </button>
          <button type="button" className="btn btn-primary" disabled={!form.name.trim() || (!editing && !draft.uri)} onClick={() => void save()}>
            {t("ui.mongo.save")}
          </button>
        </>
      }
    >
      <label className="mongo-field">
        <span>{t("ui.mongo.name")}</span>
        <input autoFocus value={form.name} placeholder="Local, Staging…" onChange={(e) => onChange({ ...form, name: e.target.value })} />
      </label>
      {/* A label of its own: an info button inside a <label> takes the label's
          whole sentence as its name, and the field is then named twice. */}
      <div className="mongo-field">
        <span className="mongo-field-label">
          <label htmlFor={uriId}>
            {t("ui.mongo.uri")}
            {editing ? t("ui.mongo.uri.keep") : ""}
          </label>
          <InfoTip text={t("ui.mongo.sealed")} />
        </span>
        <input
          id={uriId}
          className="mongo-mono"
          type="password"
          spellCheck={false}
          autoComplete="off"
          value={form.uri}
          placeholder={form.saved ?? "mongodb://user:password@localhost:27017/?authSource=admin"}
          onChange={(e) => {
            setTested(null);
            onChange({ ...form, uri: e.target.value });
          }}
          onKeyDown={(e) => {
            if (!matches(e, "accept")) return;
            e.preventDefault();
            void save();
          }}
        />
      </div>
      <label className="mongo-switch-row">
        <Switch label={t("ui.mongo.agent")} on={form.agent} onChange={(agent) => onChange({ ...form, agent })} />
        {t("ui.mongo.agent.note")}
      </label>
      {tested && <p className={tested.ok ? "mongo-ok" : "mongo-error"}>{tested.text}</p>}
      {store.error && <p className="mongo-error">{store.error}</p>}
    </Modal>
  );
}

/** A collection's documents: the query bar, a page of results, and the editor. */
function Documents({ target }: { target: MongoTarget }) {
  const docs = useMongoDocuments(target);
  // The query bar as typed: a find run again — after an edit, a page turned — leaves it as it is.
  const [draft, setDraft] = useState<QueryRun>(docs.request);
  const [options, setOptions] = useState(false);
  // `id` is the document being replaced; a new one has `newId` — the ObjectId shown beside the editor.
  const [editor, setEditor] = useState<{ id?: string; text: string; newId?: string } | null>(null);
  const [deleting, setDeleting] = useState<{ id: string; text: string } | null>(null);

  const [history, setHistory] = useStoredState<QueryRan[]>(historyKey(target), [], isHistory);
  // "30 seconds ago" counts from when the menu opened, not ticking while it is open.
  const [openedAt, setOpenedAt] = useState(Date.now);
  const run = (next: Partial<FindRequest> = {}) => {
    const request = { ...draft, skip: 0, limit: docs.request.limit, ...next };
    // Kept once it ran: a query refused is not one to run again.
    void docs.find(request).then((ran) => ran && setHistory((now) => remember(now, request)));
  };
  const runAgain = ({ filter, projection, sort }: QueryRan) => {
    const query: QueryRun = { filter, projection, sort };
    setDraft((now) => ({ ...now, ...query }));
    if (query.projection || query.sort) setOptions(true);
    run(query);
  };
  const onEnter = (e: KeyboardEvent) => {
    if (!matches(e, "accept")) return;
    e.preventDefault();
    run();
  };
  const documents = docs.documents;
  const fields = useMemo(() => knownFields(documents ?? []), [documents]);
  const { skip } = docs;
  const { limit } = docs.request;
  // A document read with a projection is only part of it, maybe reshaped: replaced with what is shown, or cloned, the rest would go.
  const partial = docs.request.projection.trim() !== "";
  // By _id, so after a find again the cards follow their documents, an edit begun included; one seen
  // again on the page (a view's `$unwind`, a projection's computed _id) by how many times.
  const cardKeys = useMemo(() => {
    const seen = new Map<string, number>();
    return (documents ?? []).map((doc, i) => {
      if (doc.id === null) return `${skip}-${i}`;
      const id = doc.id;
      const times = seen.get(id) ?? 0;
      seen.set(id, times + 1);
      return times === 0 ? id : `${id}#${times}`;
    });
  }, [documents, skip]);
  /** A field's "+" or "−": the filter gets its condition, found once Find is pressed. */
  const filterBy: FilterBy = async (path, text, exclude) => {
    const filter = await docs.condition(draft.filter, path, text, exclude);
    if (filter !== undefined) setDraft((now) => ({ ...now, filter }));
  };
  // One save at a time: a held or twice-pressed Cmd+Enter would insert the documents again.
  const saving = useRef(false);
  const saveEditor = async () => {
    if (!editor || saving.current) return;
    saving.current = true;
    await save(editor).finally(() => (saving.current = false));
  };
  const save = async (editor: { id?: string; text: string; newId?: string }) => {
    if (editor.id !== undefined) return void ((await docs.replace(editor.id, editor.text)) && setEditor(null));
    const inserted = await docs.insert(editor.text, editor.newId ?? null);
    // All in, though the write concern was not met: nothing is left to insert, and the reason stays on the list.
    if (inserted.done || inserted.rest === "") setEditor(null);
    // Refused part way: the ones that went in leave the editor, so trying again does not add them twice.
    else if (inserted.rest !== null) setEditor({ text: inserted.rest, newId: editor.newId });
  };
  // A dialog's error is its own: it goes when the dialog opens or closes, not onto the list.
  const showEditor = (next: typeof editor) => {
    docs.clearError();
    setEditor(next);
  };

  return (
    <div className="mongo-view">
      <div className="mongo-query">
        <QueryField
          label={t("ui.mongo.filter")}
          kind="filter"
          fields={fields}
          value={draft.filter}
          placeholder="{ field: 'value' }"
          onChange={(filter) => setDraft((now) => ({ ...now, filter }))}
          onKeyDown={onEnter}
          lead={
            <Dropdown
              label={<History size={14} />}
              title={t("ui.mongo.history")}
              heading={t("ui.mongo.history.heading")}
              emptyLabel={t("ui.mongo.history.empty")}
              onOpen={() => setOpenedAt(Date.now())}
              below
              options={history.map((query, i) => ({
                value: String(i),
                label: query.filter || "{}",
                hint: [ranAgo(query.at, openedAt), query.projection && `project ${query.projection}`, query.sort && `sort ${query.sort}`].filter(Boolean).join(" · "),
              }))}
              value=""
              onPick={(value) => runAgain(history[Number(value)])}
            />
          }
        />
        <button type="button" className="btn btn-ghost" aria-expanded={options} onClick={() => setOptions(!options)}>
          {t("ui.mongo.options")}
          {options ? <ChevronDown size={13} /> : <ChevronRight size={13} />}
        </button>
        <button type="button" className="btn btn-ghost" disabled={docs.busy} onClick={() => setDraft({ ...draft, filter: "", projection: "", sort: "" })}>
          {t("ui.mongo.reset")}
        </button>
        <button type="button" className="btn btn-primary" disabled={docs.busy} onClick={() => run()}>
          {t("ui.mongo.find")}
        </button>
      </div>
      {options && (
        <div className="mongo-query mongo-query-options">
          <QueryField label={t("ui.mongo.project")} kind="projection" fields={fields} value={draft.projection} placeholder="{ field: 1 }" onChange={(projection) => setDraft((now) => ({ ...now, projection }))} onKeyDown={onEnter} />
          <QueryField label={t("ui.mongo.sort")} kind="sort" fields={fields} value={draft.sort} placeholder="{ field: -1 }" onChange={(sort) => setDraft((now) => ({ ...now, sort }))} onKeyDown={onEnter} />
        </div>
      )}

      <div className="mongo-toolbar">
        <button type="button" className="btn btn-ghost" onClick={() => showEditor({ text: newDocument(), newId: newObjectId() })}>
          <Plus size={14} />
          {t("ui.mongo.insert")}
        </button>
        <span className="mongo-spacer" />
        {documents && <span className="mongo-quiet">{pageRange(skip, documents.length, docs.total)}</span>}
        {documents && docs.total === null && (
          <button type="button" className="btn btn-ghost mongo-count" title={t("ui.mongo.count.title")} disabled={docs.counting} onClick={() => void docs.count()}>
            {docs.counting && <Loader2 size={12} className="mongo-spin" />}
            {docs.counting ? t("ui.mongo.counting") : t("ui.mongo.count")}
          </button>
        )}
        <Dropdown
          label={t("ui.mongo.per_page", { count: limit })}
          title={t("ui.mongo.per_page.title")}
          options={LIMITS.map((n) => ({ value: String(n), label: t("ui.mongo.per_page", { count: n }) }))}
          value={String(limit)}
          onPick={(value) => run({ limit: Number(value) })}
          below
          right
        />
        <button type="button" className="mongo-icon-button" title={t("ui.mongo.prev")} aria-label={t("ui.mongo.prev")} disabled={docs.busy || !docs.hasPrevious} onClick={docs.previous}>
          <ChevronLeft size={14} />
        </button>
        <button
          type="button"
          className="mongo-icon-button"
          title={t("ui.mongo.next")}
          aria-label={t("ui.mongo.next")}
          disabled={docs.busy || !docs.hasNext}
          onClick={() => void docs.next()}
        >
          <ChevronRight size={14} />
        </button>
        <button type="button" className="mongo-icon-button" title={t("ui.mongo.find_again")} aria-label={t("ui.mongo.find_again")} disabled={docs.busy} onClick={() => void docs.find({ ...docs.request, skip })}>
          <RefreshCw size={13} className={docs.busy ? "mongo-spin" : undefined} />
        </button>
      </div>

      {docs.error && !editor && <ErrorNote message={docs.error} onClose={docs.clearError} />}
      {!documents && docs.busy && (
        <p className="mongo-quiet mongo-loading" role="status">
          <Loader2 size={14} className="mongo-spin" />
          {t("ui.mongo.loading")}
        </p>
      )}
      {documents && documents.length === 0 && !docs.error && <p className="mongo-quiet">{t("ui.mongo.no_match")}</p>}
      <div className="mongo-documents" aria-busy={docs.busy}>
        {documents?.map((doc, i) => {
          // Not under a projection: it reshapes what is shown — `$slice`, `$elemMatch`, a computed field — so a path on the card
          // is not one in the document, and it can compute the _id too, `{ _id: "$parentId" }`. Nothing is done by it there.
          const id = partial ? null : doc.id;
          return (
            <DocumentCard
              key={cardKeys[i]}
              doc={doc}
              onSave={id !== null ? (changes) => docs.setFields(id, changes) : undefined}
              error={docs.error}
              filterBy={filterBy}
              actions={
                id !== null && (
                  <>
                    <button type="button" className="mongo-icon-button" title={t("ui.mongo.edit")} aria-label={t("ui.mongo.edit_document.aria")} onClick={() => showEditor({ id, text: doc.text })}>
                      <Pencil size={13} />
                    </button>
                    <button type="button" className="mongo-icon-button" title={t("ui.mongo.clone")} aria-label={t("ui.mongo.clone.aria")} onClick={() => showEditor({ text: withoutId(doc.text), newId: newObjectId() })}>
                      <CopyPlus size={13} />
                    </button>
                    <button type="button" className="mongo-icon-button" title={t("ui.common.delete")} aria-label={t("ui.mongo.delete_document.aria")} onClick={() => setDeleting({ id, text: doc.text })}>
                      <Trash2 size={13} />
                    </button>
                  </>
                )
              }
            />
          );
        })}
      </div>

      <Modal
        title={editor?.id !== undefined ? t("ui.mongo.edit_document") : t("ui.mongo.insert_document")}
        open={editor !== null}
        onClose={() => showEditor(null)}
        wide
        footer={
          <>
            <button type="button" className="btn btn-ghost" onClick={() => showEditor(null)}>
              {t("ui.common.cancel")}
            </button>
            <button type="button" className="btn btn-primary" disabled={docs.busy} onClick={() => void saveEditor()}>
              {editor?.id !== undefined ? t("ui.mongo.replace") : t("ui.mongo.insert.button")}
            </button>
          </>
        }
      >
        <p className="mongo-quiet">
          {editor?.id !== undefined ? t("ui.mongo.editor.replace") : t("ui.mongo.editor.insert")}{" "}
          {t("ui.mongo.editor.syntax")}
        </p>
        {editor && editor.id === undefined && editor.newId !== undefined && (
          <NewIdField id={editor.newId} onRegenerate={() => setEditor({ ...editor, newId: newObjectId() })} />
        )}
        <textarea
          className="mongo-editor mongo-mono"
          autoFocus
          spellCheck={false}
          rows={18}
          value={editor?.text ?? ""}
          onChange={(e) => editor && setEditor({ ...editor, text: e.target.value })}
          onKeyDown={(e) => {
            if (!matches(e, "mongoRun")) return;
            e.preventDefault();
            void saveEditor();
          }}
        />
        {docs.error && <ErrorNote message={docs.error} onClose={docs.clearError} />}
      </Modal>
      <ConfirmModal title={t("ui.mongo.delete_document.title")} action={t("ui.common.delete")} subject={deleting} onClose={() => setDeleting(null)} onConfirm={(doc) => void docs.remove(doc.id)}>
        <pre className="mongo-document-text mongo-mono mongo-confirm-doc">{deleting?.text.split("\n").slice(0, 8).join("\n")}</pre>
      </ConfirmModal>
    </div>
  );
}

type QueryFieldProps = {
  label: string;
  kind: QueryKind;
  /** The fields of the documents shown, suggested as a key is typed. */
  fields: KnownField[];
  value: string;
  placeholder: string;
  onChange: (value: string) => void;
  onKeyDown: (e: KeyboardEvent) => void;
  /** A control between the label and the text, behind a line of its own. */
  lead?: ReactNode;
};

/**
 * A query typed in mongosh's syntax, helped: brackets and quotes close
 * themselves, a key being typed gets the documents' fields — or, after `$`,
 * the operators — in a list under it, and examples are a click away.
 */
function QueryField({ label, kind, fields, value, placeholder, onChange, onKeyDown, lead }: QueryFieldProps) {
  const id = useId();
  const input = useRef<HTMLInputElement>(null);
  // Where the caret is while the field has focus; `null` keeps the list closed.
  const [caret, setCaret] = useState<number | null>(null);
  const [active, setActive] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  // The selection an edit leaves, set once React has put its text in.
  const selection = useRef<[number, number] | null>(null);
  useLayoutEffect(() => {
    if (!selection.current || !input.current) return;
    input.current.setSelectionRange(...selection.current);
    // The caret is where it was put, whatever a select event read before the text went in.
    setCaret(selection.current[1]);
    selection.current = null;
  });

  const shown = caret === null || dismissed ? null : suggest(value, caret, fields, kind);
  const edit = (next: TextEdit) => {
    selection.current = [next.start, next.end];
    onChange(next.text);
    setCaret(next.end);
    setActive(0);
    setDismissed(false);
  };
  const pick = (suggestion: Suggestion) => shown && edit(apply(value, shown, suggestion.insert));

  const keyDown = (e: KeyboardEvent<HTMLInputElement>) => {
    if (shown) {
      const moves = matches(e, "mongoSuggestNext") ? 1 : matches(e, "mongoSuggestPrev") ? -1 : 0;
      if (moves) {
        e.preventDefault();
        return setActive((active + moves + shown.items.length) % shown.items.length);
      }
      if (matches(e, "mongoSuggestPick")) {
        e.preventDefault();
        return void pick(shown.items[Math.min(active, shown.items.length - 1)]);
      }
      if (matches(e, "close")) {
        e.stopPropagation();
        return setDismissed(true);
      }
    }
    // An opener typed brings its closer; Backspace between the two takes both.
    const { selectionStart: start, selectionEnd: end } = e.currentTarget;
    const plain = !e.ctrlKey && !e.metaKey && !e.altKey && start !== null && end !== null;
    const paired = !plain ? null : matches(e, "mongoPairErase") ? erased(value, start, end) : e.key.length === 1 ? typed(value, start, end, e.key) : null;
    if (paired) {
      e.preventDefault();
      return edit(paired);
    }
    onKeyDown(e);
  };

  return (
    <div className="mongo-query-field">
      <label htmlFor={id}>{label}</label>
      {lead && <span className="mongo-query-lead">{lead}</span>}
      <input
        ref={input}
        id={id}
        className="mongo-mono"
        role="combobox"
        aria-autocomplete="list"
        aria-expanded={!!shown}
        aria-controls={shown ? `${id}-list` : undefined}
        aria-activedescendant={shown ? `${id}-${Math.min(active, shown.items.length - 1)}` : undefined}
        autoComplete="off"
        spellCheck={false}
        value={value}
        placeholder={placeholder}
        onChange={(e) => {
          onChange(e.target.value);
          setCaret(e.target.selectionStart);
          setActive(0);
          setDismissed(false);
        }}
        onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
        onBlur={() => setCaret(null)}
        onKeyDown={keyDown}
      />
      <Dropdown
        label={<Lightbulb size={12} />}
        title={t("ui.mongo.examples")}
        heading={t("ui.mongo.examples.heading", { field: label.toLowerCase() })}
        options={EXAMPLES[kind].map((example) => ({ value: example.label, label: t(example.label), hint: example.text }))}
        value=""
        onPick={(picked) => {
          const text = EXAMPLES[kind].find((example) => example.label === picked)?.text ?? "";
          const at = text.indexOf("field");
          selection.current = at < 0 ? [text.length, text.length] : [at, at + "field".length];
          onChange(text);
          input.current?.focus();
        }}
        below
        right
      />
      {shown && (
        <div className="mongo-suggest" role="listbox" id={`${id}-list`} aria-label={t("ui.mongo.suggest", { field: label.toLowerCase() })}>
          {shown.items.map((item, i) => (
            <div
              key={item.label}
              id={`${id}-${i}`}
              role="option"
              aria-selected={i === active}
              className={`mongo-suggest-item${i === active ? " active" : ""}`}
              // Picked without taking the focus from the field.
              onPointerDown={(e) => {
                e.preventDefault();
                pick(item);
              }}
            >
              <span className="mongo-mono">{item.label}</span>
              <span className="mongo-suggest-detail">{item.asks ? t(item.asks) : item.detail}</span>
              {i === 0 && i === active && <kbd className="mongo-suggest-key">Tab</kbd>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

/** A value as one would paste it: a string without its quotes. */
const plain = (value: { text: string; bson: string }) => (value.bson === "String" ? (JSON.parse(value.text) as string) : value.text);

/** A new document's `_id`: shown apart from the editor, to copy on its own or to make again. */
function NewIdField({ id, onRegenerate }: { id: string; onRegenerate: () => void }) {
  const { copied, copy } = useCopied();
  return (
    <div className="mongo-id-field">
      <span className="mongo-id-label mongo-mono">_id</span>
      <code className="mongo-id-value mongo-mono">{id}</code>
      <button type="button" className="mongo-icon-button" title={t("ui.mongo.copy")} aria-label={t("ui.mongo.copy_path", { path: "_id" })} onClick={() => copy(id)}>
        {copied ? <Check size={12} /> : <Copy size={12} />}
      </button>
      <button type="button" className="mongo-icon-button" title={t("ui.mongo.id.regenerate")} aria-label={t("ui.mongo.id.regenerate")} onClick={onRegenerate}>
        <RefreshCw size={12} />
      </button>
    </div>
  );
}

function CopyButton({ text, label }: { text: string; label: string }) {
  const { copied, copy } = useCopied();
  return (
    <button type="button" className="mongo-icon-button mongo-copy" title={t("ui.mongo.copy")} aria-label={label} onClick={() => copy(text)}>
      {copied ? <Check size={12} /> : <Copy size={12} />}
    </button>
  );
}

/** Adds a field's condition to the filter: `path` as a query reads it, an array's index left out so any item matches. */
type FilterBy = (path: string[], text: string, exclude: boolean) => void;

/** A card being edited: each field opened on it, by its path as JSON, with the text it had and has now. */
type Drafts = Record<string, { path: string[]; was: string; text: string }>;

/**
 * A field or item added on a card being edited, into the object or array at
 * `parent`. An item goes after the `from` the array had, in the order added:
 * `$set` on the index past the end appends, as on a new name it adds a field.
 */
type Added = { id: number; parent: string[]; array: boolean; from: number; name: string; text: string };

/** What a field on a card being edited reaches: its draft, and the card's open, change, add, save and cancel. */
type Edit = {
  drafts: Drafts | null;
  added: Added[];
  open: (path: string[], text: string) => void;
  change: (path: string[], text: string) => void;
  add: (parent: string[], array: boolean, from: number) => void;
  changeAdded: (id: number, change: Partial<Pick<Added, "name" | "text">>) => void;
  drop: (id: number) => void;
  save: () => void;
  cancel: () => void;
};

const sameParent = (a: string[], b: string[]) => a.length === b.length && a.every((key, i) => key === b[i]);

/** Where an added one goes: its name, or for an item the index after those added before it. */
const addedKey = (one: Added, all: Added[]) => (one.array ? String(one.from + all.filter((a) => a.array && sameParent(a.parent, one.parent)).indexOf(one)) : one.name);

/**
 * A document: a head with its size and actions, then a field to a line — what
 * nests closed until opened, along a guide — each with its type at the end.
 * With `onSave`, a field double-clicked puts the card in edit mode: more can be
 * opened, and Save sends every change at once.
 */
function DocumentCard({ doc, actions, onSave, error, filterBy }: { doc: MongoDocument; actions?: ReactNode; onSave?: (changes: FieldChange[]) => Promise<boolean>; error?: string | null; filterBy?: FilterBy }) {
  const [unfolded, setUnfolded] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [drafts, setDrafts] = useState<Drafts | null>(null);
  const [added, setAdded] = useState<Added[]>([]);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const { copied, copy } = useCopied();
  const long = doc.fields.length > FOLDED_FIELDS;
  const changed: FieldChange[] = [
    ...Object.values(drafts ?? {})
      .filter((draft) => draft.text !== draft.was)
      .map(({ path, text }) => ({ path, text })),
    ...added.map((one) => ({ path: [...one.parent, addedKey(one, added)], text: one.text })),
  ];
  const cancel = () => {
    setDrafts(null);
    setAdded([]);
    setFailed(false);
  };
  const save = async () => {
    if (!onSave || saving) return;
    if (changed.length === 0) return cancel();
    setSaving(true);
    const saved = await onSave(changed);
    setSaving(false);
    setFailed(!saved);
    if (saved) cancel();
  };
  const edit: Edit | undefined = onSave && {
    drafts,
    added,
    open: (path, text) => setDrafts((all) => ({ [JSON.stringify(path)]: { path, was: text, text }, ...all })),
    change: (path, text) => setDrafts((all) => all && { ...all, [JSON.stringify(path)]: { ...all[JSON.stringify(path)], text } }),
    add: (parent, array, from) => {
      setDrafts((all) => all ?? {});
      setAdded((all) => [...all, { id: (all[all.length - 1]?.id ?? 0) + 1, parent, array, from, name: "", text: "" }]);
    },
    changeAdded: (id, change) => setAdded((all) => all.map((one) => (one.id === id ? { ...one, ...change } : one))),
    drop: (id) => setAdded((all) => all.filter((one) => one.id !== id)),
    save: () => void save(),
    cancel,
  };
  return (
    <article className={`mongo-document${drafts ? " mongo-document-editing" : ""}`}>
      <header className="mongo-document-head">
        <span className="mongo-document-count">{t("ui.mongo.fields" as PluralBase, { count: doc.fields.length })}</span>
        <div className="mongo-document-actions">
          <button type="button" className="mongo-icon-button" title={expanded ? t("ui.mongo.collapse_all") : t("ui.mongo.expand_all")}
            aria-label={expanded ? t("ui.mongo.collapse_all") : t("ui.mongo.expand_all")} onClick={() => setExpanded(!expanded)}>
            {expanded ? <ChevronsDownUp size={13} /> : <ChevronsUpDown size={13} />}
          </button>
          <button type="button" className="mongo-icon-button" title={t("ui.mongo.copy")} aria-label={t("ui.mongo.copy.aria")} onClick={() => copy(doc.text)}>
            {copied ? <Check size={13} /> : <Copy size={13} />}
          </button>
          {actions}
        </div>
      </header>
      <div className="mongo-document-body">
        {/* Remounted on "Expand all" / "Collapse all", so every field starts as it says; the drafts live here, above it. */}
        <Fields key={String(expanded)} entries={long && !unfolded ? doc.fields.slice(0, FOLDED_FIELDS) : doc.fields} open={expanded} path={[]} where={[]} edit={edit} filterBy={filterBy} />
        {long && (
          <button type="button" className="mongo-unfold" onClick={() => setUnfolded(!unfolded)}>
            {unfolded ? t("ui.mongo.show.less") : t("ui.mongo.show.more" as PluralBase, { count: doc.fields.length - FOLDED_FIELDS })}
          </button>
        )}
        {edit && drafts && (
          <button type="button" className="mongo-add-field" onClick={() => edit.add([], false, 0)}>
            <Plus size={12} />
            {t("ui.mongo.add_field")}
          </button>
        )}
      </div>
      {drafts && (
        <footer className="mongo-document-foot">
          {failed && error ? (
            <span className="mongo-error">{error}</span>
          ) : (
            <span className="mongo-quiet">
              {changed.length === 0
                ? t("ui.mongo.edit.hint")
                : t("ui.mongo.changed" as PluralBase, { count: changed.length })}
            </span>
          )}
          <button type="button" className="btn btn-ghost" onClick={cancel}>
            {t("ui.common.cancel")}
          </button>
          <button type="button" className="btn btn-primary" disabled={saving} onClick={() => void save()}>
            {t("ui.mongo.save")}
          </button>
        </footer>
      )}
    </article>
  );
}

/** `path` is where the entries are, as an update names it; `where`, as a query does — an array's indexes left out. */
type FieldsProps = { entries: [string, Shown][]; open: boolean; path: string[]; where: string[]; array?: boolean; edit?: Edit; filterBy?: FilterBy };

function Fields({ entries, open, path, where, array, edit, filterBy }: FieldsProps) {
  return (
    <ul className="mongo-tree-fields">
      {entries.map(([name, value]) => (
        <Field key={name} name={name} value={value} open={open} path={[...path, name]} where={array ? where : [...where, name]} edit={edit} filterBy={filterBy} />
      ))}
      {edit?.added.filter((one) => sameParent(one.parent, path)).map((one) => <AddedField key={one.id} one={one} edit={edit} />)}
    </ul>
  );
}

/** A field or item added while editing: a name and a value, or for an item its index and a value. */
function AddedField({ one, edit }: { one: Added; edit: Edit }) {
  const into = one.parent.join(".") || t("ui.mongo.document");
  const keyDown = (e: KeyboardEvent) => {
    if (matches(e, "accept")) {
      e.preventDefault();
      edit.save();
    } else if (matches(e, "close")) {
      e.stopPropagation();
      edit.cancel();
    }
  };
  return (
    <li className="mongo-entry">
      {one.array ? (
        <span className="mongo-entry-key">{addedKey(one, edit.added)}</span>
      ) : (
        <input
          className="mongo-entry-input mongo-entry-name"
          aria-label={t("ui.mongo.field.name", { path: into })}
          placeholder="name"
          autoFocus
          spellCheck={false}
          value={one.name}
          onChange={(e) => edit.changeAdded(one.id, { name: e.target.value })}
          onKeyDown={keyDown}
        />
      )}
      {": "}
      <input
        className="mongo-entry-input"
        aria-label={one.array ? t("ui.mongo.item.value", { path: into }) : t("ui.mongo.field.value", { path: into })}
        placeholder={'"text", 5, { a: 1 }, []'}
        autoFocus={one.array}
        spellCheck={false}
        value={one.text}
        onChange={(e) => edit.changeAdded(one.id, { text: e.target.value })}
        onKeyDown={keyDown}
      />
      <button type="button" className="mongo-icon-button mongo-entry-drop" title={t("ui.mongo.remove")} aria-label={one.array ? t("ui.mongo.item.remove", { path: into }) : t("ui.mongo.field.remove", { path: into })} onClick={() => edit.drop(one.id)}>
        <X size={12} />
      </button>
    </li>
  );
}

/**
 * One field: its key in bold, its value — clicked, a long one wraps instead of
 * being cut; double-clicked, it opens for editing — and its type at the end of
 * the line; an object or array is a toggle for what is in it.
 */
function Field({ name, value, open, path, where, edit, filterBy }: { name: string; value: Shown; open: boolean; path: string[]; where: string[]; edit?: Edit; filterBy?: FilterBy }) {
  const [shown, setShown] = useState(open);
  const [wrapped, setWrapped] = useState(false);
  if (value.kind === "value") {
    const draft = edit?.drafts?.[JSON.stringify(path)];
    // The _id never changes in place: the server refuses, and the backend before it.
    const editable = edit && path[0] !== "_id";
    return (
      <li className="mongo-entry">
        {filterBy && !edit?.drafts && (
          <span className="mongo-entry-filter">
            <button type="button" title={t("ui.mongo.filter.by.hint")} aria-label={t("ui.mongo.filter.by", { path: where.join(".") })} onClick={() => filterBy(where, value.text, false)}>
              <Plus size={11} />
            </button>
            <button type="button" title={t("ui.mongo.filter.out.hint")} aria-label={t("ui.mongo.filter.out", { path: where.join(".") })} onClick={() => filterBy(where, value.text, true)}>
              <Minus size={11} />
            </button>
          </span>
        )}
        <span className="mongo-entry-key">{name}</span>
        {": "}
        {draft ? (
          <input
            className={`mongo-entry-input${draft.text !== draft.was ? " mongo-entry-changed" : ""}`}
            aria-label={t("ui.mongo.edit_path", { path: path.join(".") })}
            autoFocus
            spellCheck={false}
            value={draft.text}
            onChange={(e) => edit!.change(path, e.target.value)}
            onKeyDown={(e) => {
              if (matches(e, "accept")) {
                e.preventDefault();
                edit!.save();
              } else if (matches(e, "close")) {
                e.stopPropagation();
                edit!.cancel();
              }
            }}
          />
        ) : (
          <span
            className={`mongo-entry-value mongo-bson-${value.bson}${wrapped ? " mongo-entry-wrapped" : ""}`}
            title={editable ? t("ui.mongo.dblclick") : undefined}
            // A drag that selects text ends in a click too; that one is a copy, not a toggle.
            onClick={() => !window.getSelection()?.toString() && setWrapped(!wrapped)}
            onDoubleClick={editable ? () => edit.open(path, value.text) : undefined}
          >
            {value.text}
          </span>
        )}
        <CopyButton text={plain(value)} label={t("ui.mongo.copy_path", { path: name })} />
        <span className="mongo-entry-type">{value.bson}</span>
      </li>
    );
  }
  const entries: [string, Shown][] = value.kind === "object" ? value.fields : value.items.map((item, i) => [String(i), item]);
  const kind = value.kind === "object" ? `Object (${value.fields.length})` : `Array (${value.items.length})`;
  return (
    <li className="mongo-entry mongo-entry-nest">
      <div className="mongo-entry-head">
        {edit?.drafts && (
          <span className="mongo-entry-filter">
            <button
              type="button"
              title={value.kind === "array" ? t("ui.mongo.add.item") : t("ui.mongo.add.field")}
              aria-label={value.kind === "array"
            ? t("ui.mongo.add.item.to", { path: path.join(".") })
            : t("ui.mongo.add.field.to", { path: path.join(".") })}
              onClick={() => {
                setShown(true);
                edit.add(path, value.kind === "array", value.kind === "array" ? value.items.length : 0);
              }}
            >
              <Plus size={11} />
            </button>
          </span>
        )}
        {/* Only the chevron toggles: the key and the type are text the user selects and copies. */}
        <button type="button" className="mongo-entry-toggle" aria-expanded={shown} aria-label={`${name} ${kind}`} onClick={() => setShown(!shown)}>
          <ChevronRight size={12} />
        </button>
        <span className="mongo-entry-key">{name}</span>
        <span className="mongo-entry-type">{kind}</span>
      </div>
      {shown && <Fields entries={entries} open={open} path={path} where={where} array={value.kind === "array"} edit={edit} filterBy={filterBy} />}
    </li>
  );
}

const PIPELINE = "[\n  { $match: {} },\n  { $limit: 20 }\n]";

/** A pipeline run on the collection; its results read-only. */
function Aggregations({ target }: { target: MongoTarget }) {
  const aggregation = useMongoAggregation(target);
  const [pipeline, setPipeline] = useState(PIPELINE);
  // A pipeline that writes into a collection, held until asked: the text is the one asked about.
  const [asking, setAsking] = useState<{ pipeline: string; stage: string } | null>(null);
  const run = async () => {
    const stage = await aggregation.run(pipeline);
    if (stage) setAsking({ pipeline, stage });
  };
  return (
    <div className="mongo-view">
      <label className="mongo-field">
        <span>{t("ui.mongo.pipeline")}</span>
        <textarea
          className="mongo-editor mongo-mono"
          spellCheck={false}
          rows={8}
          value={pipeline}
          onChange={(e) => setPipeline(e.target.value)}
          onKeyDown={(e) => {
            if (!matches(e, "mongoRun")) return;
            e.preventDefault();
            void run();
          }}
        />
      </label>
      <div className="mongo-toolbar">
        <button type="button" className="btn btn-primary" disabled={aggregation.busy} onClick={() => void run()}>
          <Play size={13} />
          {t("ui.mongo.run")}
        </button>
        <span className="mongo-spacer" />
        {aggregation.results && (
          <span className="mongo-quiet">
            {aggregation.results.length === 200
              ? t("ui.mongo.first_200")
              : t("ui.mongo.results" as PluralBase, { count: aggregation.results.length })}
          </span>
        )}
      </div>
      {aggregation.error && <p className="mongo-error">{aggregation.error}</p>}
      <div className="mongo-documents">
        {aggregation.results?.map((doc, i) => <DocumentCard key={`${i}-${doc.text.length}`} doc={doc} />)}
      </div>
      <ConfirmModal title={t("ui.mongo.pipeline.ask", { stage: asking?.stage ?? "" })} action={t("ui.mongo.run")} subject={asking} onClose={() => setAsking(null)} onConfirm={(asked) => void aggregation.run(asked.pipeline, true)}>
        <p className="mongo-confirm">
          {asking?.stage === "$out" ? t("ui.mongo.pipeline.out") : t("ui.mongo.pipeline.merge")}
          {t("ui.mongo.pipeline.ask.tail")}
        </p>
      </ConfirmModal>
    </div>
  );
}

/** A collection's indexes; one made with its keys, one dropped after asking. */
function Indexes({ target }: { target: MongoTarget }) {
  const indexes = useMongoIndexes(target);
  const [making, setMaking] = useState<{ keys: string; name: string; unique: boolean } | null>(null);
  const [dropping, setDropping] = useState<IndexView | null>(null);
  const make = async () => {
    if (making && (await indexes.create(making.keys, making.unique, making.name))) setMaking(null);
  };
  const showMaking = (next: typeof making) => {
    indexes.clearError();
    setMaking(next);
  };
  const properties = (index: IndexView) =>
    [index.unique && "unique", index.sparse && "sparse", index.ttlSeconds !== null && `TTL ${index.ttlSeconds}s`, index.partial && `partial ${index.partial}`].filter(Boolean).join(" · ");

  return (
    <div className="mongo-view">
      <div className="mongo-toolbar">
        <button type="button" className="btn btn-ghost" onClick={() => showMaking({ keys: "{ field: 1 }", name: "", unique: false })}>
          <Plus size={14} />
          {t("ui.mongo.create_index")}
        </button>
        <span className="mongo-spacer" />
        <span className="mongo-quiet">{indexes.indexes.length > 0 && t("ui.mongo.indexes.count" as PluralBase, { count: indexes.indexes.length })}</span>
      </div>
      {indexes.error && !making && <ErrorNote message={indexes.error} onClose={indexes.clearError} />}
      <table className="mongo-indexes">
        <thead>
          <tr>
            <th>{t("ui.mongo.name")}</th>
            <th>{t("ui.mongo.keys")}</th>
            <th>{t("ui.mongo.properties")}</th>
            <th aria-label={t("ui.mongo.actions")} />
          </tr>
        </thead>
        <tbody>
          {indexes.indexes.map((index) => (
            <tr key={index.name}>
              <td>{index.name}</td>
              <td className="mongo-mono">{index.keys}</td>
              <td className="mongo-quiet">{properties(index)}</td>
              <td>
                {index.name !== "_id_" && (
                  <button type="button" className="mongo-icon-button" title={t("ui.mongo.drop_index")} aria-label={t("ui.mongo.drop_index.aria", { name: index.name })} onClick={() => setDropping(index)}>
                    <Trash2 size={13} />
                  </button>
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>

      <Modal
        title={t("ui.mongo.create_index")}
        open={making !== null}
        onClose={() => showMaking(null)}
        footer={
          <>
            <button type="button" className="btn btn-ghost" onClick={() => showMaking(null)}>
              {t("ui.common.cancel")}
            </button>
            <button type="button" className="btn btn-primary" disabled={indexes.busy} onClick={() => void make()}>
              {t("ui.mongo.create")}
            </button>
          </>
        }
      >
        <label className="mongo-field">
          <span>{t("ui.mongo.keys.hint")}</span>
          <input autoFocus className="mongo-mono" spellCheck={false} value={making?.keys ?? ""} onChange={(e) => making && setMaking({ ...making, keys: e.target.value })} />
        </label>
        <label className="mongo-field">
          <span>{t("ui.mongo.name.hint")}</span>
          <input spellCheck={false} value={making?.name ?? ""} onChange={(e) => making && setMaking({ ...making, name: e.target.value })} />
        </label>
        <label className="mongo-switch-row">
          <Switch label={t("ui.mongo.unique")} on={making?.unique ?? false} onChange={(unique) => making && setMaking({ ...making, unique })} />
          {t("ui.mongo.unique.note")}
        </label>
        {indexes.error && <ErrorNote message={indexes.error} onClose={indexes.clearError} />}
      </Modal>
      <ConfirmModal title={t("ui.mongo.drop_index.title", { name: dropping?.name ?? "" })} action={t("ui.mongo.drop")} subject={dropping} onClose={() => setDropping(null)} onConfirm={(index) => void indexes.drop(index.name)}>
        <p className="mongo-confirm">
          {t("ui.mongo.drop_index.text", {
            keys: dropping?.keys ?? "",
            duplicates: dropping?.unique ? t("ui.mongo.drop_index.duplicates") : "",
          })}
        </p>
      </ConfirmModal>
    </div>
  );
}
