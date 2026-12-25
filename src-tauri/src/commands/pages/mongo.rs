//! The MongoDB page (`docs/44-mongodb.md`), through `services::pages::mongo`. No
//! channel of its own: only the page changes what it shows, and each change
//! answers with what it changed — the list of connections after a save, a
//! count after an insert — or the page reads again.

use std::sync::Arc;

use tauri::State;

use crate::domain::pages::mongo::{add_condition, CollectionInfo, ConnectionDraft, ConnectionView, DatabaseInfo, FieldChange, IndexView};
use crate::infra::mongo::mongo_client::MongoClients;
use crate::services::pages::mongo::{self, Aggregated, FindPage, FindRequest, Inserted, Target};
use crate::domain::ui::ui_error::UiError;

use crate::commands::blocking;

type Clients<'a> = State<'a, Arc<MongoClients>>;

#[tauri::command]
pub async fn mongo_connections() -> Result<Vec<ConnectionView>, UiError> {
    blocking(mongo::connections).await
}

#[tauri::command]
pub async fn mongo_connection_save(draft: ConnectionDraft, clients: Clients<'_>) -> Result<Vec<ConnectionView>, UiError> {
    let clients = clients.inner().clone();
    blocking(move || mongo::save_connection(&clients, draft)).await
}

#[tauri::command]
pub async fn mongo_connection_delete(id: String, clients: Clients<'_>) -> Result<Vec<ConnectionView>, UiError> {
    let clients = clients.inner().clone();
    blocking(move || mongo::delete_connection(&clients, &id)).await
}

/// A connection let go without deleting it: its client and open finds dropped.
#[tauri::command]
pub async fn mongo_disconnect(connection: String, clients: Clients<'_>) -> Result<(), UiError> {
    let clients = clients.inner().clone();
    blocking(move || {
        mongo::disconnect(&clients, &connection);
        Ok::<_, UiError>(())
    })
    .await
}

/// The saved connection string, for the page's explicit copy into the clipboard.
#[tauri::command]
pub async fn mongo_connection_string(connection: String) -> Result<String, UiError> {
    blocking(move || mongo::connection_string(&connection)).await
}

/// The server's version.
#[tauri::command]
pub async fn mongo_connection_test(draft: ConnectionDraft, clients: Clients<'_>) -> Result<String, UiError> {
    let clients = clients.inner().clone();
    blocking(move || mongo::test_connection(&clients, draft)).await
}

#[tauri::command]
pub async fn mongo_databases(connection: String, clients: Clients<'_>) -> Result<Vec<DatabaseInfo>, UiError> {
    let clients = clients.inner().clone();
    blocking(move || mongo::databases(&clients, &connection)).await
}

#[tauri::command]
pub async fn mongo_collections(connection: String, database: String, clients: Clients<'_>) -> Result<Vec<CollectionInfo>, UiError> {
    let clients = clients.inner().clone();
    blocking(move || mongo::collections(&clients, &connection, &database)).await
}

#[tauri::command]
pub async fn mongo_find(target: Target, request: FindRequest, clients: Clients<'_>) -> Result<FindPage, UiError> {
    let clients = clients.inner().clone();
    blocking(move || mongo::find(&clients, &target, &request)).await
}

#[tauri::command]
pub async fn mongo_find_more(next: u64, clients: Clients<'_>) -> Result<FindPage, UiError> {
    let clients = clients.inner().clone();
    blocking(move || mongo::find_more(&clients, next)).await
}

/// A find the page no longer reads: its cursor closed on the server.
#[tauri::command]
pub async fn mongo_find_close(next: u64, clients: Clients<'_>) -> Result<(), UiError> {
    let clients = clients.inner().clone();
    blocking(move || Ok::<_, UiError>(clients.find_close(next))).await
}

#[tauri::command]
pub async fn mongo_count(target: Target, filter: String, clients: Clients<'_>) -> Result<u64, UiError> {
    let clients = clients.inner().clone();
    blocking(move || mongo::count(&clients, &target, &filter)).await
}

#[tauri::command]
pub async fn mongo_aggregate(target: Target, pipeline: String, writes: bool, clients: Clients<'_>) -> Result<Aggregated, UiError> {
    let clients = clients.inner().clone();
    blocking(move || mongo::aggregate(&clients, &target, &pipeline, writes)).await
}

#[tauri::command]
pub async fn mongo_insert(target: Target, text: String, id: Option<String>, clients: Clients<'_>) -> Result<Inserted, UiError> {
    let clients = clients.inner().clone();
    blocking(move || mongo::insert(&clients, &target, &text, id.as_deref())).await
}

#[tauri::command]
pub async fn mongo_replace(target: Target, id: String, text: String, clients: Clients<'_>) -> Result<(), UiError> {
    let clients = clients.inner().clone();
    blocking(move || mongo::replace(&clients, &target, &id, &text)).await
}

#[tauri::command]
pub async fn mongo_set_fields(target: Target, id: String, changes: Vec<FieldChange>, clients: Clients<'_>) -> Result<(), UiError> {
    let clients = clients.inner().clone();
    blocking(move || mongo::set_fields(&clients, &target, &id, &changes)).await
}

/// The filter with one more condition, from a field on a card: no server, only the text.
#[tauri::command]
pub fn mongo_filter_add(filter: String, path: Vec<String>, text: String, exclude: bool) -> Result<String, UiError> {
    add_condition(&filter, &path, &text, exclude).map_err(UiError::from)
}

#[tauri::command]
pub async fn mongo_delete(target: Target, id: String, clients: Clients<'_>) -> Result<(), UiError> {
    let clients = clients.inner().clone();
    blocking(move || mongo::delete(&clients, &target, &id)).await
}

#[tauri::command]
pub async fn mongo_indexes(target: Target, clients: Clients<'_>) -> Result<Vec<IndexView>, UiError> {
    let clients = clients.inner().clone();
    blocking(move || mongo::indexes(&clients, &target)).await
}

/// The new index's name.
#[tauri::command]
pub async fn mongo_index_create(target: Target, keys: String, unique: bool, name: Option<String>, clients: Clients<'_>) -> Result<String, UiError> {
    let clients = clients.inner().clone();
    blocking(move || mongo::create_index(&clients, &target, &keys, unique, name)).await
}

#[tauri::command]
pub async fn mongo_index_drop(target: Target, name: String, clients: Clients<'_>) -> Result<(), UiError> {
    let clients = clients.inner().clone();
    blocking(move || mongo::drop_index(&clients, &target, &name)).await
}

#[tauri::command]
pub async fn mongo_collection_create(target: Target, clients: Clients<'_>) -> Result<(), UiError> {
    let clients = clients.inner().clone();
    blocking(move || mongo::create_collection(&clients, &target)).await
}

#[tauri::command]
pub async fn mongo_collection_drop(target: Target, clients: Clients<'_>) -> Result<(), UiError> {
    let clients = clients.inner().clone();
    blocking(move || mongo::drop_collection(&clients, &target)).await
}
