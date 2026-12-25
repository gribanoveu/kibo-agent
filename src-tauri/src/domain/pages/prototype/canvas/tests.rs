use super::*;

fn read(json: &str) -> Result<Canvas, CanvasError> {
    Canvas::read(Some(json), None).map(Option::unwrap)
}

#[test]
fn mobile_keeps_order_and_derives_the_module_from_the_id() {
    let canvas = read(
        r#"{"kind":"mobile","frames":[
            {"id":"start-1","title":"Вход","statusBar":"light"},
            {"id":"account","title":"Профиль"},
            {"id":"cart","title":"Корзина","statusBar":"dark"}
        ]}"#,
    )
    .unwrap();
    assert_eq!(canvas.kind, Kind::Mobile);
    assert_eq!(canvas.frames.len(), 3);
    assert_eq!(canvas.frames[0].title, "Вход");
    assert_eq!(canvas.frames[0].source, Source::Module("frames/start-1.jsx".into()));
    assert_eq!(canvas.frames[0].status_bar, Some(StatusBar::Light));
    assert_eq!(canvas.frames[1].id, "account");
    assert_eq!(canvas.frames[1].title, "Профиль");
    assert_eq!(canvas.frames[1].status_bar, None);
    assert_eq!(canvas.frames[2].status_bar, Some(StatusBar::Dark));
}

#[test]
fn filenames_must_be_portable_and_distinct() {
    for id in ["", ".", "..", "../x", "a/b", "a\\b", "a:b", "a.jsx", "con", "Com1", "LPT9"] {
        let doc = serde_json::json!({"kind":"web","frames":[{"id":id,"title":"A"}]});
        assert!(matches!(read(&doc.to_string()), Err(CanvasError::InvalidId(_))), "{id}");
    }
    for other in ["home", "Home"] {
        let doc = serde_json::json!({"kind":"web","frames":[
            {"id":"home","title":"A"}, {"id":other,"title":"B"}
        ]});
        assert!(matches!(read(&doc.to_string()), Err(CanvasError::Duplicate(_))));
    }
}

#[test]
fn invalid_documents_explain_what_to_fix() {
    assert!(matches!(read(r#"{"kind":"deck","frames":[]}"#), Err(CanvasError::Empty)));
    assert!(matches!(
        read(r#"{"kind":"web","frames":[{"id":"a","title":" "}]}"#),
        Err(CanvasError::MissingTitle(_))
    ));
    assert!(matches!(
        read(r#"{"kind":"deck","frames":[{"id":"a","title":"A","statusBar":"dark"}]}"#),
        Err(CanvasError::UnexpectedStatusBar(_))
    ));
    assert!(matches!(
        read(r#"{"kind":"web","frames":[{"id":"a","title":"A","path":"x"}]}"#),
        Err(CanvasError::Json(_))
    ));
}

#[test]
fn only_absence_falls_back_to_the_last_page() {
    assert!(Canvas::read(None, None).unwrap().is_none());
    let last = Manifest::presented(None, "Old", "pages/home.html", 1, "now");
    let canvas = Canvas::read(None, Some(&last)).unwrap().unwrap();
    assert_eq!(canvas.kind, Kind::Web);
    assert_eq!(canvas.frames.len(), 1);
    assert_eq!(canvas.frames[0].title, "Old");
    assert_eq!(canvas.frames[0].status_bar, None);
    assert_eq!(canvas.frames[0].source, Source::Html(last.page.clone()));
    assert!(canvas.links(&BTreeMap::new(), None).edges.unwrap().is_empty());
    assert!(matches!(Canvas::read(Some("{"), Some(&last)), Err(CanvasError::Json(_))));
}

fn module(imports: &[&str], gotos: &[&str]) -> Module {
    Module {
        imports: imports.iter().map(|s| s.to_string()).collect(),
        gotos: gotos.iter().map(|s| s.to_string()).collect(),
    }
}

#[test]
fn shared_links_are_transitive_deduplicated_and_cycle_safe() {
    let canvas = read(
        r#"{"kind":"web","frames":[
        {"id":"a","title":"A"},{"id":"b","title":"B"},{"id":"c","title":"C"}
    ]}"#,
    )
    .unwrap();
    let modules = BTreeMap::from([
        ("frames/a.jsx".into(), module(&["../components/menu.jsx"], &["c", "b"])),
        ("frames/b.jsx".into(), module(&["../components/menu.jsx"], &[])),
        ("frames/c.jsx".into(), Module::default()),
        ("components/menu.jsx".into(), module(&["./items.jsx", "react", "motion/react-sync"], &[])),
        ("components/items.jsx".into(), module(&["./menu.jsx", "lucide-react", "chart.js", "react-chartjs-2", "core-ds"], &["c"])),
    ]);
    let edges = canvas.links(&modules, Some("core-ds")).edges.unwrap();
    let pairs: Vec<_> = edges.iter().map(|e| (e.from.as_str(), e.to.as_str())).collect();
    assert_eq!(pairs, [("a", "b"), ("a", "c"), ("b", "c")]);
    assert!(matches!(canvas.links(&modules, None).edges.unwrap_err().as_slice(),
        [LinkError::InvalidImport { specifier, .. }] if specifier == "core-ds"));
}

#[test]
fn imports_are_relative_to_the_importer_and_cannot_leave_the_canvas() {
    for specifier in [
        "../../outside.jsx",
        "https://example.com/a.jsx",
        "/root.jsx",
        "other.jsx",
        "./a.js",
        "./x%2fy.jsx",
        "./a\\b.jsx",
        "./a?b.jsx",
        "./a#b.jsx",
        "./a:b.jsx",
        "./a\nb.jsx",
        ".//x.jsx",
        "react/dom",
        "./a.jsx/.",
    ] {
        assert_eq!(relative_module("frames/a.jsx", specifier), None, "{specifier}");
    }
    assert_eq!(
        relative_module("components/nav/menu.jsx", ".././ui.jsx").as_deref(),
        Some("components/ui.jsx")
    );
}

#[test]
fn all_bad_references_are_reported_with_their_sources() {
    let canvas = read(r#"{"kind":"mobile","frames":[{"id":"a","title":"A"}]}"#).unwrap();
    let path = "components/unused.jsx".to_string();
    let modules = BTreeMap::from([(path.clone(), module(&["./ui.jsx", "fs"], &["A"]))]);
    assert_eq!(
        canvas.links(&modules, None).edges.unwrap_err(),
        [
            LinkError::MissingModule { path: path.clone(), target: "components/ui.jsx".into() },
            LinkError::InvalidImport { path: path.clone(), specifier: "fs".into() },
            LinkError::MissingFrame { path, target: "A".into() },
            LinkError::MissingModule { path: "canvas.json".into(), target: "frames/a.jsx".into() },
        ]
    );
}

#[test]
fn slides_ignore_gotos_but_still_validate_imports() {
    let canvas = read(r#"{"kind":"deck","frames":[{"id":"a","title":"A"}]}"#).unwrap();
    assert_eq!(
        canvas.links(&BTreeMap::new(), None).edges.unwrap_err(),
        [LinkError::MissingModule { path: "canvas.json".into(), target: "frames/a.jsx".into() }]
    );
    let mut modules = BTreeMap::from([("frames/a.jsx".into(), module(&[], &["unknown"]))]);
    assert!(canvas.links(&modules, None).edges.unwrap().is_empty());
    modules.insert("frames/a.jsx".into(), module(&["missing"], &[]));
    assert!(matches!(
        canvas.links(&modules, None).edges.unwrap_err().as_slice(),
        [LinkError::InvalidImport { .. }]
    ));
}

#[test]
fn positions_preserve_slide_order_and_wrap_screens_after_four() {
    assert_eq!(Kind::Deck.size(), (1920, 1080));
    assert_eq!(Kind::Deck.position(5), (9800, 0));
    assert_eq!(Kind::Mobile.position(0), (0, 0));
    assert_eq!(Kind::Mobile.position(5), (430, 884));
    assert_eq!(Kind::Web.position(4).1 - 36, 900 + 40);
    assert_eq!(Kind::Web.position(11), (4440, 1952));
}

#[test]
fn portable_ids_leave_room_for_the_extension() {
    assert!(valid_id(&"a".repeat(251)));
    assert!(!valid_id(&"a".repeat(252)));
    assert!(valid_id("A_b-9"));
    assert!(!valid_id("данные"));
}
