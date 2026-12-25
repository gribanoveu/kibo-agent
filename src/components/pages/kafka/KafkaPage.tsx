import { useEffect, useRef, useState } from "react";
import { ArrowLeft, Check, Database, MessagesSquare, Plus, Radio, RefreshCw, Search, Send, Settings2, Star } from "lucide-react";
import "./KafkaPage.css";
import { Modal } from "../../ui/Modal";
import { CopyAction } from "../../ui/CopyAction";
import { KafkaIcon } from "./KafkaIcon";
import { Page, PageEmpty, PageSheet } from "../../ui/Page";
import { Switch } from "../../ui/Switch";
import { Dropdown } from "../../ui/Dropdown";
import { useKafka } from "../../../hooks/pages/kafka/useKafka";
import { COUNTS, LIVE_PARTITIONS, useKafkaTopic } from "../../../hooks/pages/kafka/useKafkaTopic";
import { valueText, TOPIC_PAGE, type Connection, type ConnectionView, type MessageView, type ProduceSpec, type SaslMechanism, type TopicView } from "../../../lib/pages/kafka/kafka";
import { useT, type MessageKey, type PluralBase } from "../../../lib/ui/i18n";

/** A time short enough for the list's column: day and month, hour to the second. */
const stamp = (at: number) =>
  new Date(at).toLocaleString(undefined, { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" });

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

export function KafkaPage() {
  const t = useT();
  const kafka = useKafka();
  const [editing, setEditing] = useState<Draft | null>(null);
  const [dropping, setDropping] = useState<ConnectionView | null>(null);
  const open = kafka.open;

  return (
    <Page
      title={t("ui.page.kafka")}
      bar={
        kafka.connections.length > 0 && (
          <>
            <Dropdown
              label={
                <span className="kafka-connection-label">
                  <Radio size={14} />
                  {open?.name ?? t("ui.kafka.connection")}
                </span>
              }
              title={open?.brokers}
              heading={t("ui.kafka.connection")}
              options={kafka.connections.map((connection) => ({
                value: connection.id,
                label: connection.name,
                hint: connection.brokers,
                action: { icon: <Settings2 size={13} />, title: t("ui.kafka.edit_named", { name: connection.name }), onRun: () => setEditing(fromSaved(connection)) },
              }))}
              value={kafka.selected ?? ""}
              onPick={kafka.select}
              // A new connection is the menu's own last row, as a new environment
              // is on the HTTP page's: what the list holds it also adds to.
              footer={{ icon: <Plus size={13} />, label: t("ui.kafka.new_connection"), onRun: () => setEditing(blank()) }}
              below
            />
            {/* The bar's own icon button, as the HTTP page's environment carries:
                the settings of the thing named beside it. */}
            {open && (
              <button
                type="button"
                className="kafka-icon-button"
                title={t("ui.kafka.change_connection")}
                aria-label={t("ui.kafka.edit")}
                onClick={() => setEditing(fromSaved(open))}
              >
                <Settings2 size={14} />
              </button>
            )}
          </>
        )
      }
    >
      <div className="kafka-body">
        {/* A save's refusal belongs in the form that asked; the body says the
            rest — a read, a list — and not under a modal's overlay. */}
        {kafka.error && !editing && (
          <p className="kafka-error" role="alert">
            {kafka.error}
          </p>
        )}

        {!open && (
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
        )}

        {open && (
          <>
            {kafka.detail ? (
              <Topic topic={kafka.detail} connection={open.id} readOnly={open.readOnly} nudge={kafka.changed} onBack={kafka.closeTopic} />
            ) : (
              <>
                {/* The connection's name is the bar's: what is worth a line
                    here is only what the name does not say. */}
                {(open.readOnly || open.tls || open.login || open.agent) && (
                  <header className="kafka-main-head">
                    <span className="kafka-tags">
                      {open.readOnly && <span className="kafka-tag">{t("ui.kafka.tag_read_only")}</span>}
                      {open.tls && <span className="kafka-tag">TLS</span>}
                      {open.login && <span className="kafka-tag">{open.login.mechanism === "plain" ? t("ui.kafka.tag_plain") : t("ui.kafka.tag_scram")}</span>}
                    </span>
                  </header>
                )}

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
                        {kafka.topics.map((topic) => {
                          const favorite = kafka.favorites.has(topic.name);
                          const label = t(favorite ? "ui.kafka.unfavorite" : "ui.kafka.favorite", { name: topic.name });
                          return (
                            <tr key={topic.name}>
                              <td>
                                <button
                                  type="button"
                                  className="kafka-icon-button kafka-favorite"
                                  title={label}
                                  aria-label={label}
                                  aria-pressed={favorite}
                                  disabled={kafka.savingFavorite}
                                  onClick={() => void kafka.toggleFavorite(topic.name)}
                                >
                                  <Star size={14} fill={favorite ? "currentColor" : "none"} />
                                </button>
                                <button type="button" className="kafka-topic" onClick={() => kafka.openTopic(topic)}>
                                  {topic.internal && <Database size={12} className="kafka-topic-icon" />}
                                  {topic.name}
                                </button>
                              </td>
                              <td>{topic.partitions.length}</td>
                              <td>{topic.partitions.reduce((sum, partition) => sum + Math.max(0, partition.latest - partition.earliest), 0)}</td>
                            </tr>
                          );
                        })}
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
          </>
        )}
      </div>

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

/** One topic opened: its name and counts, and the messages read from it. */
function Topic({ topic, connection, readOnly, nudge, onBack }: { topic: TopicView; connection: string; readOnly: boolean; nudge: number; onBack: () => void }) {
  const t = useT();
  const messages = useKafkaTopic({ connection, topic });
  const total = topic.partitions.reduce((sum, partition) => sum + Math.max(0, partition.latest - partition.earliest), 0);
  // The model sent a record into this topic: the window reads its messages
  // again, as the read button beside the name would.
  const was = useRef(nudge);
  useEffect(() => {
    if (nudge === was.current) return;
    was.current = nudge;
    // A live window holds what arrived while the mode is on: the record comes
    // to it on the live channel, and history must not replace it (the read
    // button beside the name waits for the same reason).
    if (messages.living) return;
    void messages.reload();
    // `messages` is rebuilt every render; the nudge is what says when to read.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [nudge]);

  return (
    <div className="kafka-topic-panel">
      <div className="kafka-topic-head">
        <button type="button" className="kafka-icon-button" title={t("ui.kafka.back_to_topics")} aria-label={t("ui.kafka.back_to_topics")} onClick={onBack}>
          <ArrowLeft size={14} />
        </button>
        <h3 className="kafka-topic-name">{topic.name}</h3>
        <span className="kafka-quiet">
          {`${t("ui.kafka.partitions.count" as PluralBase, { count: topic.partitions.length })}, ${t("ui.kafka.records.count" as PluralBase, { count: total })}`}
        </span>
        <span className="kafka-spacer" />
        {/* Reading the window again belongs beside the topic it reads. */}
        <button
          type="button"
          className="kafka-icon-button"
          title={t("ui.kafka.read")}
          aria-label={t("ui.kafka.read")}
          disabled={messages.reading || messages.living}
          onClick={() => void messages.reload()}
        >
          <RefreshCw size={13} />
        </button>
      </div>

      <div className="kafka-topic-body">
        <Messages messages={messages} topic={topic} readOnly={readOnly} />
      </div>
    </div>
  );
}

/**
 * The topic's messages: which partitions to read, from where and how many, and
 * one message opened — its key, headers and value in whichever view its bytes
 * turned out to be. What it does lives in `useKafkaTopic`.
 */
function Messages({ messages, topic, readOnly }: { messages: ReturnType<typeof useKafkaTopic>; topic: TopicView; readOnly: boolean }) {
  const t = useT();

  return (
    <section className="kafka-messages" aria-label={t("ui.kafka.messages_of", { topic: topic.name })}>
      <div className="kafka-message-bar">
        <span className="kafka-section-title">{t("ui.kafka.messages")}</span>
        <span className="kafka-spacer" />
        {/* What window the list is: the last N, or live — the same question,
            so the same menu. Picking a count leaves the live read and reads
            again; picking live empties the list and follows the topic. */}
        <Dropdown
          label={messages.living ? t("ui.kafka.live") : t("ui.kafka.last_count", { count: messages.count })}
          title={t("ui.kafka.read_count")}
          heading={t("ui.kafka.read_count")}
          options={[
            ...COUNTS.map((howMany) => ({ value: String(howMany), label: t("ui.kafka.last_count", { count: howMany }) })),
            { value: "live", label: t("ui.kafka.live") },
          ]}
          value={messages.living ? "live" : String(messages.count)}
          onPick={(what) => {
            if (what === "live") void messages.live();
            else messages.setCount(Number(what));
          }}
          below
        />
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

      {topic.partitions.length > LIVE_PARTITIONS && (
        <p className="kafka-quiet">{t("ui.kafka.many_partitions", { count: topic.partitions.length, span: LIVE_PARTITIONS })}</p>
      )}
      {messages.error && <p className="kafka-error" role="alert">{messages.error}</p>}
      {messages.sent && <p className="kafka-ok">{messages.sent}</p>}
      {messages.living && messages.waiting > 0 && <p className="kafka-quiet">{t("ui.kafka.arrived_more", { count: messages.waiting })}</p>}
      {messages.living && messages.missed > 0 && <p className="kafka-quiet">{t("ui.kafka.live_missed" as PluralBase, { count: messages.missed })}</p>}
      {messages.living && topic.partitions.length > LIVE_PARTITIONS && (
        <p className="kafka-quiet">{t("ui.kafka.following_first", { span: LIVE_PARTITIONS, count: topic.partitions.length })}</p>
      )}
      {readOnly && <p className="kafka-quiet">{t("ui.kafka.read_only_send")}.</p>}
      {messages.reading && <p className="kafka-quiet" role="status">{t("ui.kafka.reading")}</p>}

      {/* Nothing to list: the page's own empty screen, with the word of the
          window that is empty — a live mode has not seen anything yet. */}
      {messages.page && !messages.reading && !messages.error && messages.page.length === 0 && (
        <PageEmpty icon={MessagesSquare}>{messages.living ? t("ui.kafka.live_waiting") : t("ui.kafka.nothing_in_window")}</PageEmpty>
      )}

      {/* Fixed columns, and the value takes what is left: a long JSON clips in
          its cell instead of pushing the table past the pane. */}
      {messages.page && messages.page.length > 0 && (
        <table className="kafka-table kafka-messages-table">
          <colgroup>
            <col className="kafka-col-num" />
            <col className="kafka-col-num" />
            <col className="kafka-col-key" />
            <col />
            <col className="kafka-col-num" />
            <col className="kafka-col-time" />
          </colgroup>
          <thead>
            <tr>
              <th scope="col" className="kafka-num">{t("ui.kafka.partition")}</th>
              <th scope="col" className="kafka-num">{t("ui.kafka.offset")}</th>
              <th scope="col">{t("ui.kafka.key")}</th>
              <th scope="col">{t("ui.kafka.value")}</th>
              <th scope="col" className="kafka-num">{t("ui.kafka.bytes")}</th>
              <th scope="col">{t("ui.kafka.time")}</th>
            </tr>
          </thead>
          <tbody>
            {/* The whole row opens the record — in the side sheet, as a
                recording opens in the Meetings feature. The offset's button is
                the row's name for a keyboard, and it says whether it is open. */}
            {messages.page.map((message) => {
              const on = messages.opened?.partition === message.partition && messages.opened.offset === message.offset;
              return (
                <tr key={`${message.partition}/${message.offset}`} className={`kafka-row${on ? " on" : ""}`} data-sheet-opener onClick={() => messages.open(on ? null : message)}>
                  <td className="kafka-num">{message.partition}</td>
                  <td className="kafka-num">
                    <button
                      type="button"
                      className="kafka-offset-cell"
                      aria-expanded={on}
                      aria-label={t("ui.kafka.message_at", { partition: message.partition, offset: message.offset })}
                    >
                      {message.offset}
                    </button>
                  </td>
                  <td className="kafka-mono kafka-key">{valueText(message.key) || "—"}</td>
                  <td className="kafka-mono kafka-key kafka-preview">{valueText(message.value) || "—"}</td>
                  <td className="kafka-num">{message.size}</td>
                  <td className="kafka-time" title={new Date(message.timestamp).toLocaleString()}>
                    {stamp(message.timestamp)}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}

      {messages.opened && (
        <PageSheet
          icon={MessagesSquare}
          title={t("ui.kafka.message_at", { partition: messages.opened.partition, offset: messages.opened.offset })}
          label={t("ui.kafka.message_at", { partition: messages.opened.partition, offset: messages.opened.offset })}
          onClose={() => messages.open(null)}
        >
          <MessageBody message={messages.opened} />
        </PageSheet>
      )}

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

/**
 * One message in its sheet: the kind and time, the key and headers it carries,
 * and the whole of its value. The sheet is the card — its own scroll carries a
 * long value, so the value is not a boxed scroll of its own.
 */
function MessageBody({ message }: { message: MessageView }) {
  const t = useT();
  const view = message.value;
  const text = valueText(view);
  const key = valueText(message.key);
  return (
    <div className="kafka-record">
      {/* What the record is, each fact under its own name: the kind of its
          value, when it was written, its key and its headers. */}
      <dl className="kafka-record-facts">
        <div className="kafka-record-fact">
          <dt>{t("ui.kafka.value_kind")}</dt>
          <dd className="kafka-mono">{view.kind}</dd>
        </div>
        <div className="kafka-record-fact">
          <dt>{t("ui.kafka.time")}</dt>
          <dd className="kafka-mono" title={new Date(message.timestamp).toLocaleString()}>
            {stamp(message.timestamp)}
          </dd>
        </div>
        <div className="kafka-record-fact">
          <dt>{t("ui.kafka.key")}</dt>
          <dd className="kafka-mono">{key || "—"}</dd>
        </div>
        {message.headers.map((header, index) => (
          <div key={`${header.name}/${index}`} className="kafka-record-fact">
            <dt className="kafka-mono">{header.name}</dt>
            <dd className="kafka-mono">{header.value ?? "—"}</dd>
          </div>
        ))}
      </dl>
      <div className="kafka-record-value-head">
        <span className="kafka-field-label">{t("ui.kafka.value")}</span>
        <span className="kafka-spacer" />
        {text !== "" && <CopyAction text={text} />}
      </div>
      <pre className="kafka-record-value">{view.kind === "empty" ? t("ui.kafka.no_value") : text}</pre>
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

  // The record's own sheet, as the record's reading sheet is: a form about
  // this topic opens beside the list it belongs to, not over the window.
  if (!open) return null;
  return (
    <PageSheet
      icon={Send}
      title={t("ui.kafka.send_to", { topic })}
      label={t("ui.kafka.send_to", { topic })}
      onClose={() => {
        // The answer is on its way: closing now would hide where it landed.
        if (!busy) onClose();
      }}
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
        <div className="kafka-form-actions">
          <button type="button" className="btn btn-ghost" disabled={busy} onClick={onClose}>
            {t("ui.common.cancel")}
          </button>
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => void send()}>
            {t("ui.kafka.send")}
          </button>
        </div>
      </div>
    </PageSheet>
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
      </div>
    </Modal>
  );
}
