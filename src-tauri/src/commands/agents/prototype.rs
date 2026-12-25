//! The preview's protocol, `artifact://`, handed to the builder; what it
//! serves and with what rules is `infra::prototype::prototype_protocol`'s.

use tauri::{AppHandle, Builder, Manager, Runtime};

use crate::infra::app_dir;
use crate::infra::prototype::prototype_export;
use crate::infra::prototype::prototype_protocol;
use crate::infra::prototype::prototype_store;
use crate::domain::ui::ui_error::UiError;

use crate::commands::blocking;

/// Puts a Prototype chat's folder back to version `version`, as a new version
/// (`services::pages::prototype_versions`).
#[tauri::command]
pub async fn prototype_restore(chat_id: String, version: u32) -> Result<crate::domain::pages::prototype::Restored, UiError> {
    blocking(move || crate::services::pages::prototype_versions::restore_chat(&chat_id, version)).await
}

/// Shows a Prototype chat's working folder in Finder or Explorer.
#[tauri::command]
pub async fn prototype_reveal(chat_id: String) -> Result<(), UiError> {
    blocking(move || -> Result<(), UiError> {
        let folder = prototype_store::files_dir(&chat_id).map_err(UiError::from)?;
        tauri_plugin_opener::reveal_item_in_dir(folder).map_err(UiError::raw)
    })
    .await
}

/// Saves the page the panel shows — of the working folder, or of `version` —
/// as one HTML file at `path`, from the system's save dialog
/// (`infra::prototype::prototype_export`).
#[tauri::command]
pub async fn prototype_export(
    app: AppHandle,
    chat_id: String,
    version: Option<u32>,
    page: String,
    path: String,
) -> Result<(), UiError> {
    let roots = roots(&app);
    blocking(move || prototype_export::export(&roots, &chat_id, version, &page, std::path::Path::new(&path))).await
}

/// The pictures in a Prototype chat's `assets/`, for the Preview panel's drawer.
#[tauri::command]
pub async fn prototype_assets(chat_id: String) -> Result<crate::domain::pages::prototype::Assets, UiError> {
    blocking(move || crate::services::pages::prototype_assets::list(&chat_id)).await
}

/// Puts an attached picture into the chat's `assets/`, named after `name`.
#[tauri::command]
pub async fn prototype_asset_add(
    chat_id: String,
    name: String,
    image: crate::domain::chat::image::ImagePart,
) -> Result<crate::domain::pages::prototype::Asset, UiError> {
    blocking(move || crate::services::pages::prototype_assets::add(&chat_id, &name, &image)).await
}

/// Deletes the picture `name` from the chat's `assets/`.
#[tauri::command]
pub async fn prototype_asset_remove(chat_id: String, name: String) -> Result<(), UiError> {
    blocking(move || crate::services::pages::prototype_assets::remove(&chat_id, &name)).await
}

/// Where the protocol and "Save as" read from.
pub(crate) fn roots<R: Runtime>(app: &AppHandle<R>) -> prototype_protocol::Roots {
    prototype_protocol::Roots {
        app_dir: app_dir::dir().ok(),
        libs: prototype_protocol::libs_dir(app.path().resource_dir().ok().as_deref()),
    }
}

pub fn register<R: Runtime>(builder: Builder<R>) -> Builder<R> {
    builder.register_asynchronous_uri_scheme_protocol(prototype_protocol::SCHEME, |ctx, request, responder| {
        let app = ctx.app_handle().clone();
        let path = request.uri().path().to_string();
        // Off the webview's thread: a library is megabytes.
        tauri::async_runtime::spawn_blocking(move || {
            responder.respond(prototype_protocol::respond(&roots(&app), &path));
        });
    })
}

#[tauri::command]
pub async fn prototype_canvas(
    chat_id: String,
    version: Option<u32>,
    legacy: Option<crate::services::pages::prototype_canvas::Legacy>,
) -> Result<crate::services::pages::prototype_canvas::View, UiError> {
    blocking(move || crate::services::pages::prototype_canvas::read(&chat_id, version, legacy)).await
}

#[tauri::command]
pub async fn prototype_layout_save(chat_id: String, layout: crate::domain::pages::prototype::canvas::Layout) -> Result<(), UiError> {
    blocking(move || crate::services::pages::prototype_canvas::save(&chat_id, &layout)).await
}
