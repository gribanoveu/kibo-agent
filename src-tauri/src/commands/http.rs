//! The HTTP page (`docs/45-http-client.md`), through `services::http_client`.
//! Each command answers with what it did; [`HTTP_EVENT`] is for what the page
//! did not ask for, the agent's sends.

use std::path::Path;
use std::sync::Arc;

use serde_json::Value;
use tauri::{AppHandle, Emitter, Runtime};

use crate::domain::http_client::{parse_curl, CookieRow, Environment, HistoryEntry, HttpChanged, HttpEventSink, ResponseView, TrustedCert};
use crate::domain::http_draft::{DraftShown, ScriptDraft};
use crate::infra::{http_certs, http_collections, http_cookies, http_env_store};
use crate::domain::ui_error::UiError;
use crate::services::http_client::{self, CollectionView, Environments, ImportedAs, ScriptState};

use super::blocking;

/// The agent sent a request: history has one more.
pub const HTTP_EVENT: &str = "http:changed";

pub fn http_event_sink<R: Runtime>(app: &AppHandle<R>) -> HttpEventSink {
    let app = app.clone();
    Arc::new(move |event: HttpChanged| {
        let _ = app.emit(HTTP_EVENT, event);
    })
}

/// `request` is the page's unsaved edit of the request, sent in place of the stored one.
#[tauri::command]
pub async fn http_send(collection: String, request_id: String, request: Option<Value>, environment: Option<String>) -> Result<ResponseView, UiError> {
    blocking(move || http_client::send(&collection, &request_id, request, environment.as_deref()).map_err(UiError::raw)).await
}

#[tauri::command]
pub async fn http_response_last(collection: String, request_id: String) -> Result<Option<ResponseView>, UiError> {
    blocking(move || http_client::last_response(&collection, &request_id).map_err(UiError::raw)).await
}

#[tauri::command]
pub async fn http_collection_list() -> Result<Vec<CollectionView>, UiError> {
    blocking(|| http_client::collections().map_err(UiError::raw)).await
}

#[tauri::command]
pub async fn http_collection_new(name: String) -> Result<CollectionView, UiError> {
    blocking(move || http_client::new_collection(&name).map_err(UiError::raw)).await
}

#[tauri::command]
pub async fn http_collection_delete(id: String) -> Result<(), UiError> {
    blocking(move || http_client::delete_collection(&id).map_err(UiError::raw)).await
}

/// A request's `request` object as the page edited it; the rest of its item stays as stored.
#[tauri::command]
pub async fn http_request_save(collection: String, request_id: String, request: Value) -> Result<(), UiError> {
    blocking(move || http_client::save_request(&collection, &request_id, request).map_err(UiError::raw)).await
}

/// The request's own script of one kind, written from its Scripts tab (HC-11b).
#[tauri::command]
pub async fn http_script_save(collection: String, request_id: String, listen: String, code: String) -> Result<(), UiError> {
    blocking(move || http_client::save_script(&collection, &request_id, &listen, &code).map_err(UiError::raw)).await
}

/// A new Postman item, last in the folder `parent` — or in the collection when there is none.
#[tauri::command]
pub async fn http_item_add(collection: String, parent: Option<String>, item: Value) -> Result<(), UiError> {
    blocking(move || http_client::add_item(&collection, parent.as_deref(), item).map_err(UiError::raw)).await
}

/// `id` is a folder's or a request's, or the collection's own to rename the collection.
#[tauri::command]
pub async fn http_item_rename(collection: String, id: String, name: String) -> Result<(), UiError> {
    blocking(move || http_client::rename(&collection, &id, &name).map_err(UiError::raw)).await
}

/// A folder or request moved, last into the folder `parent` of `to` — or into `to` itself when there is none.
#[tauri::command]
pub async fn http_item_move(collection: String, id: String, to: String, parent: Option<String>) -> Result<(), UiError> {
    blocking(move || http_client::move_item(&collection, &id, &to, parent.as_deref()).map_err(UiError::raw)).await
}

#[tauri::command]
pub async fn http_item_delete(collection: String, id: String) -> Result<(), UiError> {
    blocking(move || http_client::delete_item(&collection, &id).map_err(UiError::raw)).await
}

/// A Postman collection, environment or globals file the system's dialog picked.
#[tauri::command]
pub async fn http_import(path: String) -> Result<ImportedAs, UiError> {
    blocking(move || http_client::import_file(Path::new(&path)).map_err(UiError::raw)).await
}

/// The stored collection at `dest`, a `.json` path from the save dialog.
#[tauri::command]
pub async fn http_export_collection(id: String, dest: String) -> Result<(), UiError> {
    blocking(move || http_client::export_collection(&id, Path::new(&dest)).map_err(UiError::raw)).await
}

/// The environment at `dest` as a Postman environment, its secrets empty.
#[tauri::command]
pub async fn http_export_environment(id: String, dest: String) -> Result<(), UiError> {
    blocking(move || http_client::export_environment(&id, Path::new(&dest)).map_err(UiError::raw)).await
}

#[tauri::command]
pub async fn http_environment_list() -> Result<Environments, UiError> {
    blocking(|| http_client::environments().map_err(UiError::raw)).await
}

/// The form's environment; a secret left masked or empty keeps its value, a new id is a new one.
#[tauri::command]
pub async fn http_environment_save(environment: Environment) -> Result<(), UiError> {
    blocking(move || http_env_store::save_from_window(environment).map_err(UiError::raw)).await
}

/// The environment's certificate files, each with how many certificates it holds.
#[tauri::command]
pub async fn http_certs(environment: String) -> Result<Vec<TrustedCert>, UiError> {
    blocking(move || http_certs::list(&environment).map_err(UiError::raw)).await
}

/// A file read or text pasted in the form, kept as a file of its own; the name it got.
#[tauri::command]
pub async fn http_cert_add(environment: String, name: String, pem: String) -> Result<String, UiError> {
    blocking(move || http_certs::add(&environment, &name, &pem).map_err(UiError::raw)).await
}

#[tauri::command]
pub async fn http_cert_delete(environment: String, name: String) -> Result<(), UiError> {
    blocking(move || http_certs::delete(&environment, &name).map_err(UiError::raw)).await
}

/// The certificate file at `dest`, a `.pem` path from the save dialog.
#[tauri::command]
pub async fn http_cert_export(environment: String, name: String, dest: String) -> Result<(), UiError> {
    blocking(move || http_certs::export(&environment, &name, Path::new(&dest)).map_err(UiError::raw)).await
}

/// One saved secret's value, asked for by the form's eye button.
#[tauri::command]
pub async fn http_environment_secret(id: String, key: String) -> Result<String, UiError> {
    blocking(move || http_client::environment_secret(&id, &key).map_err(UiError::raw)).await
}

#[tauri::command]
pub async fn http_environment_delete(id: String) -> Result<(), UiError> {
    blocking(move || http_env_store::delete(&id).map_err(UiError::raw)).await
}

/// Every send kept, the oldest first.
#[tauri::command]
pub async fn http_history_list() -> Result<Vec<HistoryEntry>, UiError> {
    blocking(|| http_collections::history().map_err(UiError::raw)).await
}

/// The collection's scripts by level and moment, each turned on or off (HC-11a).
#[tauri::command]
pub async fn http_scripts(collection: String) -> Result<Vec<ScriptState>, UiError> {
    blocking(move || http_client::script_states(&collection).map_err(UiError::raw)).await
}

/// The cookie jar as the page lists it: no value crosses here.
#[tauri::command]
pub async fn http_cookies() -> Result<Vec<CookieRow>, UiError> {
    blocking(|| http_cookies::list().map_err(UiError::raw)).await
}

#[tauri::command]
pub async fn http_cookie_delete(domain: String, path: String, name: String) -> Result<(), UiError> {
    blocking(move || http_cookies::delete(&domain, &path, &name).map_err(UiError::raw)).await
}

#[tauri::command]
pub async fn http_cookies_clear() -> Result<(), UiError> {
    blocking(|| http_cookies::clear().map_err(UiError::raw)).await
}

/// Scripts turned on or off by the hashes `http_scripts` gave.
#[tauri::command]
pub async fn http_scripts_set(collection: String, hashes: Vec<String>, on: bool) -> Result<(), UiError> {
    blocking(move || http_client::set_scripts(&collection, &hashes, on).map_err(UiError::raw)).await
}

/// The model's script drafts, oldest first (HC-11c).
#[tauri::command]
pub async fn http_drafts() -> Result<Vec<ScriptDraft>, UiError> {
    blocking(|| http_collections::drafts().map_err(UiError::raw)).await
}

/// The draft the page showed moved into its request and turned on.
#[tauri::command]
pub async fn http_draft_apply(draft: DraftShown) -> Result<(), UiError> {
    blocking(move || http_client::apply_draft(&draft).map_err(UiError::raw)).await
}

#[tauri::command]
pub async fn http_draft_reject(draft: DraftShown) -> Result<(), UiError> {
    blocking(move || http_client::reject_draft(&draft).map_err(UiError::raw)).await
}

/// A pasted `curl …` as a Postman `request`; nothing is read or sent.
#[tauri::command]
pub fn http_parse_curl(command: String) -> Result<Value, UiError> {
    parse_curl(&command).map_err(UiError::raw)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::mpsc;
    use std::time::Duration;
    use tauri::Listener;

    #[test]
    fn the_channel_name_is_the_one_the_frontend_listens_on() {
        assert_eq!(HTTP_EVENT, "http:changed");
    }

    #[test]
    fn a_send_reaches_the_window_as_the_event() {
        let app = tauri::test::mock_app();
        let (tx, rx) = mpsc::channel();
        app.handle().listen(HTTP_EVENT, move |event| {
            let _ = tx.send(event.payload().to_string());
        });
        http_event_sink(app.handle())(HttpChanged);
        assert_eq!(rx.recv_timeout(Duration::from_secs(5)).unwrap(), "null");
    }
}
