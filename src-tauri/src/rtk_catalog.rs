//! Offline checks for the inputs to command compression, before the interpreter runs.
use sha2::{Digest, Sha256};
use std::{collections::BTreeMap, fs, path::Path};

const ROOT: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/vendor/rtk-filters");

fn sha256(bytes: Vec<u8>) -> String {
    Sha256::digest(bytes)
        .iter()
        .map(|b| format!("{b:02x}"))
        .collect()
}

#[test]
fn pinned_catalog_matches_the_reviewed_upstream_bytes() {
    let root = Path::new(ROOT);
    let manifest: serde_json::Value =
        serde_json::from_slice(include_bytes!("../vendor/rtk-filters/manifest.json")).unwrap();
    let notice = include_str!("../vendor/rtk-filters/NOTICE");
    for key in ["tag", "commit"] {
        assert!(notice.contains(manifest[key].as_str().unwrap()));
    }
    let mut hashes = BTreeMap::new();
    let hash = |path| sha256(fs::read(path).unwrap());
    hashes.insert("LICENSE".to_owned(), hash(root.join("LICENSE")));
    for file in fs::read_dir(root.join("filters")).unwrap() {
        let file = file.unwrap();
        let name = file.file_name().into_string().unwrap();
        assert!(name.ends_with(".toml"));
        hashes.insert(format!("filters/{name}"), hash(file.path()));
    }
    assert_eq!(manifest["hashes"], serde_json::json!(hashes));
    let digest = sha256(serde_json::to_vec(&hashes).unwrap());
    assert!(include_str!("../../scripts/sync-rtk-filters.ts").contains(&digest));
}

#[test]
fn every_filter_has_named_input_and_expected_output_examples() {
    let mut filters = 0;
    let mut examples = 0;
    for file in fs::read_dir(Path::new(ROOT).join("filters")).unwrap() {
        let path = file.unwrap().path();
        let name = path.file_stem().unwrap().to_str().unwrap();
        let text = fs::read_to_string(&path).unwrap();
        let doc = text
            .parse::<toml::Table>()
            .unwrap_or_else(|e| panic!("{name}: {e}"));
        assert_eq!(doc["filters"].as_table().unwrap().len(), 1, "{name}");
        assert!(doc["filters"][name]["match_command"].is_str(), "{name}");
        assert_eq!(doc["tests"].as_table().unwrap().len(), 1, "{name}");
        let cases = doc["tests"][name].as_array().unwrap();
        assert!(!cases.is_empty(), "{name}");
        for case in cases {
            for field in ["name", "input", "expected"] {
                assert!(case[field].is_str(), "{name}: {field}");
            }
            assert!(!case["name"].as_str().unwrap().is_empty(), "{name}");
        }
        filters += 1;
        examples += cases.len();
    }
    assert_eq!((filters, examples), (62, 151));
}
