//! The Kafka page (`docs/83-kafka.md`), through `services::pages::kafka`. Each command
//! answers with what it changed; [`KAFKA_EVENT`] is for what changes the page
//! did not do itself — a record the model sent from a turn.

use std::sync::Arc;

use tauri::{AppHandle, Emitter, Runtime, State};

use crate::domain::ui::ui_error::UiError;
use crate::domain::pages::kafka::{Connection, ConnectionView, LiveBatch, LiveSink, ProduceSpec, Produced, MessageView, ReadSpec, TopicList, WaitEvent, WaitEventSink};
use crate::infra::kafka::kafka_client::KafkaClients;
use crate::infra::kafka::kafka_waiters::Waits;
use crate::services::pages::kafka;
use crate::services::pages::kafka::KafkaLive;
use crate::services::agents::wake::Wake;

use crate::commands::blocking;

/// A record the model sent: what the page re-reads its topics and messages for.
pub const KAFKA_EVENT: &str = "kafka:changed";

/// Where a produced record is reported to the window.
pub fn kafka_event_sink<R: Runtime>(app: &AppHandle<R>) -> crate::domain::pages::kafka::KafkaChangeSink {
    let app = app.clone();
    Arc::new(move |changed| {
        let _ = app.emit(KAFKA_EVENT, changed);
    })
}

type Clients<'a> = State<'a, Arc<KafkaClients>>;
type Live<'a> = State<'a, Arc<KafkaLive>>;
type WaitsState<'a> = State<'a, Arc<Waits>>;

#[tauri::command]
pub async fn kafka_connections() -> Result<Vec<ConnectionView>, UiError> {
    blocking(kafka::connections).await
}

#[tauri::command]
pub async fn kafka_connection_save(connection: Connection, clients: Clients<'_>, live: Live<'_>, waits: WaitsState<'_>) -> Result<Vec<ConnectionView>, UiError> {
    let clients = clients.inner().clone();
    // Reads of the old settings would keep reporting the old cluster under the
    // new ones: they end with the change.
    live.stop_all();
    waits.stop_all();
    blocking(move || kafka::save(&clients, connection)).await
}

/// Where a wait reports: its end wakes the chat that started it; an end the
/// model read itself wakes nobody.
pub fn kafka_wait_sink(wake: Arc<Wake>) -> WaitEventSink {
    Arc::new(move |event: WaitEvent| match event {
        WaitEvent::Ended(ended) => wake.wait(ended),
        WaitEvent::Read(read) => wake.forget_wait(&read.chat, &read.id),
    })
}

#[tauri::command]
pub async fn kafka_connection_delete(id: String, clients: Clients<'_>, live: Live<'_>, waits: WaitsState<'_>) -> Result<Vec<ConnectionView>, UiError> {
    let clients = clients.inner().clone();
    // Its reads end with it: a consumer holding a cluster the user just deleted
    // from this computer is not something to leave behind.
    live.stop_all();
    waits.stop_all();
    blocking(move || kafka::delete(&clients, &id)).await
}

/// What the broker says about itself.
#[tauri::command]
pub async fn kafka_connection_check(id: String, clients: Clients<'_>) -> Result<String, UiError> {
    let clients = clients.inner().clone();
    blocking(move || kafka::check(&clients, &id)).await
}

#[tauri::command]
pub async fn kafka_set_favorite(connection: String, topic: String, favorite: bool) -> Result<(), UiError> {
    blocking(move || crate::infra::kafka::kafka_store::set_favorite(&connection, topic, favorite)).await
}

/// A page of topics — `name` searches part of a name, any case; `page` counts
/// from zero, a hundred topics a page.
#[tauri::command]
pub async fn kafka_topics(connection: String, name: Option<String>, page: Option<usize>, refresh: Option<bool>, clients: Clients<'_>) -> Result<TopicList, UiError> {
    let clients = clients.inner().clone();
    blocking(move || kafka::topics(&clients, &connection, name.as_deref(), page.unwrap_or(0), refresh.unwrap_or(false))).await
}

/// A page of a topic's messages — `spec` names the partitions, the offset and
/// how many; its ceilings are the domain's.
#[tauri::command]
pub async fn kafka_messages(connection: String, spec: ReadSpec, clients: Clients<'_>) -> Result<Vec<MessageView>, UiError> {
    let clients = clients.inner().clone();
    blocking(move || kafka::messages(&clients, &connection, spec)).await
}

/// Starts a live read of a topic and answers its id. Batches arrive on the
/// channel as they happen; `kafka_live_stop` ends it.
#[tauri::command]
pub async fn kafka_live_start(
    connection: String,
    topic: String,
    channel: tauri::ipc::Channel<LiveBatch>,
    clients: Clients<'_>,
    live: Live<'_>,
) -> Result<String, UiError> {
    let clients = clients.inner().clone();
    let live = live.inner().clone();
    let sink: LiveSink = Arc::new(move |batch| {
        // A closed channel is a window that reloaded or closed: the read ends,
        // or it would poll a cluster forever with nowhere to put the answer.
        channel.send(batch).is_ok()
    });
    // Reading the connection means the keychain and the sealed file: off the
    // async runtime, as every other command that touches them is.
    blocking(move || kafka::live_start(&live, &clients, &connection, topic, sink)).await
}

/// Ends a live read. One already ended is not an error.
#[tauri::command]
pub fn kafka_live_stop(id: String, live: Live<'_>) {
    live.stop(&id);
}

#[tauri::command]
/// Sends one record: `spec` carries the topic, the key, the headers and the
/// text value. Answers the partition and the offset it landed at.
pub async fn kafka_produce(connection: String, spec: ProduceSpec, clients: Clients<'_>) -> Result<Produced, UiError> {
    let clients = clients.inner().clone();
    blocking(move || kafka::send(&clients, &connection, spec)).await
}

#[cfg(test)]
mod tests {
    use super::KAFKA_EVENT;

    /// `src/lib/pages/kafka/kafka.ts` listens on this name.
    #[test]
    fn the_channel_name_is_pinned() {
        assert_eq!(KAFKA_EVENT, "kafka:changed");
    }
}
