import { useCallback, useEffect, useRef, useState } from "react";
import {
  kafkaConnectionCheck,
  kafkaConnectionDelete,
  kafkaConnectionSave,
  kafkaConnections,
  kafkaGroups,
  kafkaTopic,
  kafkaTopics,
  type Connection,
  type ConnectionView,
  type GroupList,
  type TopicDetail,
  type TopicView,
} from "../lib/kafka";
import { errorText } from "../lib/i18n";

/** How long a keystroke waits before the broker is asked for the list again. */
const SEARCH_PAUSE = 300;

/** A failure as the window reads it: the backend's code in the interface's language. */
const said = (error: unknown) => errorText(error);

/** The connection's own views, beside the topics opened as tabs. */
export type KafkaView = "topics" | "groups";

/**
 * The Kafka page's state: the connections on the left, the selected one's
 * topics, the views and the topics opened as tabs on the right, and the
 * cluster's groups. No channel: only this page changes what it shows, and each
 * change answers with the list after it or reads again.
 *
 * Every answer says which request it answers, and an answer to a request the
 * page has moved past is dropped: a broker takes seconds, and the last
 * connection's topic list under the new connection's name is a page that lies.
 */
export function useKafka() {
  const [connections, setConnections] = useState<ConnectionView[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [topics, setTopics] = useState<TopicView[]>([]);
  const [total, setTotal] = useState(0);
  const [pageAt, setPageAt] = useState(0);
  const [groups, setGroups] = useState<GroupList | null>(null);
  /** Why the groups could not be read, if they could not. */
  const [groupsError, setGroupsError] = useState<string | null>(null);
  const [group, setGroup] = useState<string | null>(null);
  /** Bumped by the refresh button: the same question, asked again of the broker. */
  const [again, setAgain] = useState(0);
  /** The one read the refresh button asked for to go past the shape cache. */
  const fresh = useRef(false);
  const [search, setSearch] = useState("");
  /** The connection's own view on the right, while no topic tab is in front. */
  const [view, setView] = useState<KafkaView>("topics");
  /** The topics opened as tabs, in the order they were opened. */
  const [opened, setOpened] = useState<TopicDetail[]>([]);
  /** The topic tab in front; `null` is the connection's own view. */
  const [active, setActive] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [reading, setReading] = useState(false);

  const open = connections.find((connection) => connection.id === selected) ?? null;

  // Which connection the answers from now on are for, and which topic request
  // the pane is waiting for.
  const looking = useRef<string | null>(null);
  looking.current = selected;
  const opening = useRef(0);

  // The list, read once: nothing outside this window saves a connection.
  const load = useCallback(async () => {
    try {
      const list = await kafkaConnections();
      setConnections(list);
      setSelected((current) => (current && list.some((c) => c.id === current) ? current : (list[0]?.id ?? null)));
      setError(null);
    } catch (failure) {
      setError(said(failure));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // The cluster's groups, read with the same refresh as the topics: they change
  // with the consumers, and there is nothing to watch for it.
  useEffect(() => {
    if (!selected) {
      setGroups(null);
      setGroupsError(null);
      return;
    }
    let mine = true;
    kafkaGroups(selected)
      .then((list) => {
        if (!mine) return;
        setGroups(list);
        setGroupsError(null);
        setGroup((current) => (current && list.groups.some((group) => group.name === current) ? current : null));
      })
      .catch((failure) => {
        if (!mine) return;
        setGroups(null);
        setGroupsError(said(failure));
      });
    return () => {
      mine = false;
    };
  }, [selected, again]);

  // The topics of the open connection, searched — after the typing stops.
  // Another connection's topics are not this one's: they go as soon as the
  // connection does, not when its successor answers.
  const asked = useRef(0);
  useEffect(() => {
    const mine = ++asked.current;
    setTopics([]);
    setTotal(0);
    setReading(false);
    // The counter is bumped above, so an answer to the connection that just
    // went is dropped even when nothing takes its place.
    if (!selected) return;

    const timer = window.setTimeout(
      () => {
        setReading(true);
        kafkaTopics(selected, search.trim() || null, pageAt, fresh.current)
          .finally(() => {
            fresh.current = false;
          })
          .then((list) => {
            if (mine !== asked.current) return;
            setTopics(list.topics);
            setTotal(list.total);
            setError(null);
          })
          .catch((failure) => mine === asked.current && setError(said(failure)))
          .finally(() => mine === asked.current && setReading(false));
      },
      search === "" ? 0 : SEARCH_PAUSE,
    );
    return () => window.clearTimeout(timer);
  }, [selected, search, pageAt, again]);

  /** Saves, and says whether it landed: the form closes only on a yes. */
  const save = useCallback(async (connection: Connection): Promise<boolean> => {
    setBusy(true);
    try {
      const list = await kafkaConnectionSave(connection);
      setConnections(list);
      setSelected(connection.id);
      setOpened([]);
      setActive(null);
      setError(null);
      // Saved settings under the same id are another cluster: the topics, the
      // groups and the opened tabs of the old one are not this connection's any more.
      setAgain((asked) => asked + 1);
      return true;
    } catch (failure) {
      setError(said(failure));
      return false;
    } finally {
      setBusy(false);
    }
  }, []);

  const remove = useCallback(async (id: string) => {
    setBusy(true);
    try {
      const list = await kafkaConnectionDelete(id);
      setConnections(list);
      // A topic of the connection that went is not the next one's; another
      // connection deleted leaves the open one as it was.
      if (looking.current === id) {
        setSelected(list[0]?.id ?? null);
        setOpened([]);
        setActive(null);
      }
      setError(null);
    } catch (failure) {
      setError(said(failure));
    } finally {
      setBusy(false);
    }
  }, []);

  /**
   * Asks the broker about a saved connection and hands the answer back: it is
   * the row in the list that shows it, under the connection it is about.
   */
  const probe = useCallback(async (id: string): Promise<{ ok: boolean; text: string }> => {
    try {
      return { ok: true, text: await kafkaConnectionCheck(id) };
    } catch (failure) {
      return { ok: false, text: said(failure) };
    }
  }, []);

  /** Opens a topic as a tab — the one already open comes to the front. */
  const openTopic = useCallback(
    async (name: string) => {
      const forConnection = selected;
      if (!forConnection) return;
      // Already a tab: it comes to the front, and the broker is not asked
      // again — a second read in flight is what would reopen a closed tab.
      if (opened.some((detail) => detail.topic.name === name)) {
        setActive(name);
        return;
      }
      const mine = ++opening.current;
      setBusy(true);
      try {
        const answer = await kafkaTopic(forConnection, name);
        if (mine !== opening.current || forConnection !== looking.current) return;
        setOpened((now) => (now.some((detail) => detail.topic.name === answer.topic.name) ? now.map((detail) => (detail.topic.name === answer.topic.name ? answer : detail)) : [...now, answer]));
        setActive(answer.topic.name);
        setError(null);
      } catch (failure) {
        if (mine === opening.current && forConnection === looking.current) setError(said(failure));
      } finally {
        setBusy(false);
      }
    },
    [selected, opened],
  );

  return {
    connections,
    selected,
    open,
    topics,
    total,
    pageAt,
    groups,
    groupsError,
    group,
    openGroup: (name: string | null) => setGroup(name),
    search,
    error,
    busy,
    reading,
    view,
    opened,
    active,
    select: (id: string) => {
      // The row of the connection already open: nothing to change, and its
      // tabs and its search stay.
      if (id === selected) return;
      setSelected(id);
      setSearch("");
      setPageAt(0);
      setOpened([]);
      setActive(null);
      setError(null);
    },
    setSearch: (text: string) => {
      setSearch(text);
      // Another search is another list: it starts at its first page.
      setPageAt(0);
    },
    setPage: setPageAt,
    /** One of the connection's own views in front; an open topic steps aside. */
    showView: (next: KafkaView) => {
      setView(next);
      setActive(null);
    },
    /** An opened topic brought to the front again. */
    showTopic: (name: string) => setActive(name),
    refresh: () => {
      fresh.current = true;
      setAgain((asked) => asked + 1);
    },
    save,
    remove,
    probe,
    openTopic,
    closeTopic: (name: string) => {
      setOpened((now) => now.filter((detail) => detail.topic.name !== name));
      setActive((now) => (now === name ? null : now));
    },
    reload: load,
  };
}
