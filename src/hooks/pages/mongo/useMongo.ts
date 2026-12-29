import { useCallback, useEffect, useRef, useState } from "react";
import { useLiveRead } from "../../ui/useLiveRead";
import {
  EMPTY_FIND,
  mongoAggregate,
  mongoCollectionCreate,
  mongoCollectionDrop,
  mongoCollections,
  mongoConnectionDelete,
  mongoConnectionSave,
  mongoConnectionTest,
  mongoConnections,
  mongoDatabases,
  mongoDisconnect,
  mongoDelete,
  mongoFilterAdd,
  mongoCount,
  mongoFind,
  mongoFindClose,
  mongoFindMore,
  mongoIndexCreate,
  mongoIndexDrop,
  mongoIndexes,
  mongoInsert,
  mongoReplace,
  mongoSetFields,
  type CollectionInfo,
  type ConnectionDraft,
  type DatabaseInfo,
  type FieldChange,
  type FindPage,
  type FindRequest,
  type IndexView,
  type MongoConnection,
  type MongoDocument,
  type MongoTarget,
} from "../../../lib/pages/mongo/mongo";
import { errorText } from "../../../lib/ui/i18n";

// No channel: only this page changes what it shows, and each change answers
// with the list after it or reads again.
const unchanging = () => Promise.resolve(() => {});

const keyOf = (target: MongoTarget | null) => (target ? `${target.connection}\u0000${target.database}\u0000${target.collection}` : "");

/**
 * What one view asks the backend: busy while a call runs, its error kept
 * until the next. A read that lands after the view moved on (another
 * collection, another connection) is dropped — `key` says which one it is for.
 */
function useCalls(key: string) {
  const current = useRef(key);
  current.current = key;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    setError(null);
    setBusy(false);
  }, [key]);

  /** `work`'s result, or `undefined` when it failed or was for a view since left. */
  const call = useCallback(async <T>(work: () => Promise<T>): Promise<T | undefined> => {
    const asked = current.current;
    setBusy(true);
    setError(null);
    try {
      const result = await work();
      return asked === current.current ? result : undefined;
    } catch (e) {
      if (asked === current.current) setError(errorText(e));
      return undefined;
    } finally {
      if (asked === current.current) setBusy(false);
    }
  }, []);
  return { busy, error, setError, call };
}

/** The saved connections: read once, and answered with the list by each change. */
export function useMongoConnections() {
  const { value: connections, setValue, error, setError } = useLiveRead(mongoConnections, unchanging, [] as MongoConnection[]);

  /** The list after it, or `null` with the reason in `error`. */
  const change = async (work: () => Promise<MongoConnection[]>): Promise<MongoConnection[] | null> => {
    try {
      const list = await work();
      setValue(list);
      setError(null);
      return list;
    } catch (e) {
      setError(errorText(e));
      return null;
    }
  };

  return {
    connections,
    error,
    save: (draft: ConnectionDraft) => change(() => mongoConnectionSave(draft)),
    remove: async (id: string) => (await change(() => mongoConnectionDelete(id))) !== null,
    clearError: () => setError(null),
    /** The server's version, or why it could not be reached. */
    test: async (draft: ConnectionDraft): Promise<{ ok: true; version: string } | { ok: false; error: string }> => {
      try {
        return { ok: true, version: await mongoConnectionTest(draft) };
      } catch (e) {
        return { ok: false, error: errorText(e) };
      }
    },
  };
}

/** One connection's tree: asleep until its row is expanded (docs/68). */
export type ConnectionTree = {
  expanded: boolean;
  connected: boolean;
  busy: boolean;
  error: string | null;
  databases: DatabaseInfo[];
  collections: Record<string, CollectionInfo[]>;
  open: string[];
};

const asleep = (): ConnectionTree => ({ expanded: false, connected: false, busy: false, error: null, databases: [], collections: {}, open: [] });

/**
 * The reading a call belongs to: its key and generation, taken once by the
 * operation that owns it, not by each call the operation makes — a disconnect
 * or a new URI ends it, and no call of that operation may start after.
 */
type Reading = { key: string; gen: number };

/**
 * Every saved connection's tree, as Compass's sidebar lists them: a row each,
 * asleep until expanded, each keeping its own databases, collections and reads
 * in flight. `servers` bumps a connection's generation when it gets a new URI.
 */
export function useMongoForest(connections: MongoConnection[], servers: Record<string, number>) {
  const [trees, setTrees] = useState<Record<string, ConnectionTree>>({});
  const treesRef = useRef(trees);
  treesRef.current = trees;
  // A read in flight belongs to the generation and server it started in: a
  // disconnect or a new URI ends it, so a late answer cannot revive a tree let go.
  const generation = useRef<Record<string, number>>({});
  const keys = useRef<Record<string, string>>({});
  const live = (id: string, key: string, gen: number) => keys.current[id] === key && (generation.current[id] ?? 0) === gen;
  const patch = (id: string, fn: (t: ConnectionTree) => ConnectionTree) =>
    setTrees((all) => ({ ...all, [id]: fn(all[id] ?? asleep()) }));

  useEffect(() => {
    const now: Record<string, string> = {};
    for (const c of connections) now[c.id] = `${c.id}#${servers[c.id] ?? 0}`;
    const was = keys.current;
    keys.current = now;
    for (const id of Object.keys(now)) if (was[id] !== now[id]) generation.current[id] = (generation.current[id] ?? 0) + 1;
    setTrees((all) => {
      const next: Record<string, ConnectionTree> = {};
      for (const c of connections) next[c.id] = was[c.id] === now[c.id] ? (all[c.id] ?? asleep()) : asleep();
      return next;
    });
  }, [connections, servers]);

  /** The key and generation a call belongs to, taken as its operation starts. */
  const reading = useCallback(
    (id: string): Reading => ({ key: keys.current[id] ?? `${id}#0`, gen: generation.current[id] ?? 0 }),
    [],
  );

  /**
   * One connection's call: busy and error are its own, and a call whose reading
   * has ended — a disconnect, a new URI — neither starts nor lands.
   */
  const call = useCallback(async <T>(id: string, work: () => Promise<T>, from: Reading): Promise<T | undefined> => {
    const { key, gen } = from;
    if (!live(id, key, gen)) return undefined;
    patch(id, (t) => ({ ...t, busy: true, error: null }));
    try {
      const result = await work();
      return live(id, key, gen) ? result : undefined;
    } catch (e) {
      if (live(id, key, gen)) patch(id, (t) => ({ ...t, error: errorText(e) }));
      return undefined;
    } finally {
      if (live(id, key, gen)) patch(id, (t) => ({ ...t, busy: false }));
    }
  }, []);

  const loadCollections = useCallback(async (id: string, database: string, from: Reading) => {
    const found = await call(id, () => mongoCollections(id, database), from);
    if (found) patch(id, (t) => ({ ...t, collections: { ...t.collections, [database]: found } }));
  }, [call]);

  /**
   * The collections of every database in a connection that has none kept yet.
   * A search names a collection in a database nobody opened, and only this
   * read would know it; one round trip at a time, and what is kept stays kept.
   *
   * `readingAll` is what keeps a caller's effect from starting a second pass:
   * every patch of the tree re-runs it, and a pass still in flight would start
   * the same read again — a loop of reads until the state stopped changing.
   */
  const readingAll = useRef<Set<string>>(new Set());
  const readAllCollections = useCallback(async (id: string) => {
    if (readingAll.current.has(id)) return;
    const from = reading(id);
    const t: ConnectionTree | undefined = treesRef.current[id];
    // A tree that refused the last read is not asked again by a keystroke:
    // its `error` says why until something reads deliberately.
    if (!t?.expanded || !t.connected || t.error) return;
    const missing = t.databases.filter((db) => t.collections[db.name] === undefined);
    if (missing.length === 0) return;
    readingAll.current.add(id);
    try {
      for (const db of missing) {
        if (treesRef.current[id]?.collections[db.name] !== undefined) continue;
        await loadCollections(id, db.name, from);
      }
    } finally {
      readingAll.current.delete(id);
    }
  }, [loadCollections, reading]);

  const refresh = useCallback(async (id: string) => {
    // One reading for the whole refresh: its databases and every collection
    // after them belong to the generation it started in.
    const from = reading(id);
    const found = await call(id, () => mongoDatabases(id), from);
    if (!found) return;
    patch(id, (t) => ({ ...t, databases: found }));
    const opened = treesRef.current[id]?.open ?? [];
    for (const database of opened.filter((d) => found.some((f) => f.name === d))) await loadCollections(id, database, from);
  }, [call, loadCollections, reading]);

  /** The first read of a server: the handshake happens here, on expand. */
  const connect = useCallback(async (id: string) => {
    const found = await call(id, () => mongoDatabases(id), reading(id));
    if (found) patch(id, (t) => ({ ...t, databases: found, connected: true }));
  }, [call, reading]);

  return {
    trees,
    /** Expand a connection's row; the first expand connects. */
    expand: (id: string) => {
      const t = trees[id] ?? asleep();
      const opening = !t.expanded;
      patch(id, (s) => ({ ...s, expanded: opening }));
      if (opening && !t.connected && !t.busy) void connect(id);
    },
    toggle: (id: string, database: string) => {
      const t = trees[id] ?? asleep();
      const opening = !t.open.includes(database);
      patch(id, (s) => ({ ...s, open: opening ? [...s.open, database] : s.open.filter((d) => d !== database) }));
      if (opening && !t.collections[database]) void loadCollections(id, database, reading(id));
    },
    refresh: (id: string) => refresh(id),
    readAllCollections,
    /** Opens the database it went into. */
    createCollection: async (id: string, database: string, collection: string) => {
      const done = await call(id, () => mongoCollectionCreate({ connection: id, database, collection }).then(() => true), reading(id));
      if (!done) return false;
      patch(id, (t) => ({ ...t, open: t.open.includes(database) ? t.open : [...t.open, database] }));
      await refresh(id);
      return true;
    },
    /** On the connection `target` names; that tree is read again after it. */
    dropCollection: async (target: MongoTarget) => {
      const done = await call(target.connection, () => mongoCollectionDrop(target).then(() => true), reading(target.connection));
      if (done) await refresh(target.connection);
      return !!done;
    },
    /** Let a connection go: client and finds dropped, its tree asleep again. */
    disconnect: async (id: string) => {
      generation.current[id] = (generation.current[id] ?? 0) + 1;
      const done = await call(id, () => mongoDisconnect(id).then(() => true), reading(id));
      if (!done) return false;
      patch(id, () => asleep());
      return true;
    },
  };
}

/** How many pages of one find the window keeps; the oldest go past it. */
const KEPT_PAGES = 10;

/**
 * A collection's documents: the query bar's last find, read a page at a time
 * from a find the backend keeps open, so the next page goes on where the last
 * stopped. The last pages read are kept — going back among them asks for
 * nothing, past them reads afresh. The total is counted only when asked: on a
 * view it runs the whole pipeline.
 */
export function useMongoDocuments(target: MongoTarget | null) {
  const key = keyOf(target);
  const { busy, error, setError, call } = useCalls(key);
  const current = useRef(key);
  current.current = key;
  // `skip` is where the find began; its pages are read from there.
  const [request, setRequest] = useState<FindRequest>(EMPTY_FIND);
  const [read, setRead] = useState<{ pages: MongoDocument[][]; at: number; from: number; next: number | null } | null>(null);
  const [total, setTotal] = useState<number | null>(null);
  const [counting, setCounting] = useState(false);
  // The find kept open for the next page: let go when another replaces it, or the view goes.
  const open = useRef<number | null>(null);
  // Nothing to tell: a find already gone on the backend is what this asks for.
  const close = (next: number | null) => void (next !== null && mongoFindClose(next).catch(() => {}));
  const letGo = () => {
    close(open.current);
    open.current = null;
  };
  // Which read is the latest: a new find, or the view going, makes the ones before it stale.
  // What a stale one opened is closed rather than kept.
  const latest = useRef(0);
  const readLatest = async (work: () => Promise<FindPage>): Promise<FindPage | undefined> => {
    const asked = latest.current;
    const page = await call(async () => {
      const page = await work();
      // Closed here: `call` drops a page for a view since left without handing it back.
      if (asked !== latest.current) close(page.next);
      return page;
    });
    return asked === latest.current ? page : undefined;
  };

  // Finds the user ran, and the view going: a write's own find again is not one, so another write's still runs.
  const ran = useRef(0);
  /** The request is the one shown only once its find came back: a refused one leaves the last in place. Whether it did. */
  const findAgain = async (next: FindRequest) => {
    if (!target) return false;
    latest.current++;
    const found = await readLatest(() => mongoFind(target, next));
    if (!found) return false;
    letGo();
    open.current = found.next;
    setRequest(next);
    setTotal(null);
    setRead({ pages: [found.documents], at: 0, from: 0, next: found.next });
    return true;
  };
  const find = useCallback(
    (next: FindRequest) => {
      ran.current++;
      return findAgain(next);
    },
    [key, call],
  );

  useEffect(() => {
    setRead(null);
    setRequest(EMPTY_FIND);
    setTotal(null);
    if (target) void find(EMPTY_FIND);
    return () => {
      latest.current++;
      ran.current++;
      letGo();
    };
  }, [key]);

  const at = read?.at ?? 0;
  /** Where the page shown starts: `from` counts the kept pages' dropped head. */
  const skip = request.skip + ((read?.from ?? 0) + at) * request.limit;

  /**
   * A change, then the same find again from the page shown, refused or not:
   * an insert stops at the first document it cannot take, the ones before it in.
   * A refusal's reason stays shown over the find's.
   */
  const change = async (work: (target: MongoTarget) => Promise<unknown>) => {
    if (!target) return false;
    const asked = key;
    // A find since — typed while this ran, or the view gone — is newer than the one this would repeat.
    const of = ran.current;
    const refused = { reason: null as string | null };
    const done = await call(() =>
      work(target).then(
        () => true,
        (e: unknown) => {
          refused.reason = errorText(e);
          throw e;
        },
      ),
    );
    if (of !== ran.current) return !!done;
    await findAgain({ ...request, skip });
    if (refused.reason !== null && asked === current.current) setError(refused.reason);
    return !!done;
  };

  return {
    request,
    /** The page shown, `null` before the first is read. */
    documents: read?.pages[at] ?? null,
    skip,
    hasNext: !!read && (at + 1 < read.pages.length || read.next !== null),
    hasPrevious: at > 0 || skip > 0,
    total,
    counting,
    busy,
    error,
    clearError: () => setError(null),
    find,
    next: async () => {
      if (!read) return;
      if (at + 1 < read.pages.length) return setRead({ ...read, at: at + 1 });
      const from = read.next;
      if (from === null) return;
      const found = await readLatest(() => mongoFindMore(from));
      if (!found) return;
      // `from` was used up by reading it; the backend holds only `found.next` now.
      open.current = found.next;
      setRead((was) => {
        if (!was) return was;
        const pages = [...was.pages, found.documents];
        // Past the cap the oldest page goes; `from` keeps the skip honest.
        const over = Math.max(0, pages.length - KEPT_PAGES);
        return { pages: pages.slice(over), from: was.from + over, at: pages.length - 1 - over, next: found.next };
      });
    },
    previous: () => {
      if (at > 0) return setRead(read && { ...read, at: at - 1 });
      // Before the kept pages, or before where the find began: a find of its own from there.
      if (skip > 0) void find({ ...request, skip: Math.max(0, skip - request.limit) });
    },
    count: async () => {
      if (!target) return;
      const asked = key;
      // A count of the find shown: one run since makes it another find's.
      const of = latest.current;
      setCounting(true);
      try {
        const counted = await mongoCount(target, request.filter);
        if (of === latest.current) setTotal(counted);
      } catch (e) {
        if (of === latest.current) setError(errorText(e));
      } finally {
        if (asked === current.current) setCounting(false);
      }
    },
    /**
     * Done, or not with the documents still to go: refused part way, the ones not in;
     * all in but unconfirmed, `""`; `null` when none went in.
     */
    insert: async (text: string, id: string | null) => {
      const rest = { text: null as string | null };
      const done = await change(async (t) => {
        const inserted = await mongoInsert(t, text, id);
        if (inserted.refused === null) return;
        rest.text = inserted.rest ?? "";
        throw inserted.refused;
      });
      return { done, rest: rest.text };
    },
    replace: (id: string, text: string) => change((t) => mongoReplace(t, id, text)),
    setFields: (id: string, changes: FieldChange[]) => change((t) => mongoSetFields(t, id, changes)),
    remove: (id: string) => change((t) => mongoDelete(t, id)),
    /** The filter with a field's condition added, or `undefined` with the reason in `error`. */
    condition: (filter: string, path: string[], text: string, exclude: boolean) => call(() => mongoFilterAdd(filter, path, text, exclude)),
  };
}

/** An aggregation run on the collection: its results, kept until another runs or the collection changes. */
export function useMongoAggregation(target: MongoTarget | null) {
  const key = keyOf(target);
  const { busy, error, call } = useCalls(key);
  const [results, setResults] = useState<MongoDocument[] | null>(null);
  useEffect(() => setResults(null), [key]);
  // Which run is the latest: one run since — a slow $merge overtaken by a quick read — is not shown, nor asked about.
  const latest = useRef(0);
  return {
    results,
    busy,
    error,
    /** The stage that writes, when the pipeline was held for that and not run. */
    run: async (pipeline: string, writes = false) => {
      if (!target) return null;
      const asked = ++latest.current;
      const found = await call(() => mongoAggregate(target, pipeline, writes));
      if (!found || asked !== latest.current) return null;
      // Held, not run: what an earlier pipeline returned is not this one's.
      if (found.writes !== null) {
        setResults(null);
        return found.writes;
      }
      setResults(found.documents);
      return null;
    },
  };
}

/** A collection's indexes, read while the tab is showing. */
export function useMongoIndexes(target: MongoTarget | null) {
  const key = keyOf(target);
  const { busy, error, setError, call } = useCalls(key);
  const [indexes, setIndexes] = useState<IndexView[]>([]);

  const load = useCallback(async () => {
    if (!target) return;
    const found = await call(() => mongoIndexes(target));
    if (found) setIndexes(found);
  }, [key, call]);

  useEffect(() => {
    setIndexes([]);
    void load();
  }, [key]);

  return {
    indexes,
    busy,
    error,
    clearError: () => setError(null),
    create: async (keys: string, unique: boolean, name: string) => {
      if (!target) return false;
      const made = await call(() => mongoIndexCreate(target, keys, unique, name.trim() || null));
      if (made === undefined) return false;
      await load();
      return true;
    },
    drop: async (name: string) => {
      if (!target) return false;
      const done = await call(() => mongoIndexDrop(target, name).then(() => true));
      if (done) await load();
      return !!done;
    },
  };
}
