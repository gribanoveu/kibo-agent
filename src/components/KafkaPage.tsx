import { useEffect, useRef, useState } from "react";
import { Check, Database, MoreHorizontal, Plus, RefreshCw, Search, Send, X } from "lucide-react";
import "./KafkaPage.css";
import { Modal } from "./Modal";
import { KafkaIcon } from "./KafkaIcon";
import { Page, PageEmpty } from "./Page";
import { Switch } from "./Switch";
import { Tabs } from "./Tabs";
import { Dropdown } from "./Dropdown";
import { useKafka, type KafkaView } from "../hooks/useKafka";
import { COUNTS, LIVE_PARTITIONS, useKafkaTopic } from "../hooks/useKafkaTopic";
import { valueText, TOPIC_PAGE, type Connection, type ConnectionView, type GroupList, type MessageView, type ProduceSpec, type SaslMechanism, type TopicDetail, type TopicView } from "../lib/kafka";
import { useT, type MessageKey, type PluralBase } from "../lib/i18n";

/** A connection as the form edits it: the password apart, so an empty one can mean "keep". */
type Draft = {
  id: string;
  name: string;
  brokers: string;
  tls: boolean;
  caFile: string;
  login: boolean;
  mechanism: SaslMechanism;
  username: string;
  password: string;
  hasPassword: boolean;
  readOnly: boolean;
  agent: boolean;
};

const MECHANISMS: { value: SaslMechanism; label: string; hint: MessageKey }[] = [
  { value: "scramSha512", label: "SCRAM-SHA-512", hint: "ui.kafka.mechanism_sha512" },
  { value: "scramSha256", label: "SCRAM-SHA-256", hint: "ui.kafka.mechanism_sha256" },
  { value: "plain", label: "PLAIN", hint: "ui.kafka.mechanism_plain" },
];

const blank = (): Draft => ({
  id: crypto.randomUUID(),
  name: "",
  brokers: "",
  tls: false,
  caFile: "",
  login: false,
  mechanism: "scramSha512",
  username: "",
  password: "",
  hasPassword: false,
  readOnly: false,
  agent: false,
});

const fromSaved = (connection: ConnectionView): Draft => ({
  id: connection.id,
  name: connection.name,
  brokers: connection.brokers,
  tls: connection.tls,
  caFile: connection.caFile ?? "",
  login: connection.login !== null,
  mechanism: connection.login?.mechanism ?? "scramSha512",
  username: connection.login?.username ?? "",
  password: "",
  hasPassword: connection.hasPassword,
  readOnly: connection.readOnly,
  agent: connection.agent,
});

const toConnection = (draft: Draft): Connection => ({
  id: draft.id,
  name: draft.name.trim(),
  brokers: draft.brokers.trim(),
  tls: draft.tls,
  caFile: draft.tls && draft.caFile.trim() !== "" ? draft.caFile.trim() : null,
  sasl: draft.login ? { mechanism: draft.mechanism, username: draft.username.trim(), password: draft.password } : null,
  readOnly: draft.readOnly,
  agent: draft.agent,
});

const VIEWS: { id: KafkaView; label: MessageKey }[] = [
  { id: "topics", label: "ui.kafka.page_topics" },
  { id: "groups", label: "ui.kafka.groups" },
];

export function KafkaPage() {
  const t = useT();
  const kafka = useKafka();
  const [editing, setEditing] = useState<Draft | null>(null);
  const [dropping, setDropping] = useState<ConnectionView | null>(null);
  // What the broker said about a connection, under its own row in the tree:
  // the answer belongs where the question was asked.
  const [note, setNote] = useState<{ connection: string; text: string; ok: boolean } | null>(null);
  const noteTimer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(noteTimer.current), []);
  const say = (connection: string, text: string, ok: boolean) => {
    clearTimeout(noteTimer.current);
    setNote({ connection, text, ok });
    noteTimer.current = setTimeout(() => setNote(null), 4000);
  };
  const open = kafka.open;

  return (
    <Page
      title={t("ui.page.kafka")}
      bar={
        kafka.connections.length > 0 && (
          <button type="button" className="btn btn-ghost" onClick={() => setEditing(blank())}>
            <Plus size={14} />
            {t("ui.kafka.new_connection")}
          </button>
        )
      }
    >
      {/* A save's refusal belongs in the form that asked; the body says the
          rest — a read, a list — and not under a modal's overlay. */}
      {kafka.error && !editing && (
        <p className="kafka-error" role="alert">
          {kafka.error}
        </p>
      )}

      {!open ? (
        <PageEmpty
          icon={KafkaIcon}
          action={
            <button type="button" className="btn btn-primary" onClick={() => setEditing(blank())}>
              <Plus size={14} /> {t("ui.kafka.add_connection")}
            </button>
          }
        >
          {t("ui.kafka.no_connections")}
        </PageEmpty>
      ) : (
        <div className="kafka-layout">
          <div className="kafka-side">
            {/* The connections are few and each one is a whole cluster: a row
                each in the side column, its actions on the row itself. */}
            <nav className="kafka-tree" aria-label={t("ui.kafka.connections")}>
              {kafka.connections.map((connection) => {
                const on = connection.id === open.id;
                return (
                  <div key={connection.id} className="kafka-conn-block" role="group" aria-label={connection.name}>
                    <div className="kafka-conn">
                      <button
                        type="button"
                        className="kafka-conn-toggle"
                        aria-current={on ? "true" : undefined}
                        title={connection.brokers}
                        onClick={() => kafka.select(connection.id)}
                      >
                        <span className="kafka-conn-name">{connection.name}</span>
                      </button>
                      <Dropdown
                        label={<MoreHorizontal size={14} aria-label={t("ui.kafka.connection_actions")} />}
                        title={t("ui.kafka.connection_actions")}
                        options={[
                          { value: "test", label: t("ui.kafka.test") },
                          { value: "edit", label: t("ui.kafka.edit") },
                          { value: "delete", label: t("ui.common.delete") },
                        ]}
                        value=""
                        onPick={(what) => {
                          if (what === "test") void kafka.probe(connection.id).then((answer) => say(connection.id, answer.text, answer.ok));
                          else if (what === "edit") setEditing(fromSaved(connection));
                          else setDropping(connection);
                        }}
                        below
                      />
                    </div>
                    {note?.connection === connection.id && (
                      <p className={`kafka-conn-note ${note.ok ? "kafka-ok" : "kafka-error"}`} role={note.ok ? "status" : "alert"}>
                        {note.text}
                      </p>
                    )}
                  </div>
                );
              })}
            </nav>
          </div>

          <section className="kafka-main" aria-label={open.name}>
            <header className="kafka-main-head">
              <h2 className="kafka-title" title={open.brokers}>
                {open.name}
              </h2>
              <span className="kafka-spacer" />
              <span className="kafka-tags">
                {open.readOnly && <span className="kafka-tag">{t("ui.kafka.tag_read_only")}</span>}
                {open.tls && <span className="kafka-tag">TLS</span>}
                {open.login && <span className="kafka-tag">{open.login.mechanism === "plain" ? t("ui.kafka.tag_plain") : t("ui.kafka.tag_scram")}</span>}
                {open.agent && <span className="kafka-tag kafka-tag-agent">{t("ui.kafka.tag_agent")}</span>}
              </span>
            </header>

            {/* The connection's own views first, then the topics opened as tabs:
                a topic is a place to work in, the way a collection is on the
                MongoDB page, and closing one goes back to where it was opened from. */}
            <div className="kafka-tabs" role="tablist" aria-label={t("ui.kafka.page_tabs")}>
              {VIEWS.map(({ id, label }) => {
                const shown = kafka.active === null && kafka.view === id;
                return (
                  <div key={id} className={`kafka-tab${shown ? " active" : ""}`}>
                    <button type="button" role="tab" aria-selected={shown} className="kafka-tab-name" onClick={() => kafka.showView(id)}>
                      {t(label)}
                    </button>
                  </div>
                );
              })}
              {kafka.opened.map(({ topic }) => {
                const shown = kafka.active === topic.name;
                return (
                  <div key={topic.name} className={`kafka-tab${shown ? " active" : ""}`} title={topic.name}>
                    <button type="button" role="tab" aria-selected={shown} className="kafka-tab-name" onClick={() => kafka.showTopic(topic.name)}>
                      {topic.name}
                    </button>
                    <button
                      type="button"
                      className="kafka-tab-close"
                      title={t("ui.kafka.close_topic", { topic: topic.name })}
                      aria-label={t("ui.kafka.close_topic", { topic: topic.name })}
                      onClick={() => kafka.closeTopic(topic.name)}
                    >
                      <X size={12} />
                    </button>
                  </div>
                );
              })}
            </div>

            {kafka.active === null && kafka.view === "topics" && (
              <>
                <div className="kafka-search">
                  <Search size={13} />
                  <input
                    type="search"
                    value={kafka.search}
                    aria-label={t("ui.kafka.find_topic")}
                    placeholder={t("ui.kafka.find_topic_hint")}
                    onChange={(event) => kafka.setSearch(event.target.value)}
                  />
                  {kafka.reading && (
                    <span className="kafka-quiet" role="status">
                      {t("ui.kafka.reading")}
                    </span>
                  )}
                  <button
                    type="button"
                    className="kafka-icon-button"
                    title={t("ui.kafka.refresh_title")}
                    aria-label={t("ui.kafka.refresh")}
                    disabled={kafka.reading}
                    onClick={() => kafka.refresh()}
                  >
                    <RefreshCw size={13} />
                  </button>
                </div>

                <div className="kafka-topics">
                  {kafka.topics.length === 0 && !kafka.reading && !kafka.error && (
                    <p className="kafka-quiet">{kafka.search.trim() ? t("ui.kafka.no_topic_match") : t("ui.kafka.no_topics")}</p>
                  )}

                  {kafka.topics.length > 0 && (
                    <table className="kafka-table">
                      <thead>
                        <tr>
                          <th scope="col">{t("ui.kafka.topic")}</th>
                          <th scope="col">{t("ui.kafka.partitions")}</th>
                          <th scope="col">{t("ui.kafka.records")}</th>
                        </tr>
                      </thead>
                      <tbody>
                        {kafka.topics.map((topic) => (
                          <tr key={topic.name}>
                            <td>
                              <button type="button" className="kafka-topic" onClick={() => void kafka.openTopic(topic.name)}>
                                {topic.internal && <Database size={12} className="kafka-topic-icon" />}
                                {topic.name}
                              </button>
                            </td>
                            <td>{topic.partitions.length}</td>
                            <td>{topic.partitions.reduce((sum, partition) => sum + Math.max(0, partition.latest - partition.earliest), 0)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}

                  {kafka.topics.length === 0 && kafka.total > 0 && <p className="kafka-quiet">{t("ui.kafka.empty_page")}</p>}
                </div>

                {kafka.total > TOPIC_PAGE && (
                  <div className="kafka-pager">
                    <button type="button" className="btn btn-ghost" disabled={kafka.pageAt === 0 || kafka.reading} onClick={() => kafka.setPage(kafka.pageAt - 1)}>
                      {t("ui.kafka.previous")}
                    </button>
                    <span className="kafka-quiet">
                      {`${t("ui.kafka.topics.count" as PluralBase, { count: kafka.total })} — ${kafka.pageAt * TOPIC_PAGE + 1}–${kafka.pageAt * TOPIC_PAGE + kafka.topics.length} ${t("ui.kafka.shown")}`}
                    </span>
                    <button
                      type="button"
                      className="btn btn-ghost"
                      disabled={(kafka.pageAt + 1) * TOPIC_PAGE >= kafka.total || kafka.reading}
                      onClick={() => kafka.setPage(kafka.pageAt + 1)}
                    >
                      {t("ui.kafka.next")}
                    </button>
                  </div>
                )}
              </>
            )}

            {kafka.active === null && kafka.view === "groups" && (
              <div className="kafka-topics">
                <div className="kafka-groups-bar">
                  <span className="kafka-spacer" />
                  <button
                    type="button"
                    className="kafka-icon-button"
                    title={t("ui.kafka.refresh_groups")}
                    aria-label={t("ui.kafka.refresh_groups")}
                    disabled={kafka.reading}
                    onClick={() => kafka.refresh()}
                  >
                    <RefreshCw size={13} />
                  </button>
                </div>
                {kafka.groupsError ? (
                  <p className="kafka-error" role="alert">
                    {kafka.groupsError}
                  </p>
                ) : kafka.groups ? (
                  <Groups list={kafka.groups} open={kafka.group} onOpen={kafka.openGroup} />
                ) : (
                  <p className="kafka-quiet" role="status">
                    {t("ui.kafka.reading")}
                  </p>
                )}
              </div>
            )}

            {/* Every opened topic stays mounted, so its window and its live read
                are there when it comes back to the front. */}
            {kafka.opened.map((detail) => (
              <div key={detail.topic.name} className="kafka-topic-pane" hidden={kafka.active !== detail.topic.name}>
                <Topic detail={detail} connection={open.id} readOnly={open.readOnly} />
              </div>
            ))}
          </section>
        </div>
      )}

      <ConnectionForm
        draft={editing}
        existing={editing !== null && kafka.connections.some((connection) => connection.id === editing.id)}
        fault={kafka.error}
        onSave={kafka.save}
        onProbe={kafka.probe}
        onDelete={() => {
          const id = editing?.id;
          setEditing(null);
          const saving = kafka.connections.find((connection) => connection.id === id);
          if (saving) setDropping(saving);
        }}
        onClose={() => setEditing(null)}
      />

      <Modal
        title={t("ui.kafka.delete_title")}
        open={dropping !== null}
        onClose={() => setDropping(null)}
        footer={
          <>
            <button type="button" className="btn btn-ghost" onClick={() => setDropping(null)}>
              {t("ui.common.cancel")}
            </button>
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => {
                if (dropping) void kafka.remove(dropping.id);
                setDropping(null);
              }}
            >
              {t("ui.common.delete")}
            </button>
          </>
        }
      >
        <p>{t("ui.kafka.delete_body", { name: dropping?.name ?? "" })}</p>
      </Modal>
    </Page>
  );
}

/** The cluster's consumer groups, and the lag of the one opened. */
function Groups({ list, open, onOpen }: { list: GroupList; open: string | null; onOpen: (name: string | null) => void }) {
  const t = useT();
  const shown = list.groups.find((group) => group.name === open) ?? null;
  return (
    <section className="kafka-groups" aria-label={t("ui.kafka.groups")}>
      {list.groups.length === 0 && <p className="kafka-quiet">{t("ui.kafka.no_groups")}</p>}
      {list.total > list.groups.length && <p className="kafka-quiet">{t("ui.kafka.groups_shown", { shown: list.groups.length, total: list.total })}</p>}
      {list.unreadBrokers > 0 && <p className="kafka-warn">{t("ui.kafka.unread_brokers.count" as PluralBase, { count: list.unreadBrokers })}</p>}

      {list.groups.length > 0 && (
        <table className="kafka-table">
          <thead>
            <tr>
              <th scope="col">{t("ui.kafka.group")}</th>
              <th scope="col">{t("ui.kafka.state")}</th>
              <th scope="col">{t("ui.kafka.members")}</th>
              <th scope="col">{t("ui.kafka.lag")}</th>
            </tr>
          </thead>
          <tbody>
            {list.groups.map((group) => (
              <tr key={group.name} className={group.name === open ? "on" : undefined}>
                <td>
                  <button type="button" className="kafka-topic" onClick={() => onOpen(group.name === open ? null : group.name)}>
                    {group.name}
                  </button>
                </td>
                <td>{group.state}</td>
                <td>{group.members}</td>
                <td className={group.totalLag === null ? "kafka-quiet" : undefined}>
                  {group.totalLag !== null ? group.totalLag : group.lagsRead ? t("ui.kafka.no_commits") : t("ui.kafka.not_read")}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}

      {shown && shown.lagsRead && shown.lags.length > 0 && (
        <table className="kafka-table">
          <thead>
            <tr>
              <th scope="col">{t("ui.kafka.topic")}</th>
              <th scope="col">{t("ui.kafka.partition")}</th>
              <th scope="col">{t("ui.kafka.committed")}</th>
              <th scope="col">{t("ui.kafka.end")}</th>
              <th scope="col">{t("ui.kafka.lag")}</th>
            </tr>
          </thead>
          <tbody>
            {shown.lags.map((lag) => (
              <tr key={`${lag.topic}/${lag.partition}`}>
                <td className="kafka-mono">{lag.topic}</td>
                <td>{lag.partition}</td>
                <td>{lag.committed ?? "—"}</td>
                <td>{lag.latest}</td>
                <td className={lag.lag === null ? "kafka-quiet" : lag.lag > 0 ? "kafka-warn" : undefined}>{lag.lag ?? t("ui.kafka.no_commit")}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {shown && !shown.lagsRead && <p className="kafka-quiet">{t("ui.kafka.lag_not_read")}</p>}
    </section>
  );
}

/** One topic opened: its partitions, its messages and its configs, a tab each. */
function Topic({ detail, connection, readOnly }: { detail: TopicDetail; connection: string; readOnly: boolean }) {
  const t = useT();
  const [view, setView] = useState<"partitions" | "messages" | "configs">("messages");
  const total = detail.topic.partitions.reduce((sum, partition) => sum + Math.max(0, partition.latest - partition.earliest), 0);

  return (
    <div className="kafka-topic-panel">
      <div className="kafka-topic-head">
        <h3 className="kafka-topic-name">{detail.topic.name}</h3>
        <span className="kafka-quiet">
          {`${t("ui.kafka.partitions.count" as PluralBase, { count: detail.topic.partitions.length })}, ${t("ui.kafka.records.count" as PluralBase, { count: total })}`}
        </span>
      </div>

      <Tabs<"partitions" | "messages" | "configs">
        label={t("ui.kafka.tabs_label")}
        tabs={[
          { id: "messages", label: t("ui.kafka.messages") },
          { id: "partitions", label: t("ui.kafka.partitions"), count: detail.topic.partitions.length },
          ...(detail.configs.length > 0 ? [{ id: "configs" as const, label: t("ui.kafka.configs"), count: detail.configs.length }] : []),
        ]}
        value={view}
        onChange={setView}
      />

      <div className="kafka-topic-body" role="tabpanel">
        {view === "partitions" && (
          <table className="kafka-table">
            <thead>
              <tr>
                <th scope="col">{t("ui.kafka.partition")}</th>
                <th scope="col">{t("ui.kafka.leader")}</th>
                <th scope="col">{t("ui.kafka.replicas")}</th>
                <th scope="col">{t("ui.kafka.in_sync")}</th>
                <th scope="col">{t("ui.kafka.first_offset")}</th>
                <th scope="col">{t("ui.kafka.next_offset")}</th>
                <th scope="col">{t("ui.kafka.records")}</th>
              </tr>
            </thead>
            <tbody>
              {detail.topic.partitions.map((partition) => (
                <tr key={partition.partition}>
                  <td>{partition.partition}</td>
                  <td>{partition.leader ?? "—"}</td>
                  <td className="kafka-mono">{partition.replicas.join(", ") || "—"}</td>
                  <td className="kafka-mono">
                    {partition.inSync.join(", ") || "—"}
                    {partition.inSync.length < partition.replicas.length && <span className="kafka-warn"> {t("ui.kafka.behind")}</span>}
                  </td>
                  <td>{partition.earliest}</td>
                  <td>{partition.latest}</td>
                  <td>{Math.max(0, partition.latest - partition.earliest)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}

        {view === "messages" && <Messages connection={connection} topic={detail.topic} readOnly={readOnly} />}

        {view === "configs" && (
          <dl className="kafka-configs">
            {detail.configs.map((config) => (
              <div key={config.name} className="kafka-config">
                <dt>{config.name}</dt>
                <dd className="kafka-mono">{config.value || "—"}</dd>
              </div>
            ))}
          </dl>
        )}
      </div>
    </div>
  );
}

/**
 * The topic's messages: which partitions to read, from where and how many, and
 * one message opened — its key, headers and value in whichever view its bytes
 * turned out to be. What it does lives in `useKafkaTopic`.
 */
function Messages({ connection, topic, readOnly }: { connection: string; topic: TopicView; readOnly: boolean }) {
  const t = useT();
  const messages = useKafkaTopic({ connection, topic });
  // A live read follows the partitions it started with: another window chosen
  // under it would be overwritten by its next tick.
  const held = messages.living || messages.starting;

  return (
    <section className="kafka-messages" aria-label={t("ui.kafka.messages_of", { topic: topic.name })}>
      <div className="kafka-message-bar">
        <span className="kafka-section-title">{t("ui.kafka.messages")}</span>
        <div className="kafka-partitions" role="group" aria-label={t("ui.kafka.partitions_to_read")}>
          <button
            type="button"
            className={`kafka-chip${messages.partitions.length === 0 ? " on" : ""}`}
            aria-pressed={messages.partitions.length === 0}
            disabled={held}
            onClick={messages.allPartitions}
          >
            {t("ui.kafka.all")}
          </button>
          {topic.partitions.map((partition) => (
            <button
              key={partition.partition}
              type="button"
              className={`kafka-chip${messages.partitions.includes(partition.partition) ? " on" : ""}`}
              aria-pressed={messages.partitions.includes(partition.partition)}
              disabled={held}
              onClick={() => messages.togglePartition(partition.partition)}
            >
              {partition.partition}
            </button>
          ))}
        </div>
        <span className="kafka-spacer" />
        <button
          type="button"
          className={`kafka-chip${messages.living ? " on" : ""}`}
          aria-pressed={messages.living}
          disabled={messages.starting}
          title={messages.living ? t("ui.kafka.live_stop_title") : t("ui.kafka.live_start_title")}
          onClick={() => void messages.toggleLive()}
        >
          {t("ui.kafka.live")}
        </button>
        {COUNTS.map((howMany) => (
          <button
            key={howMany}
            type="button"
            className={`kafka-chip${messages.count === howMany ? " on" : ""}`}
            disabled={messages.reading || held}
            onClick={() => messages.setCount(howMany)}
          >
            {t("ui.kafka.last_count", { count: howMany })}
          </button>
        ))}
        <input
          className="kafka-offset"
          aria-label={t("ui.kafka.read_from_offset")}
          placeholder={t("ui.kafka.from_offset")}
          value={messages.from}
          onChange={(event) => messages.setFrom(event.target.value)}
        />
        <button type="button" className="btn btn-ghost" disabled={messages.reading || held} onClick={() => void messages.ask()}>
          {t("ui.kafka.read")}
        </button>
        <button
          type="button"
          className="btn btn-ghost"
          disabled={readOnly}
          title={readOnly ? t("ui.kafka.read_only_send") : t("ui.kafka.send_title")}
          onClick={messages.openSend}
        >
          <Send size={13} /> {t("ui.kafka.send_ellipsis")}
        </button>
      </div>

      {topic.partitions.length > LIVE_PARTITIONS && messages.partitions.length === 0 && (
        <p className="kafka-quiet">{t("ui.kafka.many_partitions", { count: topic.partitions.length, span: LIVE_PARTITIONS })}</p>
      )}
      {messages.error && <p className="kafka-error" role="alert">{messages.error}</p>}
      {messages.sent && <p className="kafka-ok">{messages.sent}</p>}
      {messages.living && messages.waiting > 0 && <p className="kafka-quiet">{t("ui.kafka.arrived_more", { count: messages.waiting })}</p>}
      {messages.living && messages.partitions.length === 0 && topic.partitions.length > LIVE_PARTITIONS && (
        <p className="kafka-quiet">{t("ui.kafka.following_first", { span: LIVE_PARTITIONS, count: topic.partitions.length })}</p>
      )}
      {readOnly && <p className="kafka-quiet">{t("ui.kafka.read_only_send")}.</p>}
      {messages.reading && <p className="kafka-quiet" role="status">{t("ui.kafka.reading")}</p>}

      {messages.page && !messages.reading && !messages.error && messages.page.messages.length === 0 && (
        <p className="kafka-quiet">{t("ui.kafka.nothing_at_offset")}</p>
      )}

      {messages.page && messages.page.messages.length > 0 && (
        <table className="kafka-table">
          <thead>
            <tr>
              <th scope="col">{t("ui.kafka.partition")}</th>
              <th scope="col">{t("ui.kafka.offset")}</th>
              <th scope="col">{t("ui.kafka.key")}</th>
              <th scope="col">{t("ui.kafka.bytes")}</th>
              <th scope="col">{t("ui.kafka.time")}</th>
            </tr>
          </thead>
          <tbody>
            {messages.page.messages.map((message) => {
              const on = messages.opened?.partition === message.partition && messages.opened.offset === message.offset;
              return (
                <tr key={`${message.partition}/${message.offset}`} className={on ? "on" : undefined}>
                  <td>{message.partition}</td>
                  <td>
                    <button
                      type="button"
                      className="kafka-topic"
                      aria-label={t("ui.kafka.message_at", { partition: message.partition, offset: message.offset })}
                      onClick={() => messages.open(on ? null : message)}
                    >
                      {message.offset}
                    </button>
                  </td>
                  <td className="kafka-mono kafka-key">{valueText(message.key) || "—"}</td>
                  <td>{message.size}</td>
                  <td>{new Date(message.timestamp).toLocaleString()}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      {messages.page?.more && <p className="kafka-quiet">{t("ui.kafka.count_ran_out")}</p>}

      {messages.opened && <MessageBody message={messages.opened} />}

      <SendForm
        open={messages.writing}
        topic={topic.name}
        onClose={messages.closeSend}
        partitionCount={topic.partitions.length}
        onSend={messages.send}
      />
    </section>
  );
}

/** One message opened: its headers and its value, as its bytes were read. */
function MessageBody({ message }: { message: MessageView }) {
  const t = useT();
  const view = message.value;
  return (
    <div className="kafka-message">
      <div className="kafka-message-head">
        <span className="kafka-mono">
          {message.partition}/{message.offset}
        </span>
        <span className="kafka-tag">{view.kind}</span>
        <span className="kafka-quiet">{new Date(message.timestamp).toLocaleString()}</span>
      </div>
      {message.headers.length > 0 && (
        <dl className="kafka-configs">
          {message.headers.map((header, index) => (
            <div key={`${header.name}/${index}`} className="kafka-config">
              <dt>{header.name}</dt>
              <dd className="kafka-mono">{header.value ?? "—"}</dd>
            </div>
          ))}
        </dl>
      )}
      <pre className={`kafka-value${view.kind === "hex" ? " kafka-mono" : ""}`}>{view.kind === "empty" ? t("ui.kafka.no_value") : valueText(view)}</pre>
      {(view.kind === "json" || view.kind === "text" || view.kind === "protobuf" || view.kind === "hex") && view.truncated && (
        <p className="kafka-quiet">
          {t("ui.kafka.cut", { where: view.kind === "hex" ? t("ui.kafka.bytes_seen", { size: view.size }) : t("ui.kafka.page_limit") })}
        </p>
      )}
    </div>
  );
}

/**
 * Sending one record: a key, headers and a text value, at a partition or
 * wherever the producer puts it. Nothing here assembles protobuf — the value is
 * UTF-8 text (decision 2), so a payload built by a schema is out of reach.
 */
function SendForm({
  open,
  topic,
  partitionCount,
  onClose,
  onSend,
}: {
  open: boolean;
  topic: string;
  partitionCount: number;
  onClose: () => void;
  onSend: (spec: ProduceSpec) => Promise<string | null>;
}) {
  const t = useT();
  const [partition, setPartition] = useState("");
  const [key, setKey] = useState("");
  const [value, setValue] = useState("");
  const [headers, setHeaders] = useState<[string, string][]>([]);
  const [fault, setFault] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setPartition("");
    setKey("");
    setValue("");
    setHeaders([]);
    setFault(null);
    setBusy(false);
  }, [open]);

  const send = async () => {
    setBusy(true);
    setFault(null);
    const text = partition.trim();
    if (text !== "" && !/^\d+$/.test(text)) {
      setFault(t("ui.kafka.partition_whole"));
      setBusy(false);
      return;
    }
    if (text !== "" && Number(text) >= partitionCount) {
      setFault(t("ui.kafka.partition_range", { last: partitionCount - 1 }));
      setBusy(false);
      return;
    }
    const answer = await onSend({
      topic,
      partition: text === "" ? null : Number(text),
      key: key === "" ? null : key,
      headers: headers.filter(([name]) => name.trim() !== ""),
      value,
    });
    if (answer !== null) setFault(answer);
    setBusy(false);
  };

  return (
    <Modal
      title={t("ui.kafka.send_to", { topic })}
      open={open}
      onClose={() => {
        // The answer is on its way: closing now would hide where it landed.
        if (!busy) onClose();
      }}
      footer={
        <>
          <button type="button" className="btn btn-ghost" disabled={busy} onClick={onClose}>
            {t("ui.common.cancel")}
          </button>
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void send()}>
            {t("ui.kafka.send")}
          </button>
        </>
      }
    >
      <div className="kafka-form">
        <label className="kafka-field">
          <span>{t("ui.kafka.partition_label")}</span>
          <input aria-label={t("ui.kafka.partition")} value={partition} onChange={(event) => setPartition(event.target.value)} />
        </label>
        <label className="kafka-field">
          <span>{t("ui.kafka.key")}</span>
          <input aria-label={t("ui.kafka.key")} value={key} onChange={(event) => setKey(event.target.value)} />
        </label>

        <div className="kafka-headers">
          <span className="kafka-field-label">{t("ui.kafka.headers")}</span>
          {headers.map(([name, headerValue], index) => (
            <div key={index} className="kafka-header-row">
              <input
                aria-label={t("ui.kafka.header_name", { index: index + 1 })}
                placeholder={t("ui.kafka.header_name_hint")}
                value={name}
                onChange={(event) => setHeaders(headers.map((row, at) => (at === index ? [event.target.value, row[1]] : row)))}
              />
              <input
                aria-label={t("ui.kafka.header_value", { index: index + 1 })}
                placeholder={t("ui.kafka.header_value_hint")}
                value={headerValue}
                onChange={(event) => setHeaders(headers.map((row, at) => (at === index ? [row[0], event.target.value] : row)))}
              />
              <button type="button" className="kafka-icon-button" aria-label={t("ui.kafka.remove_header", { index: index + 1 })} onClick={() => setHeaders(headers.filter((_, at) => at !== index))}>
                ×
              </button>
            </div>
          ))}
          <button type="button" className="btn btn-ghost" onClick={() => setHeaders([...headers, ["", ""]])}>
            <Plus size={13} /> {t("ui.kafka.add_header")}
          </button>
        </div>

        <label className="kafka-field">
          <span>{t("ui.kafka.value_label")}</span>
          <textarea aria-label={t("ui.kafka.value")} rows={6} value={value} onChange={(event) => setValue(event.target.value)} />
        </label>

        {fault && <p className="kafka-error" role="alert">{fault}</p>}
        <p className="kafka-quiet">{t("ui.kafka.empty_value")}</p>
      </div>
    </Modal>
  );
}

/** The form: brokers, TLS, a login, and the two switches the whole page obeys. */
type FormProps = {
  draft: Draft;
  /** Why the last save was refused: shown in the form, where Save was pressed. */
  fault?: string | null;
  /** A connection already saved: it can be deleted from its settings. */
  existing: boolean;
  onSave: (connection: Connection) => Promise<boolean>;
  onProbe: (id: string) => Promise<{ ok: boolean; text: string }>;
  onDelete: () => void;
  onClose: () => void;
};

function ConnectionForm({ draft, ...rest }: Omit<FormProps, "draft"> & { draft: Draft | null }) {
  // Keyed by the connection: opening another one starts from its own fields,
  // and Save reads the fields that are on screen rather than the draft it was
  // opened with.
  return draft ? <OpenForm key={draft.id} draft={draft} {...rest} /> : null;
}

function OpenForm({ draft, existing, fault, onSave, onProbe, onDelete, onClose }: FormProps) {
  const t = useT();
  const [fields, setFields] = useState(draft);
  // What the broker said, under the fields it was asked about — as the
  // MongoDB page's connection form shows its test.
  const [tested, setTested] = useState<{ ok: boolean; text: string } | null>(null);
  const set = <K extends keyof Draft>(key: K, value: Draft[K]) => setFields((current) => ({ ...current, [key]: value }));
  const mechanism = MECHANISMS.find((m) => m.value === fields.mechanism);

  return (
    <Modal
      title={t("ui.kafka.connection")}
      open
      onClose={onClose}
      footer={
        <>
          {existing && (
            <>
              <button type="button" className="btn btn-ghost kafka-delete" onClick={onDelete}>
                {t("ui.kafka.delete_ellipsis")}
              </button>
              <button type="button" className="btn btn-ghost" onClick={() => void onProbe(fields.id).then(setTested)}>
                <Check size={13} /> {t("ui.kafka.test")}
              </button>
            </>
          )}
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            {t("ui.common.cancel")}
          </button>
          <button
            type="button"
            className="btn btn-primary"
            disabled={fields.name.trim() === "" || fields.brokers.trim() === ""}
            onClick={() => {
              // Closed on a yes only: a refused save keeps what was typed.
              void onSave(toConnection(fields)).then((saved) => saved && onClose());
            }}
          >
            {t("ui.kafka.save")}
          </button>
        </>
      }
    >
      <div className="kafka-form">
        <label className="kafka-field">
          <span>{t("ui.kafka.name")}</span>
          <input aria-label={t("ui.kafka.name")} value={fields.name} onChange={(event) => set("name", event.target.value)} placeholder={t("ui.kafka.name_hint")} autoFocus />
        </label>
        <label className="kafka-field">
          <span>{t("ui.kafka.brokers")}</span>
          <input
            className="kafka-mono"
            aria-label={t("ui.kafka.brokers")}
            value={fields.brokers}
            onChange={(event) => set("brokers", event.target.value)}
            placeholder={t("ui.kafka.brokers_hint")}
          />
        </label>

        <div className="kafka-check">
          <Switch label="TLS" on={fields.tls} onChange={(on) => set("tls", on)} />
          <span>{t("ui.kafka.tls_hint")}</span>
        </div>
        {fields.tls && (
          <label className="kafka-field kafka-indent">
            <span>{t("ui.kafka.ca_file_hint")}</span>
            <input className="kafka-mono" aria-label={t("ui.kafka.ca_file")} value={fields.caFile} onChange={(event) => set("caFile", event.target.value)} placeholder={t("ui.kafka.ca_file_example")} />
          </label>
        )}

        <div className="kafka-check">
          <Switch label={t("ui.kafka.sasl")} on={fields.login} onChange={(on) => set("login", on)} />
          <span>{t("ui.kafka.sasl")}</span>
        </div>
        {fields.login && (
          <>
            <label className="kafka-field kafka-indent">
              <span>{t("ui.kafka.mechanism")}</span>
              <Dropdown
                label={mechanism?.label ?? t("ui.kafka.mechanism")}
                title={t("ui.kafka.sasl_mechanism")}
                value={fields.mechanism}
                options={MECHANISMS.map((m) => ({ value: m.value, label: m.label, hint: t(m.hint) }))}
                onPick={(value) => set("mechanism", value as SaslMechanism)}
                below
              />
            </label>
            <label className="kafka-field kafka-indent">
              <span>{t("ui.kafka.username")}</span>
              <input aria-label={t("ui.kafka.username")} value={fields.username} onChange={(event) => set("username", event.target.value)} />
            </label>
            <label className="kafka-field kafka-indent">
              <span>{fields.hasPassword ? t("ui.kafka.password_saved") : t("ui.kafka.password")}</span>
              <input
                type="password"
                aria-label={fields.hasPassword ? t("ui.kafka.password_saved_aria") : t("ui.kafka.password")}
                value={fields.password}
                onChange={(event) => set("password", event.target.value)}
                autoComplete="new-password"
              />
            </label>
          </>
        )}

        <div className="kafka-check">
          <Switch label={t("ui.kafka.read_only")} on={fields.readOnly} onChange={(on) => set("readOnly", on)} />
          <span>{t("ui.kafka.read_only_hint")}</span>
        </div>
        <div className="kafka-check">
          <Switch label={t("ui.kafka.agent")} on={fields.agent} onChange={(on) => set("agent", on)} />
          <span>{t("ui.kafka.agent_hint")}</span>
        </div>

        {fault && <p className="kafka-error" role="alert">{fault}</p>}
        {tested && <p className={tested.ok ? "kafka-ok" : "kafka-error"}>{tested.text}</p>}
        <p className="kafka-quiet">{t("ui.kafka.test_hint")}</p>
      </div>
    </Modal>
  );
}
