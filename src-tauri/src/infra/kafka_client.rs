//! The Kafka page's one way to a broker (`docs/80-kafka.md`): krafka's admin
//! API, every call already off the main thread (`commands::blocking`). The
//! only module that opens a connection to one — `data_policy::NETWORK_ALLOWED`
//! names it, and `krafka::` anywhere else fails that test.
//!
//! It carries no rules of its own: what a page holds, how many topics, in what
//! order — `services::kafka`. Here are the calls and their translation into
//! `domain::kafka` types.

use std::collections::{HashMap, HashSet};
use std::future::Future;
use std::hash::{BuildHasher, Hash, Hasher};
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Duration;

use krafka::admin::{ConfigResource, OffsetSpec, TopicPartition};
use krafka::auth::{AuthConfig, TlsConfig};
use krafka::producer::Record;
use krafka::Kafka;

use crate::sync::lock;
use crate::domain::kafka::{
    fresh, is_consumer_group, key_is, live_tick, quota, reached_end, scan_over, scan_time, starting, ConfigView, Connection, GroupList, GroupView, KafkaError, LagView, LiveBatch, LiveSink, LiveSpec, Message,
    MessagePage, PartitionView, ProduceSpec, Produced, ReadPage, ReadSpec, SaslMechanism, ScanPage, ScanSpec, TopicView, LIVE_PER_TICK, LIVE_TICK, MAX_READ_COUNT, MAX_READ_PARTITIONS,
};

/// How long a broker may take to be found: a wrong host says so in seconds.
const CONNECT_TIMEOUT: Duration = Duration::from_secs(6);
/// What one request may take once it is found.
const REQUEST_TIMEOUT: Duration = Duration::from_secs(15);
/// How many partitions one page asks watermarks for. Two answers per partition
/// is two round trips' worth of work; past this the topics that did not fit are
/// left out rather than asked for one by one.
const MAX_PARTITIONS: usize = 4_000;

/// How long the broker's shape of a topic — its partitions, replicas and
/// in-sync copies — is kept: two minutes. Turning a page, searching and coming
/// back then costs no metadata round trip; watermarks are never kept, since
/// they move with the records. A topic someone just made shows up by the end
/// of it.
const SHAPE_TTL: Duration = Duration::from_secs(120);

/// The configs the page shows: the ones that change what a reader can read or
/// how much. A topic has forty others and they are the broker's.
const SHOWN_CONFIGS: &[&str] = &["retention.ms", "cleanup.policy", "max.message.bytes", "min.insync.replicas"];

/// The clients made, one per saved connection and kept: a client is a pool,
/// and making one is a handshake — with TLS and SCRAM, several round trips —
/// on every call. Keyed by the connection's id, and remade when its settings
/// change: same id, new brokers or a new password, is a different cluster as
/// far as the pool is concerned.
/// A topic's partitions as described, with the fingerprint of the connection
/// they were described on and when.
type Shape = (u64, std::time::Instant, Arc<Vec<PartitionView>>);

#[derive(Default)]
pub struct KafkaClients {
    clients: Mutex<HashMap<String, (u64, Arc<Kafka>)>>,
    /// The partitions of each topic already described, by topic name, with the
    /// fingerprints of the connection they were described on: another cluster
    /// is another shape, even for a topic of the same name.
    shapes: Mutex<HashMap<String, Shape>>,
}

impl KafkaClients {
    /// The pool for a connection, made on first use and after a change.
    ///
    /// Built outside the lock: a handshake is seconds, and every other command
    /// — including saving or deleting a connection — would wait behind it.
    /// Two commands that race here both connect; the first one in is kept and
    /// the other is dropped with its sockets.
    pub fn kafka(&self, connection: &Connection) -> Result<Arc<Kafka>, KafkaError> {
        let settings = fingerprint(connection);
        if let Some(kafka) = self.remembered(&connection.id, settings) {
            return Ok(kafka);
        }
        let kafka = Arc::new(connect(connection)?);
        let mut clients = lock(&self.clients);
        if let Some((made, kept)) = clients.get(&connection.id) {
            if *made == settings {
                return Ok(kept.clone());
            }
        }
        clients.insert(connection.id.clone(), (settings, kafka.clone()));
        Ok(kafka)
    }

    fn remembered(&self, id: &str, settings: u64) -> Option<Arc<Kafka>> {
        let clients = lock(&self.clients);
        clients.get(id).filter(|(made, _)| *made == settings).map(|(_, kafka)| kafka.clone())
    }

    /// A connection deleted: its pool is let go, and a call holding it finishes
    /// before its sockets close. What its topics looked like goes too.
    pub fn forget(&self, id: &str) {
        lock(&self.clients).remove(id);
        lock(&self.shapes).clear();
    }

    /// What the broker said about topics is let go: the next read asks again.
    /// The page's refresh button is the one caller — a topic made a moment ago
    /// waits for nothing.
    pub fn forget_shapes(&self) {
        lock(&self.shapes).clear();
    }

    /// Every pool let go: the feature is off, or its data was deleted. Each one
    /// holds a SASL password and open sockets to the user's cluster, so they go
    /// with the connections rather than at the end of the session.
    pub fn forget_all(&self) {
        lock(&self.clients).clear();
        lock(&self.shapes).clear();
    }

    /// The partitions of `names`, from what was described a moment ago where it
    /// is still fresh, and from the broker for the rest — one call for all the
    /// stale ones.
    fn partitions_of(&self, connection: &Connection, names: &[String]) -> Result<HashMap<String, Arc<Vec<PartitionView>>>, KafkaError> {
        let settings = fingerprint(connection);
        let now = std::time::Instant::now();
        let mut known: HashMap<String, Arc<Vec<PartitionView>>> = HashMap::new();
        let mut stale: Vec<String> = Vec::new();
        {
            let shapes = lock(&self.shapes);
            for name in names {
                match shapes.get(name) {
                    Some((made, at, partitions)) if *made == settings && fresh(*at, now, SHAPE_TTL) => {
                        known.insert(name.clone(), partitions.clone());
                    }
                    _ => stale.push(name.clone()),
                }
            }
        }
        if stale.is_empty() {
            return Ok(known);
        }

        let kafka = self.kafka(connection)?;
        let admin = kafka.admin();
        let described = within("the topics", admin.describe_topics(&stale, Default::default()))?;
        let mut shapes = lock(&self.shapes);
        for (name, description) in described {
            let Ok(description) = description else { continue };
            let partitions: Vec<PartitionView> = description
                .partitions
                .iter()
                .map(|partition| PartitionView {
                    partition: partition.partition,
                    leader: partition.leader,
                    replicas: partition.replicas.clone(),
                    in_sync: partition.isr.clone(),
                    earliest: 0,
                    latest: 0,
                })
                .collect();
            let partitions = Arc::new(partitions);
            shapes.insert(name.clone(), (settings, std::time::Instant::now(), partitions.clone()));
            known.insert(name, partitions);
        }
        Ok(known)
    }
}

/// What the pool is keyed on: everything that changes where it connects or who
/// it is. The password only as a hash, and under a seed that is random per
/// process — a stable 64-bit print of a password next to a brokers list is an
/// offline guess-checker.
fn fingerprint(connection: &Connection) -> u64 {
    let mut hasher = salt().build_hasher();
    connection.brokers.hash(&mut hasher);
    connection.tls.hash(&mut hasher);
    connection.ca_file.hash(&mut hasher);
    if let Some(sasl) = &connection.sasl {
        sasl.mechanism.hash(&mut hasher);
        sasl.username.hash(&mut hasher);
        sasl.password.hash(&mut hasher);
    }
    hasher.finish()
}

fn salt() -> &'static std::collections::hash_map::RandomState {
    static SALT: OnceLock<std::collections::hash_map::RandomState> = OnceLock::new();
    SALT.get_or_init(std::collections::hash_map::RandomState::new)
}

fn connect(connection: &Connection) -> Result<Kafka, KafkaError> {
    let mut builder = Kafka::builder(connection.brokers.clone())
        .client_id("kibo-agent")
        .connect_timeout(CONNECT_TIMEOUT)
        .request_timeout(REQUEST_TIMEOUT);
    if let Some(security) = security(connection) {
        builder = builder.security(security);
    }
    tauri::async_runtime::block_on(builder.connect()).map_err(|e| {
        KafkaError::Broker(format!("{} did not answer at {}: {e}", connection.name.trim(), connection.brokers.trim()))
    })
}

/// TLS and SASL as the connection has them; `None` is plaintext, which is what
/// the client does when nothing is set.
fn security(connection: &Connection) -> Option<AuthConfig> {
    let mut auth = match &connection.sasl {
        Some(sasl) => match sasl.mechanism {
            SaslMechanism::Plain => AuthConfig::sasl_plain(sasl.username.clone(), sasl.password.clone()),
            SaslMechanism::ScramSha256 => AuthConfig::sasl_scram_sha256(sasl.username.clone(), sasl.password.clone()),
            SaslMechanism::ScramSha512 => AuthConfig::sasl_scram_sha512(sasl.username.clone(), sasl.password.clone()),
        },
        None => AuthConfig::plaintext(),
    };
    if connection.tls {
        auth = auth.with_tls(match &connection.ca_file {
            // The CA the user pointed at, instead of the machine's roots: a
            // cluster inside a company has its own.
            Some(path) => TlsConfig::new().with_ca_cert(path.clone()),
            // Bundled Mozilla roots: the same set on every machine, where the
            // platform store would differ per user. A private CA is a file.
            None => TlsConfig::new(),
        });
    }
    (connection.tls || connection.sasl.is_some()).then_some(auth)
}

/// The broker's answer to "who are you": cluster id and how many brokers.
pub fn cluster(clients: &KafkaClients, connection: &Connection) -> Result<String, KafkaError> {
    let kafka = clients.kafka(connection)?;
    let admin = kafka.admin();
    let described = within("the cluster", admin.describe_cluster(Default::default()))?;
    Ok(format!(
        "{} broker{} — cluster {}",
        described.brokers.len(),
        if described.brokers.len() == 1 { "" } else { "s" },
        described.cluster_id
    ))
}

/// Every topic's name, as the broker lists it.
pub fn names(clients: &KafkaClients, connection: &Connection) -> Result<Vec<String>, KafkaError> {
    let kafka = clients.kafka(connection)?;
    let admin = kafka.admin();
    within("the topics", admin.list_topics(Default::default()))
}

/// Those of `names` with their partitions and watermarks. A topic the broker
/// will not describe — no permission, or taken away since the list — is left
/// out rather than failing the page.
pub fn topics(clients: &KafkaClients, connection: &Connection, names: &[String]) -> Result<Vec<TopicView>, KafkaError> {
    if names.is_empty() {
        return Ok(Vec::new());
    }
    let shapes = clients.partitions_of(connection, names)?;
    let mut topics: Vec<TopicView> = names
        .iter()
        .filter_map(|name| shapes.get(name).map(|partitions| TopicView { internal: name.starts_with("__"), name: name.clone(), partitions: (**partitions).clone() }))
        .collect();
    topics.sort_by(|a, b| a.name.cmp(&b.name));
    if topics.is_empty() {
        return Ok(topics);
    }
    let kafka = clients.kafka(connection)?;
    let admin = kafka.admin();

    // Only as many partitions as one page carries: the topics that did not fit
    // are left out rather than asked for one partition at a time.
    let mut budget = MAX_PARTITIONS;
    topics.retain(|topic| {
        let fits = topic.partitions.len() <= budget;
        if fits {
            budget -= topic.partitions.len();
        }
        fits
    });

    // The watermarks come in a map keyed by partition, so the beginning and the
    // end of the log are two answers, not one.
    let mut missing: HashSet<(String, i32)> = HashSet::new();
    for end in [false, true] {
        let specs: Vec<(TopicPartition, OffsetSpec)> = topics
            .iter()
            .flat_map(|topic| {
                topic.partitions.iter().map(move |partition| {
                    let spec = if end { OffsetSpec::Latest } else { OffsetSpec::Earliest };
                    (TopicPartition::new(topic.name.clone(), partition.partition), spec)
                })
            })
            .collect();
        let offsets = within("the watermarks", admin.list_offsets(specs, Default::default()))?;
        for topic in &mut topics {
            for partition in &mut topic.partitions {
                let at = TopicPartition::new(topic.name.clone(), partition.partition);
                let offset = offsets.get(&at).and_then(|listed| listed.as_ref().ok()).map(|listed| listed.offset);
                if !applied(partition, end, offset) {
                    missing.insert((topic.name.clone(), partition.partition));
                }
            }
        }
    }
    // A partition whose watermarks the broker would not give would show as an
    // empty one — a count of zero on a full partition is a lie, so the topic
    // that has one is left out instead.
    topics.retain(|topic| !topic.partitions.iter().any(|partition| missing.contains(&(topic.name.clone(), partition.partition))));
    Ok(topics)
}

/// The configs the page shows of one topic, by name.
pub fn configs(clients: &KafkaClients, connection: &Connection, topic: &str) -> Result<Vec<ConfigView>, KafkaError> {
    let kafka = clients.kafka(connection)?;
    let admin = kafka.admin();
    let resources = [ConfigResource::topic(topic)];
    let described = within("the topic's configs", admin.describe_configs(resources, Default::default()))?;
    let mut configs: Vec<ConfigView> = described
        .into_values()
        .filter_map(|entries| entries.ok())
        .flatten()
        .filter(|entry| SHOWN_CONFIGS.contains(&entry.name.as_str()))
        .map(|entry| ConfigView { name: entry.name, value: entry.value.unwrap_or_default() })
        .collect();
    configs.sort_by(|a, b| a.name.cmp(&b.name));
    Ok(configs)
}

/// Reads up to `count` messages of a topic's partitions, **without a group**:
/// `assign`, not `subscribe`, so the read leaves nothing behind in the cluster
/// and no member appears in a group the user never made.
///
/// `from` is where to start; `None` reads the last `count`, from as far back as
/// the watermarks say the log still has them.
pub fn read(clients: &KafkaClients, connection: &Connection, spec: &ReadSpec) -> Result<ReadPage, KafkaError> {
    let page = records(clients, connection, spec)?;
    Ok(ReadPage { messages: page.messages.iter().map(Message::view).collect(), partitions: page.partitions, more: page.more })
}

/// The same read before any view is chosen: the broker's records as they came.
/// What the agent's tool reads, so it can pick the view and redact what it shows.
pub fn records(clients: &KafkaClients, connection: &Connection, spec: &ReadSpec) -> Result<MessagePage, KafkaError> {
    let spec = spec.clone().clamped();
    let topic = spec.topic.as_str();
    let partitions = read_partitions(clients, connection, topic, &spec.partitions)?;
    let kafka = clients.kafka(connection)?;
    let logs = watermarks(&kafka, topic, &partitions)?;
    let count = spec.count;
    let share = quota(count, partitions.len());
    let starts: Vec<(i32, Option<i64>)> = logs.iter().map(|&(partition, earliest, latest)| (partition, Some(starting(spec.from, earliest, latest, share)))).collect();

    let messages = within("the messages", async {
        let consumer = assigned(&kafka, topic, &starts).await?;
        let mut messages: Vec<Message> = Vec::new();
        // Per partition: one past the last record read, and how many were kept.
        // A partition gives its share and no more: a busy one must not fill the
        // answer while the others are still unread.
        let mut read: HashMap<i32, (i64, usize)> = starts.iter().map(|&(partition, at)| (partition, (at.unwrap_or(0), 0))).collect();
        let (mut quiet, mut spent) = (0, 0u32);
        while messages.len() < count && quiet < 2 && spent < 16 {
            // Every partition gave its share or reached its end: another poll
            // would only read records to drop them.
            if logs.iter().all(|(partition, _, latest)| read.get(partition).is_some_and(|&(next, kept)| kept >= share || next >= *latest)) {
                break;
            }
            spent += 1;
            let batch = consumer.poll(Duration::from_millis(500)).await.map_err(broke)?;
            if batch.is_empty() {
                quiet += 1;
                continue;
            }
            quiet = 0;
            for record in batch {
                let Some((next, kept)) = read.get_mut(&record.partition) else { continue };
                *next = (*next).max(record.offset + 1);
                if *kept >= share || messages.len() >= count {
                    continue;
                }
                *kept += 1;
                messages.push(message(record));
            }
        }
        Ok::<Vec<Message>, KafkaError>(messages)
    })?;

    // Whether the count ran out before the log did: any partition that has
    // records past the last one read. The page continues from the last offset
    // it was given, and only this says there is reason to.
    let more = messages.iter().any(|message| logs.iter().any(|(partition, _, latest)| *partition == message.partition && message.offset + 1 < *latest));
    let mut messages = messages;
    // Partition then offset: within a partition that is write order, and across
    // partitions it is the only order that does not depend on whose clock the
    // producer set.
    messages.sort_by_key(|message| (message.partition, message.offset));
    Ok(MessagePage { messages, partitions, more })
}

/// Looks through a topic's records for one key, **without a group** either: a
/// scan reads, and leaves the cluster as it was. Kafka indexes nothing by key
/// — the key is part of the record, and the broker hands out offsets — so this
/// walks the log from `from`, or from its oldest offset still stored, and stops
/// at whichever of `domain::kafka::scan_over`'s ceilings comes first.
pub fn scan(clients: &KafkaClients, connection: &Connection, spec: &ScanSpec) -> Result<ScanPage, KafkaError> {
    let topic = spec.topic.as_str();
    let partitions = read_partitions(clients, connection, topic, &spec.partitions)?;
    let kafka = clients.kafka(connection)?;
    // A partition whose watermarks the broker would not give is out of the
    // answer too: what was scanned is what is said.
    let logs = watermarks(&kafka, topic, &partitions)?;
    // Without `from` a scan starts at the oldest record still stored: from the
    // end it would find nothing by construction.
    // `earliest.min(latest)` and the other way round: a watermark that moved
    // backwards makes the two bounds cross, and `clamp` panics on that.
    let starts: Vec<(i32, Option<i64>)> = logs
        .iter()
        .map(|&(partition, earliest, latest)| (partition, Some(spec.from.map_or(earliest, |offset| offset.clamp(earliest.min(latest), earliest.max(latest))))))
        .collect();
    let ends: Vec<(i32, i64)> = logs.iter().map(|&(partition, _, latest)| (partition, latest)).collect();
    let scanned_partitions: Vec<i32> = logs.iter().map(|(partition, _, _)| *partition).collect();
    let budget = REQUEST_TIMEOUT + scan_time(logs.len());
    let (messages, scanned, more) = within_for("the messages", budget, async {
        let consumer = assigned(&kafka, topic, &starts).await?;
        let began = std::time::Instant::now();
        let mut messages: Vec<Message> = Vec::new();
        let (mut scanned, mut bytes, mut quiet) = (0usize, 0usize, 0);
        // One past the last record read on each partition: whether the log
        // ended is a fact about the offsets. A broker that went quiet for two
        // polls is not the end of a log, and "nothing has that key" said on
        // that guess is the worst answer this tool could give.
        let mut next: Vec<(i32, i64)> = starts.iter().map(|&(partition, at)| (partition, at.unwrap_or(0))).collect();
        while !scan_over(scanned, bytes, began.elapsed(), logs.len()) && messages.len() < MAX_READ_COUNT {
            let batch = consumer.poll(Duration::from_millis(500)).await.map_err(broke)?;
            if batch.is_empty() {
                quiet += 1;
                if quiet >= 2 {
                    break;
                }
                continue;
            }
            quiet = 0;
            for record in batch {
                scanned += 1;
                bytes += record.value.as_ref().map_or(0, |value| value.len());
                if let Some(entry) = next.iter_mut().find(|(partition, _)| *partition == record.partition) {
                    entry.1 = entry.1.max(record.offset + 1);
                }
                if key_is(record.key.as_deref(), &spec.key) {
                    messages.push(message(record));
                }
            }
        }
        Ok::<(Vec<Message>, usize, bool), KafkaError>((messages, scanned, !reached_end(&next, &ends)))
    })?;
    let mut messages = messages;
    messages.sort_by_key(|message| (message.partition, message.offset));
    Ok(ScanPage { messages, partitions: scanned_partitions, scanned, more })
}

/// The partitions a read follows: the ones asked for, or every one of the
/// topic's in order — up to [`MAX_READ_PARTITIONS`] either way.
///
/// Never called inside a `block_on`: making a client and describing a topic
/// block on the runtime themselves, and nested that is a panic, not an error.
fn read_partitions(clients: &KafkaClients, connection: &Connection, topic: &str, asked: &[i32]) -> Result<Vec<i32>, KafkaError> {
    let mut partitions = asked.to_vec();
    // Listed before it is described: a broker that makes topics on demand
    // would make one that was only looked at.
    if partitions.is_empty() && names(clients, connection)?.iter().any(|name| name == topic) {
        let shapes = clients.partitions_of(connection, &[topic.to_string()])?;
        partitions = shapes.get(topic).map(|shape| shape.iter().map(|partition| partition.partition).collect()).unwrap_or_default();
        partitions.sort();
    }
    partitions.truncate(MAX_READ_PARTITIONS);
    // A topic that is not there is not an empty one: saying "no messages" would
    // be a guess.
    if partitions.is_empty() {
        return Err(KafkaError::Broker(format!("the cluster has no topic \"{topic}\" any more")));
    }
    Ok(partitions)
}

/// Each partition's log as the broker has it now: `(partition, earliest,
/// latest)`. The two ends are two answers keyed by partition. A partition whose
/// watermarks the broker would not give is left out rather than read from a
/// guessed zero.
fn watermarks(kafka: &Kafka, topic: &str, partitions: &[i32]) -> Result<Vec<(i32, i64, i64)>, KafkaError> {
    let admin = kafka.admin();
    let ask = |spec: OffsetSpec| -> Vec<(TopicPartition, OffsetSpec)> { partitions.iter().map(|partition| (TopicPartition::new(topic.to_string(), *partition), spec)).collect() };
    let earliest = within("the watermarks", admin.list_offsets(ask(OffsetSpec::Earliest), Default::default()))?;
    let latest = within("the watermarks", admin.list_offsets(ask(OffsetSpec::Latest), Default::default()))?;
    let logs: Vec<(i32, i64, i64)> = partitions
        .iter()
        .filter_map(|partition| {
            let at = TopicPartition::new(topic.to_string(), *partition);
            match (earliest.get(&at), latest.get(&at)) {
                (Some(Ok(from)), Some(Ok(to))) => Some((*partition, from.offset, to.offset)),
                _ => None,
            }
        })
        .collect();
    if logs.is_empty() {
        return Err(KafkaError::Broker(format!("the watermarks of \"{topic}\" were not given")));
    }
    Ok(logs)
}

/// A consumer **without a group**, assigned and seeked: `assign`, not
/// `subscribe`, so a read leaves nothing behind in the cluster and no member
/// appears in a group the user never made. `None` is the log's end.
async fn assigned(kafka: &Kafka, topic: &str, starts: &[(i32, Option<i64>)]) -> Result<krafka::consumer::Consumer, KafkaError> {
    let consumer = kafka.consumer_without_group().build().await.map_err(broke)?;
    consumer.assign(topic, starts.iter().map(|(partition, _)| *partition).collect()).await.map_err(broke)?;
    for (partition, start) in starts {
        match start {
            Some(offset) => consumer.seek(topic, *partition, *offset).await,
            None => consumer.seek_to_end(topic, *partition).await,
        }
        .map_err(broke)?;
    }
    Ok(consumer)
}

/// A record as the domain has it: bytes, nothing interpreted.
fn message(record: krafka::consumer::ConsumerRecord) -> Message {
    Message {
        partition: record.partition,
        offset: record.offset,
        timestamp: record.timestamp,
        key: record.key.map(|key| key.to_vec()),
        value: record.value.map(|value| value.to_vec()),
        headers: record.headers.into_iter().map(|(name, value)| (name, value.map(|value| value.to_vec()))).collect(),
    }
}

/// The consumer's failure, as the broker words it: the call that wraps it
/// names what was asked.
fn broke(e: krafka::error::KrafkaError) -> KafkaError {
    KafkaError::Broker(e.to_string())
}
/// How many groups one answer lists, and how many of them get their lag read:
/// a group's lag is two calls of its own, and a cluster with hundreds of them
/// is not something one page waits for.
pub const MAX_GROUPS: usize = 100;
pub const MAX_LAG_GROUPS: usize = 20;

/// The consumer groups of a cluster, with their state, members and lag. A group
/// past [`MAX_LAG_GROUPS`] keeps its state and members and says nothing about
/// lag — which is not the same as having none.
pub fn groups(clients: &KafkaClients, connection: &Connection) -> Result<GroupList, KafkaError> {
    let kafka = clients.kafka(connection)?;
    let admin = kafka.admin();
    let listed = within("the groups", admin.list_consumer_groups(Default::default()))?;

    // One answer per broker. A broker that did not answer takes its groups with
    // it, so how many did is part of the answer rather than a silence.
    let mut unread_brokers = 0usize;
    let mut names: Vec<String> = Vec::new();
    for (_, listed) in listed {
        match listed {
            Ok(listed) => names.extend(listed.into_iter().filter(|group| is_consumer_group(&group.protocol_type)).map(|group| group.group_id)),
            Err(_) => unread_brokers += 1,
        }
    }
    names.sort();
    names.dedup();
    let total = names.len();
    names.truncate(MAX_GROUPS);
    // The alphabet picks which groups get a lag: it is the only order a list
    // read from several brokers has, and a page shows the first page of it.
    let with_lag = names.len().min(MAX_LAG_GROUPS);

    let described = within("the groups", admin.describe_consumer_groups(names.clone(), Default::default()))?;
    let mut views: Vec<GroupView> = Vec::new();
    for (at, name) in names.iter().enumerate() {
        let description = described.get(name).and_then(|described| described.as_ref().ok());
        let state = description.map(|description| description.state.clone()).unwrap_or_else(|| "Unknown".into());
        let members = description.map_or(0, |description| description.members.len());

        // A group whose lag the broker would not give keeps its state and
        // members: one coordinator in a rebalance is not the other groups' fault.
        let (lags_read, lags) = if at >= with_lag {
            (false, Vec::new())
        } else {
            match within("the lag", admin.consumer_group_lag(name.clone(), Default::default())) {
                Ok(answered) => {
                    let mut lags: Vec<LagView> = answered
                        .into_iter()
                        // A partition the broker would not answer for is left
                        // out: `latest: 0` would read as an empty partition,
                        // which is a different thing from no data.
                        .filter_map(|(partition, answered)| {
                            answered.ok().map(|lag| LagView::new(name, &partition.topic, partition.partition, lag.committed_offset, lag.end_offset))
                        })
                        .collect();
                    lags.sort_by(|a, b| (a.topic.as_str(), a.partition).cmp(&(b.topic.as_str(), b.partition)));
                    (true, lags)
                }
                Err(_) => (false, Vec::new()),
            }
        };
        views.push(GroupView::new(name.clone(), state, members, lags_read, lags));
    }
    Ok(GroupList { groups: views, total, unread_brokers })
}

/// Reads a topic live, without a group: `assign` on the chosen partitions,
/// seeked to the end or to `from`, and a batch per tick for as long as `stop`
/// is false.
///
/// Returns once the stop flag is set, the window is gone, or the read fails —
/// and a failure is said on the sink, since nobody is waiting on this thread.
pub fn live(clients: &KafkaClients, connection: &Connection, spec: &LiveSpec, stop: std::sync::Arc<std::sync::atomic::AtomicBool>, sink: LiveSink) {
    let read = || -> Result<(), KafkaError> {
        // Asked before the runtime is entered: both may connect, and each
        // blocks on the runtime itself (`read_partitions`).
        let kafka = clients.kafka(connection)?;
        let partitions = read_partitions(clients, connection, &spec.topic, &spec.partitions)?;
        let starts: Vec<(i32, Option<i64>)> = partitions.iter().map(|partition| (*partition, spec.from)).collect();
        tauri::async_runtime::block_on(async {
            // Every step is bounded: a broker that takes the socket and says
            // nothing must not hold the thread where a stop is not read.
            let consumer = deadline("the live read", REQUEST_TIMEOUT, assigned(&kafka, &spec.topic, &starts)).await?;
            let mut waiting: Vec<Message> = Vec::new();
            while !stop.load(std::sync::atomic::Ordering::Relaxed) {
                // What the last tick could not carry goes first: `poll` has
                // already moved past those records, so dropping them would lose them.
                if waiting.is_empty() {
                    let records = deadline("the live read", REQUEST_TIMEOUT, consumer.poll(LIVE_TICK)).await?;
                    waiting.extend(records.into_iter().map(message));
                }
                if waiting.is_empty() {
                    continue;
                }
                let (batch, rest) = live_tick(std::mem::take(&mut waiting), LIVE_PER_TICK);
                waiting = rest;
                if !sink(LiveBatch { messages: batch.iter().map(Message::view).collect(), more: waiting.len(), failed: None }) {
                    // The window that was reading is gone: a reload, a closed tab.
                    break;
                }
            }
            Ok(())
        })
    };
    if let Err(failure) = read() {
        let _ = sink(LiveBatch { messages: Vec::new(), more: 0, failed: Some(failure.to_string()) });
    }
}
/// Sends one record, and answers where it landed. The only write this module
/// has: nothing else about a cluster is ever changed from here.
pub fn produce(clients: &KafkaClients, connection: &Connection, spec: &ProduceSpec) -> Result<Produced, KafkaError> {
    let kafka = clients.kafka(connection)?;
    // Named so that a timeout does not read as "nothing happened": a record
    // the broker took but answered late is already in the log.
    within("the send, and a timeout here may still have written it", async {
        let producer = kafka.producer().build().await.map_err(|e| KafkaError::Broker(format!("the producer: {e}")))?;
        let mut record = Record::new(spec.topic.clone(), spec.value.clone().into_bytes());
        record.partition = spec.partition;
        if let Some(key) = &spec.key {
            record.key = Some(key.clone().into());
        }
        record.headers = spec.headers.iter().map(|(name, value)| (name.clone(), Some(value.as_bytes().to_vec().into()))).collect::<krafka::Headers>();
        let written = producer.send(record).await.map_err(|e| KafkaError::Broker(format!("the send: {e}")))?;
        // The error type is the closure's, and it is not said anywhere else.
        Ok::<Produced, KafkaError>(Produced { partition: written.partition, offset: written.offset })
    })
}

/// One end of one partition's log, applied. `false` when the broker gave no
/// offset, which the caller reports rather than writing a zero that looks like
/// an empty partition.
fn applied(partition: &mut PartitionView, end: bool, offset: Option<i64>) -> bool {
    match (end, offset) {
        (true, Some(offset)) => {
            partition.latest = offset;
            true
        }
        (false, Some(offset)) => {
            partition.earliest = offset;
            true
        }
        _ => false,
    }
}

/// One call with a deadline of its own: the client's request timeout is a
/// socket one, and an answer that never comes must not hold a page — nor a
/// command that others wait on.
fn within<T, E: std::fmt::Display>(what: &str, future: impl Future<Output = Result<T, E>>) -> Result<T, KafkaError> {
    within_for(what, REQUEST_TIMEOUT, future)
}

/// The same with the caller's deadline: a key scan runs as long as its own
/// budget allows, and the socket's fifteen seconds would cut it short.
fn within_for<T, E: std::fmt::Display>(what: &str, allowed: Duration, future: impl Future<Output = Result<T, E>>) -> Result<T, KafkaError> {
    tauri::async_runtime::block_on(deadline(what, allowed, future))
}

/// Every failure of the client becomes one sentence naming what was asked —
/// the broker's own error text is the useful half of it — and an answer that
/// does not come in `allowed` is one too.
async fn deadline<T, E: std::fmt::Display>(what: &str, allowed: Duration, future: impl Future<Output = Result<T, E>>) -> Result<T, KafkaError> {
    match tokio::time::timeout(allowed, future).await {
        Ok(answer) => answer.map_err(|e| KafkaError::Broker(format!("{what}: {e}"))),
        Err(_) => Err(KafkaError::Broker(format!("{what}: no answer in {}s", allowed.as_secs()))),
    }
}
#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::kafka::{Sasl, SaslMechanism};

    fn connection(brokers: &str) -> Connection {
        Connection {
            id: "c1".into(),
            name: "local".into(),
            brokers: brokers.into(),
            tls: false,
            ca_file: None,
            sasl: None,
            read_only: false,
            agent: false,
        }
    }

    /// A live read with no client made yet connects before the runtime is
    /// entered: inside a `block_on` the connect's own `block_on` is a panic,
    /// the thread dies silent and the window waits on "live" forever. A broker
    /// that is not there is a `failed` batch on the sink instead.
    #[test]
    fn a_live_read_that_cannot_connect_says_so_on_the_sink() {
        let said = Arc::new(Mutex::new(Vec::new()));
        let heard = said.clone();
        let sink: LiveSink = Arc::new(move |batch| {
            heard.lock().unwrap().push(batch);
            true
        });
        let spec = LiveSpec { topic: "orders".into(), partitions: Vec::new(), from: None };
        let stop = Arc::new(std::sync::atomic::AtomicBool::new(false));
        live(&KafkaClients::default(), &connection("127.0.0.1:1"), &spec, stop, sink);
        let said = said.lock().unwrap();
        assert_eq!(said.len(), 1, "{said:?}");
        assert!(said[0].failed.as_deref().is_some_and(|failed| failed.contains("did not answer")), "{said:?}");
    }

    /// A broker that is not there answers in seconds with the connection's
    /// name and its addresses in the sentence, rather than the client's own
    /// thirty. The addresses are in the client's own error as well, and a
    /// guess at scrubbing them would miss whichever form it chose.
    #[test]
    fn a_broker_that_is_not_there_says_where_it_looked() {
        let clients = KafkaClients::default();
        let started = std::time::Instant::now();
        let refused = cluster(&clients, &connection("127.0.0.1:1")).unwrap_err().to_string();
        assert!(refused.contains("local did not answer at 127.0.0.1:1"), "{refused}");
        assert!(started.elapsed() < Duration::from_secs(20), "took {:?}", started.elapsed());
    }

    #[test]
    fn the_pool_is_remade_when_the_settings_change_and_forgotten_on_delete() {
        let clients = KafkaClients::default();
        // Nothing is reached here: the pool is keyed before it is built, and
        // the same settings answer with the same failure rather than a new one.
        assert!(clients.kafka(&connection("127.0.0.1:1")).is_err());
        assert!(clients.clients.lock().unwrap().is_empty(), "a client that was never made is not kept");
        clients.forget("c1");

        let mut with_password = connection("h:9092");
        with_password.sasl = Some(Sasl { mechanism: SaslMechanism::Plain, username: "u".into(), password: "p".into() });
        let plain = fingerprint(&connection("h:9092"));
        let same = fingerprint(&connection("h:9092"));
        let other = fingerprint(&with_password);
        assert_eq!(plain, same);
        assert_ne!(plain, other, "a login is a different connection");
        let mut retyped = connection("h:9092");
        retyped.sasl = Some(Sasl { mechanism: SaslMechanism::Plain, username: "u".into(), password: "p".into() });
        assert_eq!(other, fingerprint(&retyped), "the same login is the same connection");
        let mut other_password = retyped.clone();
        other_password.sasl.as_mut().unwrap().password = "q".into();
        assert_ne!(other, fingerprint(&other_password), "a new password is a new pool");
    }

    #[test]
    fn the_shown_configs_are_the_ones_a_reader_cares_about() {
        assert!(SHOWN_CONFIGS.contains(&"retention.ms"));
        assert!(SHOWN_CONFIGS.contains(&"cleanup.policy"));
        assert!(!SHOWN_CONFIGS.contains(&"message.timestamp.type"));
    }

    /// The real broker of K-0, where one answers:
    /// `docker run -d --name kibo-kafka -p 9092:9092 docker.io/apache/kafka:4.4.0`,
    /// a topic `orders` on 3 partitions with three messages in it. Not ignored:
    /// it runs everywhere, and on a machine without the broker it says so and
    /// passes — the rules it checks have their own tests above.
    #[test]
    fn a_real_broker_is_read_when_one_answers() {
        let clients = KafkaClients::default();
        let connection = connection("localhost:9092");
        let Ok(line) = cluster(&clients, &connection) else {
            eprintln!("no broker on localhost:9092 — the live half of kafka_client is skipped");
            return;
        };
        assert!(line.contains("cluster"), "{line}");

        let listed = names(&clients, &connection).unwrap();
        assert!(listed.iter().any(|name| name == "orders"), "{listed:?}");

        let described = topics(&clients, &connection, &["orders".to_string()]).unwrap();
        assert_eq!(described.len(), 1);
        let orders = &described[0];
        assert_eq!(orders.partitions.len(), 3, "{orders:?}");
        assert_eq!(orders.stored(), 3, "three messages went in at K-0: {orders:?}");
        assert!(orders.partitions.iter().all(|p| p.leader.is_some() && !p.in_sync.is_empty()));

        let shown = configs(&clients, &connection, "orders").unwrap();
        assert!(shown.iter().any(|c| c.name == "retention.ms" && !c.value.is_empty()), "{shown:?}");
        assert!(shown.iter().any(|c| c.name == "cleanup.policy"), "{shown:?}");

        assert!(topics(&clients, &connection, &["no-such-topic-x".to_string()]).unwrap().is_empty());

        // Messages, without a group: the three records K-0 wrote, with their keys.
        let page = read(&clients, &connection, &ReadSpec { topic: "orders".into(), partitions: vec![], from: None, count: 20 }).unwrap();
        assert_eq!(page.partitions.len(), 3, "{page:?}");
        assert_eq!(page.messages.len(), 3, "{page:?}");
        assert!(page.messages.iter().all(|message| message.key.is_some()), "the K-0 records carry keys");
        assert!(page.messages.iter().all(|message| message.size > 0 && !message.value.text().is_empty()));

        // What was kept belongs to the cluster it was read on: the same topic
        // name on another connection is read again, not answered from the
        // cache — here that other connection cannot even be reached.
        let mut other = connection.clone();
        other.tls = true;
        assert!(clients.partitions_of(&other, &["orders".to_string()]).is_err(), "a shape was taken for another cluster's");
        // And the first one is still answered from what it kept.
        assert!(clients.partitions_of(&connection, &["orders".to_string()]).is_ok());

        // The one write this module has: a record with a key and a header, found
        // again by a read from its own offset. `payments` is the single-partition
        // topic, so an offset can be asked for without a partition list. The run
        // leaves that record behind — the topic is the fixture's, not the test's.
        let listed = names(&clients, &connection).unwrap();
        if listed.iter().any(|name| name == "orders") {
            let views = groups(&clients, &connection).unwrap();
            let probe = views.groups.iter().find(|group| group.name == "probe-group").expect("the fixture's group is listed");
            assert!(probe.lags_read && probe.lags.iter().any(|lag| lag.committed.is_some()), "the fixture's group committed: {probe:?}");
            assert_eq!(views.total, views.groups.len());
        }
        if !listed.iter().any(|name| name == "payments") {
            eprintln!("the live half of kafka_client is skipped: no payments topic to write to");
            return;
        }
        let sent = produce(
            &clients,
            &connection,
            &ProduceSpec {
                topic: "payments".into(),
                partition: Some(0),
                key: Some("K-6".into()),
                headers: vec![("source".into(), "page".into())],
                value: "hello from the page".into(),
            },
        )
        .unwrap();
        assert_eq!(sent.partition, 0);
        let back = read(&clients, &connection, &ReadSpec { topic: "payments".into(), partitions: vec![0], from: Some(sent.offset), count: 1 }).unwrap();
        assert_eq!(back.messages.len(), 1, "{back:?}");
        assert_eq!(back.messages[0].value.text(), "hello from the page");
        assert_eq!(back.messages[0].offset, sent.offset);
        assert!(back.messages[0].headers.iter().any(|header| header.name == "source" && header.value.as_deref() == Some("page")));
    }

    /// The two ends of a log are two answers: a swap of them would leave every
    /// page counting zero or seventeen billion records.
    #[test]
    fn each_end_of_a_partition_lands_where_it_belongs() {
        let mut partition = PartitionView { partition: 0, leader: None, replicas: vec![], in_sync: vec![], earliest: 0, latest: 0 };
        assert!(applied(&mut partition, false, Some(90)));
        assert!(applied(&mut partition, true, Some(100)));
        assert_eq!((partition.earliest, partition.latest), (90, 100));
        assert!(!applied(&mut partition, true, None), "no answer is not an offset of zero");
        assert!(!applied(&mut partition, false, None));
        assert_eq!((partition.earliest, partition.latest), (90, 100), "and it writes nothing");
    }

    /// What the connection's two switches mean for the handshake: none is
    /// plaintext, each on its own is TLS or SASL, both is SCRAM over TLS.
    #[test]
    fn the_security_of_a_connection_follows_its_switches() {
        assert!(security(&connection("h:9092")).is_none(), "plaintext");

        let mut tls = connection("h:9092");
        tls.tls = true;
        let built = security(&tls).unwrap();
        assert_eq!(format!("{:?}", built.security_protocol()), "Ssl");
        assert!(built.sasl_mechanism().is_none());

        let mut login = connection("h:9092");
        login.sasl = Some(Sasl { mechanism: SaslMechanism::ScramSha512, username: "u".into(), password: "p".into() });
        let built = security(&login).unwrap();
        assert_eq!(format!("{:?}", built.security_protocol()), "SaslPlaintext");
        assert!(format!("{:?}", built.sasl_mechanism()).contains("ScramSha512"));

        let mut both = login.clone();
        both.tls = true;
        let built = security(&both).unwrap();
        assert_eq!(format!("{:?}", built.security_protocol()), "SaslSsl");
    }
}
