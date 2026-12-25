//! The MongoDB page's use cases (`docs/44-mongodb.md`): a connection saved,
//! tested and forgotten; a collection browsed, queried and edited. The page's
//! text is read here (`domain::pages::mongo`), the URI comes from the sealed store,
//! and the driver gets both — the window sees only the mask (the full string
//! crosses once, for the explicit copy), and the driver never sees the
//! window's text.
//!
//! The model's tools, when they come (`docs/44-mongodb.md`), go through these
//! same functions.

use serde::{Deserialize, Serialize};
use serde_json::{Map, Value};

use std::sync::Arc;

use crate::domain::pages::mongo::{Shape, self, CollectionInfo, Connection, ConnectionDraft, ConnectionView, DatabaseInfo, FieldChange, FindSpec, IndexView, MongoError, MongoServers};
pub use crate::domain::pages::mongo::Target;
use crate::infra::mongo::mongo_client::{self, Found, MongoClients, Place};
use crate::infra::mongo::mongo_store;

/// Most documents a page of a find shows.
pub const MAX_PAGE: i64 = 500;
/// Most results an aggregation shows: a pipeline may return the collection.
pub const MAX_AGGREGATE: usize = 200;

/// The page's query bar as typed.
#[derive(Debug, Clone, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FindRequest {
    pub filter: String,
    pub projection: String,
    pub sort: String,
    pub skip: u64,
    pub limit: i64,
}

/// One document as the page shows it.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct DocumentView {
    /// Its `_id` as canonical Extended JSON text, sent back as it came to edit
    /// or delete it; `None` for a result with none (an aggregation's). Text, not
    /// a value: a JavaScript object puts an embedded `_id`'s integer-like keys
    /// first, and a document compares in its keys' order — another `_id`.
    pub id: Option<String>,
    /// As mongosh shows it, and as the editor takes it back.
    pub text: String,
    /// Field by field, as the card draws it.
    pub fields: Vec<(String, mongo::Shown)>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FindPage {
    pub documents: Vec<DocumentView>,
    /// Where the next page is read from (`find_more`) — `None` after the last.
    /// No total: on a view, counting runs its whole pipeline; `count` asks for it.
    pub next: Option<u64>,
}

pub fn connections() -> Result<Vec<ConnectionView>, MongoError> {
    mongo_store::list()
}

/// A new connection, or a saved one changed: its name, and its URI when one
/// was typed — then its client is made again from it. The list after it.
pub fn save_connection(clients: &MongoClients, draft: ConnectionDraft) -> Result<Vec<ConnectionView>, MongoError> {
    let name = draft.name.trim();
    if name.is_empty() {
        return Err(MongoError::NoName);
    }
    let uri = draft.uri.as_deref().map(str::trim).filter(|uri| !uri.is_empty());
    match (draft.id, uri) {
        (Some(id), None) => mongo_store::update(&id, name, draft.agent)?,
        (id, Some(uri)) => {
            mongo::validate_uri(uri)?;
            // Read once as the driver reads it: an option it does not know is a value's tail, which the mask would show.
            mongo_client::check(&secrecy::SecretString::from(uri))?;
            let id = id.unwrap_or_else(|| uuid::Uuid::new_v4().to_string());
            mongo_store::put(Connection { id: id.clone(), name: name.to_string(), uri: uri.to_string(), agent: draft.agent })?;
            clients.forget(&id);
        }
        (None, None) => return Err(MongoError::BadUri("a new connection needs its connection string".into())),
    }
    mongo_store::list()
}

pub fn delete_connection(clients: &MongoClients, id: &str) -> Result<Vec<ConnectionView>, MongoError> {
    mongo_store::delete(id)?;
    clients.forget(id);
    mongo_store::list()
}

/// A connection let go without deleting it (`docs/68-mongo-lazy-connect.md`): its
/// client and its open finds dropped, made again from the saved URI on the next
/// call. The saved connection itself stays in the list.
pub fn disconnect(clients: &MongoClients, connection: &str) {
    clients.forget(connection);
}

/// The saved connection string, for the page's explicit «copy» only (`docs/68`):
/// the one place the raw URI crosses to the window, straight into the clipboard;
/// everywhere else the window sees the mask. Only a saved connection's id resolves.
pub fn connection_string(connection: &str) -> Result<String, MongoError> {
    let uri = mongo_store::uri(connection)?;
    Ok(secrecy::ExposeSecret::expose_secret(&uri).to_string())
}

/// The server's version — with the URI typed in the form, on a client made
/// for the test alone and gone after it, or with the saved one when none was typed.
pub fn test_connection(clients: &MongoClients, draft: ConnectionDraft) -> Result<String, MongoError> {
    let typed = draft.uri.as_deref().map(str::trim).filter(|uri| !uri.is_empty());
    match (typed, draft.id) {
        (Some(uri), _) => {
            mongo::validate_uri(uri)?;
            mongo_client::ping(&mongo_client::open(&secrecy::SecretString::from(uri))?)
        }
        (None, Some(id)) => mongo_client::ping(&client(clients, &id)?),
        (None, None) => Err(MongoError::BadUri("type a connection string to test".into())),
    }
}

/// The saved connection's client: its URI read from the sealed store only the first time.
fn client(clients: &MongoClients, connection: &str) -> Result<mongo_client::Client, MongoError> {
    clients.client(connection, || mongo_store::uri(connection))
}

pub fn databases(clients: &MongoClients, connection: &str) -> Result<Vec<DatabaseInfo>, MongoError> {
    mongo_client::databases(&client(clients, connection)?)
}

pub fn collections(clients: &MongoClients, connection: &str, database: &str) -> Result<Vec<CollectionInfo>, MongoError> {
    mongo_client::collections(&client(clients, connection)?, database)
}

pub fn find(clients: &MongoClients, target: &Target, request: &FindRequest) -> Result<FindPage, MongoError> {
    let spec = FindSpec {
        filter: mongo::parse_document(&request.filter, Shape::Filter)?,
        projection: mongo::parse_document(&request.projection, Shape::Projection)?,
        sort: mongo::parse_document(&request.sort, Shape::Sort)?,
        skip: request.skip,
        limit: request.limit.clamp(1, MAX_PAGE) as usize,
    };
    let client = client(clients, &target.connection)?;
    Ok(page(clients.find(Place { connection: &target.connection, client: &client }, &target.database, &target.collection, spec)?))
}

/// The page after the one that came with `next`.
pub fn find_more(clients: &MongoClients, next: u64) -> Result<FindPage, MongoError> {
    Ok(page(clients.find_more(next)?))
}

/// Every document the filter matches.
pub fn count(clients: &MongoClients, target: &Target, filter: &str) -> Result<u64, MongoError> {
    let filter = mongo::parse_document(filter, Shape::Filter)?;
    mongo_client::count(&client(clients, &target.connection)?, &target.database, &target.collection, filter)
}

fn page(found: Found) -> FindPage {
    FindPage { documents: found.documents.iter().map(view).collect(), next: found.next }
}

/// What a pipeline returned — or, for one that writes and was not said to, the
/// stage that would, with nothing run.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Aggregated {
    pub documents: Vec<DocumentView>,
    pub writes: Option<String>,
}

/// `writes`: run it even when a stage writes into a collection — the user was asked.
pub fn aggregate(clients: &MongoClients, target: &Target, pipeline: &str, writes: bool) -> Result<Aggregated, MongoError> {
    let stages = mongo::parse_pipeline(pipeline)?;
    let writing = mongo::writing_stage(&stages);
    if let Some(stage) = writing.filter(|_| !writes) {
        return Ok(Aggregated { documents: Vec::new(), writes: Some(stage.to_string()) });
    }
    let documents = mongo_client::aggregate(&client(clients, &target.connection)?, &target.database, &target.collection, stages, MAX_AGGREGATE, writing.is_none())?;
    Ok(Aggregated { documents: documents.iter().map(view).collect(), writes: None })
}

/// What an insert did: how many went in, and — refused part way — why, and the
/// documents still to go as text for the editor, so trying again does not
/// insert the first ones twice. All in but unconfirmed: why, and nothing to go.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Inserted {
    pub count: usize,
    /// Why it stopped, as a code the window translates — a sentence here would
    /// reach a Russian window in English.
    pub refused: Option<crate::domain::ui::ui_error::UiError>,
    pub rest: Option<String>,
}

/// `id`: the ObjectId the window showed beside a new document — a lone
/// document without an `_id` of its own gets it; an array makes one per document.
pub fn insert(clients: &MongoClients, target: &Target, text: &str, id: Option<&str>) -> Result<Inserted, MongoError> {
    let (documents, array) = mongo::parse_documents_as_written(text)?;
    let documents = with_id(documents, id, array);
    let kept = documents.clone();
    outcome(mongo_client::insert(&client(clients, &target.connection)?, &target.database, &target.collection, documents), kept)
}

/// A lone document with no `_id` own takes the one the window showed, first in
/// its fields; one that names its own keeps it, and an array is left alone —
/// even one of a single document, which parses to the same lone map.
fn with_id(mut documents: Vec<Map<String, Value>>, id: Option<&str>, array: bool) -> Vec<Map<String, Value>> {
    if array {
        return documents;
    }
    if let Some(id) = id.and_then(mongo::object_id) {
        if let [document] = documents.as_mut_slice() {
            if !document.contains_key("_id") {
                let mut with = Map::new();
                with.insert("_id".into(), id);
                with.extend(std::mem::take(document));
                *document = with;
            }
        }
    }
    documents
}

/// A refusal after some went in is not a failure of the call: the window is told what is in, and what is still to go.
fn outcome(inserted: Result<usize, MongoError>, kept: Vec<Map<String, Value>>) -> Result<Inserted, MongoError> {
    match inserted {
        Ok(count) => Ok(Inserted { count, refused: None, rest: None }),
        Err(refused @ MongoError::PartlyInserted { inserted, .. }) => Ok(refused_after(kept, inserted, refused)),
        Err(unconfirmed @ MongoError::Unconfirmed { inserted, .. }) => Ok(Inserted { count: inserted, refused: Some(unconfirmed.into()), rest: None }),
        Err(error) => Err(error),
    }
}

/// The documents from the one refused on, written as they are typed: one alone, or an array.
fn refused_after(documents: Vec<Map<String, Value>>, inserted: usize, refused: MongoError) -> Inserted {
    let mut rest: Vec<Value> = documents.into_iter().skip(inserted).map(Value::Object).collect();
    let rest = if rest.len() == 1 { rest.remove(0) } else { Value::Array(rest) };
    Inserted { count: inserted, refused: Some(refused.into()), rest: Some(mongo::to_shell(&rest)) }
}

/// The `_id` a card sent back, as [`DocumentView::id`] wrote it.
fn id_of(id: &str) -> Result<Value, MongoError> {
    serde_json::from_str(id).map_err(|e| MongoError::Server(format!("not an _id this page wrote: {e}")))
}

pub fn replace(clients: &MongoClients, target: &Target, id: &str, text: &str) -> Result<(), MongoError> {
    let replacement = mongo::parse_document(text, Shape::Document)?;
    if replacement.is_empty() {
        return Err(MongoError::WrongShape(Shape::ReplacementNeedsFields));
    }
    mongo_client::replace(&client(clients, &target.connection)?, &target.database, &target.collection, id_of(id)?, replacement)
}

pub fn set_fields(clients: &MongoClients, target: &Target, id: &str, changes: &[FieldChange]) -> Result<(), MongoError> {
    let update = mongo::set_fields(changes)?;
    mongo_client::update(&client(clients, &target.connection)?, &target.database, &target.collection, id_of(id)?, update)
}

pub fn delete(clients: &MongoClients, target: &Target, id: &str) -> Result<(), MongoError> {
    mongo_client::delete(&client(clients, &target.connection)?, &target.database, &target.collection, id_of(id)?)
}

pub fn indexes(clients: &MongoClients, target: &Target) -> Result<Vec<IndexView>, MongoError> {
    mongo_client::indexes(&client(clients, &target.connection)?, &target.database, &target.collection)
}

/// The new index's name.
pub fn create_index(clients: &MongoClients, target: &Target, keys: &str, unique: bool, name: Option<String>) -> Result<String, MongoError> {
    let keys = mongo::parse_document(keys, Shape::IndexKeys)?;
    if keys.is_empty() {
        return Err(MongoError::WrongShape(Shape::IndexKeysNeedOrder));
    }
    let name = name.map(|n| n.trim().to_string()).filter(|n| !n.is_empty());
    mongo_client::create_index(&client(clients, &target.connection)?, &target.database, &target.collection, keys, unique, name)
}

pub fn drop_index(clients: &MongoClients, target: &Target, name: &str) -> Result<(), MongoError> {
    mongo_client::drop_index(&client(clients, &target.connection)?, &target.database, &target.collection, name)
}

/// In a database not there yet, it makes that too: MongoDB has no empty database.
pub fn create_collection(clients: &MongoClients, target: &Target) -> Result<(), MongoError> {
    let (database, collection) = (target.database.trim(), target.collection.trim());
    if database.is_empty() || collection.is_empty() {
        return Err(MongoError::WrongShape(Shape::NewCollectionNeedsNames));
    }
    mongo_client::create_collection(&client(clients, &target.connection)?, database, collection)
}

pub fn drop_collection(clients: &MongoClients, target: &Target) -> Result<(), MongoError> {
    mongo_client::drop_collection(&client(clients, &target.connection)?, &target.database, &target.collection)
}

/// The agent's way to the servers (`docs/44-mongodb.md`, M-8): the page's own
/// reads, over the same clients. Which connections it may use, and that a
/// pipeline writes nowhere, the tool has checked.
pub struct Servers(pub Arc<MongoClients>);

impl MongoServers for Servers {
    fn connections(&self) -> Result<Vec<ConnectionView>, MongoError> {
        connections()
    }

    fn databases(&self, connection: &str) -> Result<Vec<DatabaseInfo>, MongoError> {
        databases(&self.0, connection)
    }

    fn collections(&self, connection: &str, database: &str) -> Result<Vec<CollectionInfo>, MongoError> {
        collections(&self.0, connection, database)
    }

    /// Closed once read: the model asks again with a narrower filter, not for the next page.
    // ponytail: through the page's table of open finds, so for that moment it holds one more — with 32 open, the page's oldest goes; a cursor of its own if that is ever seen.
    fn find(&self, target: &Target, spec: FindSpec) -> Result<Vec<Value>, MongoError> {
        let client = client(&self.0, &target.connection)?;
        let found = self.0.find(Place { connection: &target.connection, client: &client }, &target.database, &target.collection, spec)?;
        if let Some(next) = found.next {
            self.0.find_close(next);
        }
        Ok(found.documents)
    }

    fn count(&self, target: &Target, filter: Map<String, Value>) -> Result<u64, MongoError> {
        mongo_client::count(&client(&self.0, &target.connection)?, &target.database, &target.collection, filter)
    }

    fn aggregate(&self, target: &Target, stages: Vec<Map<String, Value>>, cap: usize) -> Result<Vec<Value>, MongoError> {
        mongo_client::aggregate(&client(&self.0, &target.connection)?, &target.database, &target.collection, stages, cap, true)
    }

    fn indexes(&self, target: &Target) -> Result<Vec<IndexView>, MongoError> {
        indexes(&self.0, target)
    }
}

fn view(document: &Value) -> DocumentView {
    DocumentView {
        id: document.get("_id").map(Value::to_string),
        text: mongo::to_shell(document),
        fields: document.as_object().map(mongo::fields).unwrap_or_default(),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::testing::with_app_dir;
    use serde_json::json;

    fn draft(id: Option<&str>, name: &str, uri: Option<&str>) -> ConnectionDraft {
        ConnectionDraft { id: id.map(str::to_string), name: name.into(), uri: uri.map(str::to_string), agent: false }
    }

    #[test]
    fn a_connection_is_added_renamed_given_a_new_uri_and_deleted() {
        with_app_dir("mongo-service-connections", || {
            let clients = MongoClients::default();
            let list = save_connection(&clients, draft(None, " Local ", Some(" mongodb://u:pw@localhost "))).unwrap();
            assert_eq!(list.len(), 1);
            let id = list[0].id.clone();
            assert_eq!((list[0].name.as_str(), list[0].address.as_str()), ("Local", "mongodb://u:•••@localhost"));
            // Whether its client is kept: one made again would ask for the URI.
            let kept = || clients.client(&id, || Err(MongoError::NoName)).is_ok();
            client(&clients, &id).unwrap();
            assert!(kept());

            // An edit with the URI left empty keeps it, and the client made from it.
            let list = save_connection(&clients, draft(Some(&id), "Dev", Some("  "))).unwrap();
            assert_eq!((list[0].name.as_str(), list[0].address.as_str()), ("Dev", "mongodb://u:•••@localhost"));
            assert!(kept());
            let list = save_connection(&clients, draft(Some(&id), "Dev", Some("mongodb+srv://c.example.net"))).unwrap();
            assert_eq!((list.len(), list[0].address.as_str()), (1, "mongodb+srv://c.example.net"));
            assert!(!kept(), "a new URI, a new client");

            // Back to a host the test does not look up, its client made again.
            save_connection(&clients, draft(Some(&id), "Dev", Some("mongodb://h2"))).unwrap();
            client(&clients, &id).unwrap();
            let other = save_connection(&clients, draft(None, "Other", Some("mongodb://h"))).unwrap()[1].id.clone();
            client(&clients, &other).unwrap();
            assert_eq!(delete_connection(&clients, &id).unwrap().len(), 1);
            assert!(!kept(), "a deleted connection's client goes");
            assert!(clients.client(&other, || Err(MongoError::NoName)).is_ok(), "the others' stay");
        });
    }

    #[test]
    fn disconnect_lets_the_client_go_but_keeps_the_connection_and_its_string() {
        with_app_dir("mongo-service-disconnect", || {
            let clients = MongoClients::default();
            let list = save_connection(&clients, draft(None, "Local", Some("mongodb://u:pw@localhost"))).unwrap();
            let id = list[0].id.clone();
            let other = save_connection(&clients, draft(None, "Other", Some("mongodb://h"))).unwrap()[1].id.clone();
            client(&clients, &id).unwrap();
            client(&clients, &other).unwrap();
            let kept = || clients.client(&id, || Err(MongoError::NoName)).is_ok();
            assert!(kept());

            disconnect(&clients, &id);
            assert!(!kept(), "a disconnected connection's client goes");
            assert!(clients.client(&other, || Err(MongoError::NoName)).is_ok(), "the others' stay");
            // The connection itself stays, and its string is what was saved — unmasked,
            // for the copy action alone.
            assert_eq!(connections().unwrap().len(), 2);
            assert_eq!(connection_string(&id).unwrap(), "mongodb://u:pw@localhost");
            // A client is made again from the saved URI on the next call.
            client(&clients, &id).unwrap();
            assert!(kept());
            assert!(connection_string("nope").is_err(), "only a saved id resolves");
        });
    }

    #[test]
    fn the_agent_box_is_saved_with_a_new_uri_and_without_one() {
        with_app_dir("mongo-service-agent", || {
            let clients = MongoClients::default();
            let open = |id: Option<&str>, uri: Option<&str>| ConnectionDraft { agent: true, ..draft(id, "Local", uri) };
            let id = save_connection(&clients, open(None, Some("mongodb://h"))).unwrap()[0].id.clone();
            assert!(connections().unwrap()[0].agent);
            assert!(!save_connection(&clients, draft(Some(&id), "Local", None)).unwrap()[0].agent, "unticked with the URI kept");
            assert!(save_connection(&clients, open(Some(&id), None)).unwrap()[0].agent, "ticked with the URI kept");
            assert!(!save_connection(&clients, draft(Some(&id), "Local", Some("mongodb://h2"))).unwrap()[0].agent, "unticked with a new URI");
        });
    }

    #[test]
    fn a_draft_without_what_it_needs_is_refused_before_anything_is_saved() {
        with_app_dir("mongo-service-refused", || {
            assert!(matches!(save_connection(&MongoClients::default(), draft(None, " ", Some("mongodb://h"))), Err(MongoError::NoName)));
            assert!(matches!(save_connection(&MongoClients::default(), draft(None, "A", None)), Err(MongoError::BadUri(_))));
            assert!(matches!(save_connection(&MongoClients::default(), draft(None, "A", Some("http://h"))), Err(MongoError::BadUri(_))));
            let password_cut = save_connection(&MongoClients::default(), draft(None, "A", Some("mongodb://h/?tlsCertificateKeyFilePassword=pa&hunter2=x")));
            assert!(matches!(&password_cut, Err(MongoError::BadUri(m)) if !m.contains("hunter2")), "{password_cut:?}");
            assert!(matches!(save_connection(&MongoClients::default(), draft(Some("gone"), "A", None)), Err(MongoError::NoConnection(_))));
            assert!(connections().unwrap().is_empty());
            let clients = MongoClients::default();
            assert!(matches!(test_connection(&clients, draft(None, "", None)), Err(MongoError::BadUri(_))));
            assert!(matches!(test_connection(&clients, draft(None, "", Some("localhost"))), Err(MongoError::BadUri(_))));
            assert!(matches!(test_connection(&clients, draft(Some("gone"), "", None)), Err(MongoError::NoConnection(_))));
        });
    }

    /// The query bar's text is read before the server is asked: a mistake is
    /// the page's to show, with where it is.
    #[test]
    fn a_bad_query_is_refused_with_its_place_before_the_server_is_asked() {
        with_app_dir("mongo-service-query", || {
            let id = save_connection(&MongoClients::default(), draft(None, "A", Some("mongodb://127.0.0.1:1"))).unwrap()[0].id.clone();
            let target = Target { connection: id, database: "d".into(), collection: "c".into() };
            let clients = MongoClients::default();
            let request = FindRequest { filter: "{ a: }".into(), ..Default::default() };
            // The box it was typed in says what it was; the refusal says where and what.
            let refused = find(&clients, &target, &request).unwrap_err().to_string();
            assert_eq!(refused, "line 1, column 6: unexpected '}'", "{refused}");
            let request = FindRequest { sort: "[1]".into(), ..Default::default() };
            assert_eq!(find(&clients, &target, &request).unwrap_err().to_string(), "a sort must be one document");
            assert_eq!(aggregate(&clients, &target, "[1]", false).unwrap_err().to_string(), "a pipeline must be an array of stages");
            // One that writes waits to be said so, and no server is asked; said so, it goes on — here to a connection not there.
            let gone = Target { connection: "gone".into(), ..target.clone() };
            assert_eq!(aggregate(&clients, &gone, "[{ $match: {} }, { $out: 'copy' }]", false).unwrap(), Aggregated { documents: Vec::new(), writes: Some("$out".into()) });
            assert!(matches!(aggregate(&clients, &gone, "{ $merge: 'copy' }", true), Err(MongoError::NoConnection(_))));
            assert!(matches!(aggregate(&clients, &gone, "[{ $match: {} }]", false), Err(MongoError::NoConnection(_))), "one that only reads runs");
            assert!(insert(&clients, &target, "[]", None).unwrap_err().to_string().starts_with("documents must be"));
            assert!(replace(&clients, &target, "1", "{}").unwrap_err().to_string().contains("delete the document to remove it"));
            assert!(create_index(&clients, &target, "", false, None).unwrap_err().to_string().contains("a field and its order"));
            let unnamed = Target { collection: " ".into(), ..target.clone() };
            assert!(create_collection(&clients, &unnamed).is_err());
        });
    }

    /// The window shows the `_id` of a new document beside the editor: it is
    /// the one stored, unless the document names its own or is an array.
    #[test]
    fn a_single_document_without_an_id_takes_the_one_shown_beside_the_editor() {
        let id = "65f0a1b2c3d4e5f6a7b8c9d0";
        let with_given_id = |text: &str, id: Option<&str>| {
            let (documents, array) = mongo::parse_documents_as_written(text).unwrap();
            with_id(documents, id, array)
        };
        let given = with_given_id("{ name: 'a' }", Some(id));
        assert_eq!(given[0].get("_id"), Some(&json!({ "$oid": id })));
        assert_eq!(given[0].keys().next().map(String::as_str), Some("_id"), "first in its fields, as MongoDB writes it");
        let own = mongo::parse_documents("{ _id: 1, name: 'a' }").unwrap();
        assert_eq!(with_given_id("{ _id: 1, name: 'a' }", Some(id)), own, "its own _id stays");
        let list = mongo::parse_documents("[{ name: 'a' }, { name: 'b' }]").unwrap();
        assert_eq!(with_given_id("[{ name: 'a' }, { name: 'b' }]", Some(id)), list, "an array makes an id per document");
        // One document in an array is still an array: it is not the one written alone.
        let one = mongo::parse_documents("[{ name: 'a' }]").unwrap();
        assert_eq!(with_given_id("[{ name: 'a' }]", Some(id)), one, "an array of one is left alone too");
        assert_eq!(with_given_id("{ name: 'a' }", Some("nope")), mongo::parse_documents("{ name: 'a' }").unwrap(), "a malformed id is not one");
        assert_eq!(with_given_id("{ name: 'a' }", None), mongo::parse_documents("{ name: 'a' }").unwrap(), "none shown, none given");
    }

    #[test]
    fn an_insert_refused_part_way_leaves_the_rest_to_try_again() {
        let documents = mongo::parse_documents("[{ name: 'a' }, { name: 'b', n: NumberLong(2) }, { name: 'c' }]").unwrap();
        let after = outcome(Err(MongoError::PartlyInserted { inserted: 1, total: 3, reason: "dup".into() }), documents.clone()).unwrap();
        // The window gets the code, not a sentence it cannot translate.
        assert_eq!(after.count, 1);
        let refused = after.refused.expect("a refusal");
        assert_eq!(refused.code, "mongo.partly_inserted");
        assert_eq!(refused.params.get("inserted").map(String::as_str), Some("1"));
        assert_eq!(after.rest.as_deref(), Some("[\n  {\n    name: \"b\",\n    n: NumberLong(2)\n  },\n  {\n    name: \"c\"\n  }\n]"));
        let one = refused_after(documents, 2, MongoError::Gone);
        assert_eq!(one.rest.as_deref(), Some("{\n  name: \"c\"\n}"), "one left is one document");
        // All in, the write concern not met: they stay in, and nothing is left to insert again.
        let unconfirmed = outcome(Err(MongoError::Unconfirmed { inserted: 3, reason: "w".into() }), Vec::new()).unwrap();
        assert_eq!((unconfirmed.count, unconfirmed.rest), (3, None));
        assert!(unconfirmed.refused.is_some_and(|e| e.code == "mongo.unconfirmed"));
        assert!(matches!(outcome(Err(MongoError::Gone), Vec::new()), Err(MongoError::Gone)), "none went in: the call failed");
        assert_eq!(outcome(Ok(2), Vec::new()).unwrap(), Inserted { count: 2, refused: None, rest: None });
    }

    #[test]
    fn a_document_shows_as_mongosh_text_with_its_id_kept_for_the_way_back() {
        let shown = view(&json!({ "_id": { "$oid": "65f0a1b2c3d4e5f6a7b8c9d0" }, "n": { "$numberLong": "7" } }));
        assert_eq!(shown.id.as_deref(), Some(r#"{"$oid":"65f0a1b2c3d4e5f6a7b8c9d0"}"#));
        // An embedded _id comes back in its own order, integer-like keys included.
        let embedded = view(&json!({ "_id": { "2": { "$numberInt": "1" }, "1": { "$numberInt": "2" } } })).id.unwrap();
        assert_eq!(id_of(&embedded).unwrap().as_object().unwrap().keys().collect::<Vec<_>>(), ["2", "1"]);
        assert!(matches!(id_of("{ not json"), Err(MongoError::Server(m)) if m.starts_with("not an _id")));
        assert_eq!(shown.text, "{\n  _id: ObjectId(\"65f0a1b2c3d4e5f6a7b8c9d0\"),\n  n: NumberLong(7)\n}");
        assert_eq!(view(&json!({ "total": 3 })).id, None);
    }

    /// The agent's reads on a real server, at `KIBO_MONGO_URI` as
    /// `infra::mongo::mongo_client`'s: a find leaves nothing open, a sample comes back.
    #[test]
    #[ignore = "needs a MongoDB server — set KIBO_MONGO_URI"]
    fn live_server_for_the_agent() {
        with_app_dir("mongo-service-live", || {
            let uri = std::env::var("KIBO_MONGO_URI").unwrap_or_else(|_| "mongodb://localhost:27017".into());
            let clients = Arc::new(MongoClients::default());
            let id = save_connection(&clients, ConnectionDraft { agent: true, ..draft(None, "Live", Some(&uri)) }).unwrap()[0].id.clone();
            let servers = Servers(clients.clone());
            let collection = format!("agent_{}", uuid::Uuid::new_v4().simple());
            let target = Target { connection: id.clone(), database: "kibo_live_test".into(), collection: collection.clone() };
            insert(&clients, &target, "[{ n: 1 }, { n: 2 }, { n: 3 }]", None).unwrap();

            let sort = mongo::parse_document("{ n: 1 }", Shape::Sort).unwrap();
            let found = servers.find(&target, FindSpec { sort, limit: 2, ..Default::default() }).unwrap();
            assert_eq!(found.len(), 2);
            assert!(matches!(clients.find_more(0), Err(MongoError::FindClosed)), "nothing left open");
            assert_eq!(servers.count(&target, Map::new()).unwrap(), 3);
            let sample = Map::from_iter([("$sample".to_string(), json!({ "size": 100 }))]);
            assert_eq!(servers.aggregate(&target, vec![sample], 100).unwrap().len(), 3);
            assert!(servers.collections(&id, "kibo_live_test").unwrap().iter().any(|c| c.name == collection));
            assert!(servers.connections().unwrap()[0].agent);
            drop_collection(&clients, &target).unwrap();
        });
    }
}
