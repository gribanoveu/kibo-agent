//! The HTTP page (`docs/45-http-client.md`), through `services::pages::http_client`.
//! Each command answers with what it did; [`HTTP_EVENT`] is for what the page
//! did not ask for, the agent's sends.

use std::path::Path;
use std::sync::Arc;

use serde_json::Value;
use tauri::{AppHandle, Emitter, Runtime};

use crate::domain::workspace::code_host::FetchedCert;
use crate::domain::pages::http_client::{parse_curl, CookieRow, Environment, HistoryEntry, HttpChanged, HttpEventSink, ResponseView, TrustedCert};
use crate::domain::pages::http_draft::{DraftShown, ScriptDraft};
use crate::domain::pages::postman::HeaderSet;
use crate::infra::http::http_certs;
use crate::infra::http::http_collections;
use crate::infra::http::http_cookies;
use crate::infra::http::http_env_store;
use crate::domain::ui::ui_error::UiError;
use crate::services::pages::http_client::{self, CollectionView, Environments, ImportedAs, ScriptState};

use crate::commands::blocking;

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
    blocking(move || http_client::send(&collection, &request_id, request, environment.as_deref())).await
}

#[tauri::command]
pub async fn http_response_last(collection: String, request_id: String) -> Result<Option<ResponseView>, UiError> {
    blocking(move || http_client::last_response(&collection, &request_id)).await
}

/// The request's last response at `dest`, a path from the save dialog: the body as bytes.
#[tauri::command]
pub async fn http_response_save(collection: String, request_id: String, dest: String) -> Result<(), UiError> {
    blocking(move || http_client::save_response_as(&collection, &request_id, Path::new(&dest))).await
}

#[tauri::command]
pub async fn http_collection_list() -> Result<Vec<CollectionView>, UiError> {
    blocking(|| http_client::collections()).await
}

#[tauri::command]
pub async fn http_collection_new(name: String) -> Result<CollectionView, UiError> {
    blocking(move || http_client::new_collection(&name)).await
}

#[tauri::command]
pub async fn http_collection_delete(id: String) -> Result<(), UiError> {
    blocking(move || http_client::delete_collection(&id)).await
}

/// A request's `request` object as the page edited it; the rest of its item stays as stored.
#[tauri::command]
pub async fn http_request_save(collection: String, request_id: String, request: Value) -> Result<(), UiError> {
    blocking(move || http_client::save_request(&collection, &request_id, request)).await
}

/// The collection's shared headers (`docs/78`): its sets by name, each row with the number of
/// requests that write it.
#[tauri::command]
pub async fn http_set(collection: String) -> Result<Vec<HeaderSet>, UiError> {
    blocking(move || http_client::header_sets(&collection)).await
}

/// A row added to its set, or its value changed; one the collection holds as a secret variable is
/// refused.
#[tauri::command]
pub async fn http_set_row_save(collection: String, set: String, key: String, value: String) -> Result<(), UiError> {
    blocking(move || http_client::set_row_save(&collection, &set, &key, &value)).await
}

/// A row gone; one the set does not own is left as it is.
#[tauri::command]
pub async fn http_set_row_delete(collection: String, set: String, key: String) -> Result<(), UiError> {
    blocking(move || http_client::set_row_delete(&collection, &set, &key)).await
}

/// A key renamed within its set, with every `{{hdr.<set>.old}}` in the collection written as the
/// new name.
#[tauri::command]
pub async fn http_set_key_rename(collection: String, set: String, from: String, to: String) -> Result<(), UiError> {
    blocking(move || http_client::set_key_rename(&collection, &set, &from, &to)).await
}

/// A set renamed, with every `{{hdr.<old>.…}}` of its rows in the collection rewritten.
#[tauri::command]
pub async fn http_set_rename(collection: String, from: String, to: String) -> Result<(), UiError> {
    blocking(move || http_client::set_rename(&collection, &from, &to)).await
}

/// A set gone, its rows with it; references to them stay and the send names them.
#[tauri::command]
pub async fn http_set_delete(collection: String, set: String) -> Result<(), UiError> {
    blocking(move || http_client::set_delete(&collection, &set)).await
}

/// The request's own script of one kind, written from its Scripts tab (HC-11b).
#[tauri::command]
pub async fn http_script_save(collection: String, request_id: String, listen: String, code: String) -> Result<(), UiError> {
    blocking(move || http_client::save_script(&collection, &request_id, &listen, &code)).await
}

/// A new Postman item, last in the folder `parent` — or in the collection when there is none.
#[tauri::command]
pub async fn http_item_add(collection: String, parent: Option<String>, item: Value) -> Result<(), UiError> {
    blocking(move || http_client::add_item(&collection, parent.as_deref(), item)).await
}

/// `id` is a folder's or a request's, or the collection's own to rename the collection.
#[tauri::command]
pub async fn http_item_rename(collection: String, id: String, name: String) -> Result<(), UiError> {
    blocking(move || http_client::rename(&collection, &id, &name)).await
}

/// A folder or request moved, last into the folder `parent` of `to` — or into `to` itself when there is none.
#[tauri::command]
pub async fn http_item_move(collection: String, id: String, to: String, parent: Option<String>) -> Result<(), UiError> {
    blocking(move || http_client::move_item(&collection, &id, &to, parent.as_deref())).await
}

/// A folder or request one place up or down among its neighbours in its own level; `false` at
/// the edge — the order is Postman's own, so it is written to the collection's file.
#[tauri::command]
pub async fn http_item_shift(collection: String, id: String, up: bool) -> Result<bool, UiError> {
    blocking(move || http_client::shift_item(&collection, &id, up)).await
}

#[tauri::command]
pub async fn http_item_delete(collection: String, id: String) -> Result<(), UiError> {
    blocking(move || http_client::delete_item(&collection, &id)).await
}

/// A Postman collection, environment or globals file the system's dialog picked.
#[tauri::command]
pub async fn http_import(path: String) -> Result<ImportedAs, UiError> {
    blocking(move || http_client::import_file(Path::new(&path))).await
}

/// The stored collection at `dest`, a `.json` path from the save dialog.
#[tauri::command]
pub async fn http_export_collection(id: String, dest: String) -> Result<(), UiError> {
    blocking(move || http_client::export_collection(&id, Path::new(&dest))).await
}

/// The environment at `dest` as a Postman environment, its secrets empty.
#[tauri::command]
pub async fn http_export_environment(id: String, dest: String) -> Result<(), UiError> {
    blocking(move || http_client::export_environment(&id, Path::new(&dest))).await
}

#[tauri::command]
pub async fn http_environment_list() -> Result<Environments, UiError> {
    blocking(|| http_client::environments()).await
}

/// The form's environment; a secret left masked or empty keeps its value, a new id is a new one.
#[tauri::command]
pub async fn http_environment_save(environment: Environment) -> Result<(), UiError> {
    blocking(move || http_env_store::save_from_window(environment)).await
}

/// The environment's certificate files, each with how many certificates it holds.
#[tauri::command]
pub async fn http_certs(environment: String) -> Result<Vec<TrustedCert>, UiError> {
    blocking(move || http_certs::list(&environment)).await
}

/// A file read or text pasted in the form, kept as a file of its own; the name it got.
#[tauri::command]
pub async fn http_cert_add(environment: String, name: String, pem: String) -> Result<String, UiError> {
    blocking(move || http_certs::add(&environment, &name, &pem)).await
}

#[tauri::command]
pub async fn http_cert_delete(environment: String, name: String) -> Result<(), UiError> {
    blocking(move || http_certs::delete(&environment, &name)).await
}

/// The certificate file at `dest`, a `.pem` path from the save dialog.
#[tauri::command]
pub async fn http_cert_export(environment: String, name: String, dest: String) -> Result<(), UiError> {
    blocking(move || http_certs::export(&environment, &name, Path::new(&dest))).await
}

/// The certificate the address presents, taken without trusting it: one handshake, no
/// request and nothing sent. The form shows it, and the user adds it to the environment's
/// certificates — that is how a stand on its own certificate is trusted.
#[tauri::command]
pub async fn http_cert_fetch(address: String) -> Result<FetchedCert, UiError> {
    blocking(move || http_client::fetch_cert(&address)).await
}

/// One saved secret's value, asked for by the form's eye button.
#[tauri::command]
pub async fn http_environment_secret(id: String, key: String) -> Result<String, UiError> {
    blocking(move || http_client::environment_secret(&id, &key)).await
}

#[tauri::command]
pub async fn http_environment_delete(id: String) -> Result<(), UiError> {
    blocking(move || http_env_store::delete(&id)).await
}

/// Every send kept, the oldest first.
#[tauri::command]
pub async fn http_history_list() -> Result<Vec<HistoryEntry>, UiError> {
    blocking(|| http_collections::history()).await
}

/// The collection's scripts by level and moment, each turned on or off (HC-11a).
#[tauri::command]
pub async fn http_scripts(collection: String) -> Result<Vec<ScriptState>, UiError> {
    blocking(move || http_client::script_states(&collection)).await
}

/// The cookie jar as the page lists it: no value crosses here.
#[tauri::command]
pub async fn http_cookies() -> Result<Vec<CookieRow>, UiError> {
    blocking(|| http_cookies::list()).await
}

#[tauri::command]
pub async fn http_cookie_delete(domain: String, path: String, name: String) -> Result<(), UiError> {
    blocking(move || http_cookies::delete(&domain, &path, &name)).await
}

#[tauri::command]
pub async fn http_cookies_clear() -> Result<(), UiError> {
    blocking(|| http_cookies::clear()).await
}

/// Scripts turned on or off by the hashes `http_scripts` gave.
#[tauri::command]
pub async fn http_scripts_set(collection: String, hashes: Vec<String>, on: bool) -> Result<(), UiError> {
    blocking(move || http_client::set_scripts(&collection, &hashes, on)).await
}

/// The model's script drafts, oldest first (HC-11c).
#[tauri::command]
pub async fn http_drafts() -> Result<Vec<ScriptDraft>, UiError> {
    blocking(|| http_collections::drafts()).await
}

/// The draft the page showed moved into its request and turned on.
#[tauri::command]
pub async fn http_draft_apply(draft: DraftShown) -> Result<(), UiError> {
    blocking(move || http_client::apply_draft(&draft)).await
}

#[tauri::command]
pub async fn http_draft_reject(draft: DraftShown) -> Result<(), UiError> {
    blocking(move || http_client::reject_draft(&draft)).await
}

/// A pasted `curl …` as a Postman `request`; nothing is read or sent.
#[tauri::command]
pub fn http_parse_curl(command: String) -> Result<Value, UiError> {
    parse_curl(&command).map_err(UiError::from)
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

    /// A refusal crosses as its own code and parameters, never as `raw`: the
    /// code is what the window translates (`docs/73-http-page-interface-language.md`, HT-1).
    #[test]
    fn a_refusal_crosses_as_its_own_code() {
        let refused = http_parse_curl("wget https://example.test".into()).unwrap_err();
        assert_eq!(refused.code, "http.bad_curl");
        assert_eq!(refused.params.get("reason").map(String::as_str), Some("it does not start with curl"));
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
