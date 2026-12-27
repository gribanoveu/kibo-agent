//! tinyasr for dictation (`docs/93-tinyasr-dictation.md`): the en-ru-uk model,
//! its own Silero VAD (v5 — not the sherpa copy in `models/meeting`) and tinylid
//! for the spoken language, from `models/tinyasr/`. Loaded here for
//! `dictation_sidecar`; meetings stay on GigaAM (`speech.rs`).

use std::path::{Path, PathBuf};

use crate::domain::chat::dictation::DictationError;

/// The files `scripts/fetch-meeting-models.ts` puts in `models/tinyasr/`.
pub const MODEL_FILES: [&str; 3] = ["en-ru-uk.tzf", "silero_vad.onnx", "tinylid.bin"];

/// More is slower on an M4: the rest are efficiency cores (docs/36), as for GigaAM.
const MAX_THREADS: usize = 4;

/// The bundled models, or the source tree's in a dev build — as
/// `speech::models_dir`: a release has only its bundle, and a bundle without
/// the models says so rather than finding them elsewhere.
pub fn models_dir(resource_dir: Option<&Path>) -> PathBuf {
    let bundled = resource_dir.map(|dir| dir.join("models").join("tinyasr"));
    #[cfg(debug_assertions)]
    let bundled = bundled.filter(|dir| has_models(dir)).or_else(|| Some(Path::new(env!("CARGO_MANIFEST_DIR")).join("models").join("tinyasr")));
    bundled.unwrap_or_default()
}

pub fn has_models(dir: &Path) -> bool {
    MODEL_FILES.iter().all(|f| dir.join(f).is_file())
}

fn threads() -> usize {
    std::thread::available_parallelism().map_or(1, |n| n.get()).min(MAX_THREADS)
}

/// The recognizer and the language detector, loaded once per process.
pub struct Loaded {
    pub asr: tinyasr::Models,
    pub lid: tinyasr::lid::Model,
}

/// Dictation's three models, from `models`. The VAD tinylid hears speech through
/// is the same file the recognizer's sessions use.
pub fn load(models: &Path) -> Result<Loaded, DictationError> {
    if !has_models(models) {
        return Err(DictationError::ModelsMissing);
    }
    let mut asr = tinyasr::Models::load_file(models.join(MODEL_FILES[0]), models.join(MODEL_FILES[1])).map_err(|_| DictationError::ModelFailed("tinyasr"))?;
    asr.set_threads(threads());
    let mut lid = tinyasr::lid::Model::from_file(models.join(MODEL_FILES[2])).map_err(|_| DictationError::ModelFailed("tinylid"))?;
    let vad = std::fs::read(models.join(MODEL_FILES[1])).map_err(|_| DictationError::ModelFailed("tinylid"))?;
    lid.set_vad(&vad).map_err(|_| DictationError::ModelFailed("tinylid"))?;
    lid.set_threads(threads());
    Ok(Loaded { asr, lid })
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The names the fetch script puts in the bundle, pinned: a rename on one
    /// side without the other is a build that finds no models.
    #[test]
    fn the_bundle_names_are_what_the_fetch_script_puts() {
        assert_eq!(MODEL_FILES, ["en-ru-uk.tzf", "silero_vad.onnx", "tinylid.bin"]);
    }

    /// Every file counts: a bundle missing one is not a bundle, or a release
    /// would look for the rest on the machine that built it.
    #[test]
    fn a_bundle_missing_a_file_is_not_a_bundle() {
        let dir = crate::testing::temp_dir("tinyasr-partial");
        std::fs::create_dir_all(&dir).unwrap();
        MODEL_FILES[..MODEL_FILES.len() - 1].iter().for_each(|f| std::fs::write(dir.join(f), "").unwrap());
        assert!(!has_models(&dir));
        std::fs::write(dir.join(MODEL_FILES[MODEL_FILES.len() - 1]), "").unwrap();
        assert!(has_models(&dir));
    }

    #[test]
    fn the_bundle_is_where_the_models_are_and_only_a_dev_build_looks_further() {
        let bundle = crate::testing::temp_dir("tinyasr-bundle");
        let models = bundle.join("models").join("tinyasr");
        std::fs::create_dir_all(&models).unwrap();
        MODEL_FILES.iter().for_each(|f| std::fs::write(models.join(f), "").unwrap());
        assert_eq!(models_dir(Some(&bundle)), models, "the bundle's, when it has them");
        let empty = crate::testing::temp_dir("tinyasr-bundle-empty");
        let source = Path::new(env!("CARGO_MANIFEST_DIR")).join("models").join("tinyasr");
        let fallback = if cfg!(debug_assertions) { source } else { empty.join("models").join("tinyasr") };
        assert_eq!(models_dir(Some(&empty)), fallback);
    }

    #[test]
    fn models_missing_is_said_not_crashed_on() {
        let dir = crate::testing::temp_dir("tinyasr-missing");
        assert_eq!(load(&dir).err(), Some(DictationError::ModelsMissing));
    }

    /// Files that are not models fail as a named model, not a panic: the
    /// sidecar reports it and the window shows the error.
    #[test]
    fn a_bundle_of_garbage_fails_as_a_model() {
        let dir = crate::testing::temp_dir("tinyasr-garbage");
        std::fs::create_dir_all(&dir).unwrap();
        MODEL_FILES.iter().for_each(|f| std::fs::write(dir.join(f), "not a model").unwrap());
        assert_eq!(load(&dir).err(), Some(DictationError::ModelFailed("tinyasr")));
    }

    #[test]
    fn threads_are_capped_at_the_performance_cores() {
        assert!(threads() >= 1 && threads() <= MAX_THREADS);
    }

    /// The real models load and know their languages. Needs the fetched bundle
    /// (`bun scripts/fetch-meeting-models.ts`); ignored by default, as the
    /// embedding model's tests are.
    #[test]
    #[ignore]
    fn tinyasr_live_loads_the_bundle() {
        let dir = Path::new(env!("CARGO_MANIFEST_DIR")).join("models").join("tinyasr");
        let loaded = load(&dir).expect("the fetched bundle loads");
        let langs = loaded.asr.langs();
        assert!(langs.contains(&"ru") && langs.contains(&"en"), "the model's languages: {langs:?}");
        assert!(!loaded.lid.languages().is_empty(), "tinylid knows languages");
        assert!(loaded.lid.has_vad(), "tinylid hears speech through the VAD, not the raw sound");
    }

    /// A corrupted tinylid fails as tinylid, not as the recognizer: the asr and
    /// VAD beside it are real, so the load reaches the detector. Needs the
    /// fetched bundle; the default run cannot reach this branch without models.
    #[test]
    #[ignore]
    fn tinyasr_live_a_broken_tinylid_is_named() {
        let bundle = Path::new(env!("CARGO_MANIFEST_DIR")).join("models").join("tinyasr");
        let dir = crate::testing::temp_dir("tinyasr-broken-lid");
        std::fs::create_dir_all(&dir).unwrap();
        MODEL_FILES.iter().for_each(|f| {
            std::fs::copy(bundle.join(f), dir.join(f)).unwrap();
        });
        std::fs::write(dir.join(MODEL_FILES[2]), "not a model").unwrap();
        assert_eq!(load(&dir).err(), Some(DictationError::ModelFailed("tinylid")));
    }
}
