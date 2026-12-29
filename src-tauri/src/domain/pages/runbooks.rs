//! Runbooks (`docs/21-kubernetes-mode.md`, decision 7) and style guides for
//! the Prototype role (`docs/87-prototype-style-guides.md`): a short note on
//! how one kind of failure is taken apart, or how one kind of page is built
//! here — its cue, what to check and do, and what not to do. The role's
//! prompt lists their names and cues; the text is read with `kubeRunbook` or
//! `styleGuide` when the cue is seen. The app's own are compiled in; the
//! user's replace them by name.

use serde::Serialize;

use crate::domain::chat::chat_role::ChatRole;

/// The most of a cue the prompt carries: a line, not a paragraph.
const CUE_MOST: usize = 200;

/// Which shelf a set of notes lives on: the role that reads it, the folder
/// under `runbooks/`, and the marker its files put the cue behind (`Sign:` for
/// a failure, `When:` for a brief).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Shelf {
    Kubernetes,
    Prototype,
}

/// What a prototype guide is for: what the page must do (a genre), or how it
/// looks (a direction). A runbook has none.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Family {
    Genre,
    Direction,
}

/// One note the app ships.
pub struct BuiltIn {
    pub name: &'static str,
    pub family: Option<Family>,
    pub text: &'static str,
}

const KUBERNETES: &[BuiltIn] = &[
    BuiltIn { name: "crashloop", family: None, text: include_str!("../../../runbooks/kubernetes/crashloop.md") },
    BuiltIn { name: "image-pull", family: None, text: include_str!("../../../runbooks/kubernetes/image-pull.md") },
    BuiltIn { name: "pending", family: None, text: include_str!("../../../runbooks/kubernetes/pending.md") },
    BuiltIn { name: "oom-killed", family: None, text: include_str!("../../../runbooks/kubernetes/oom-killed.md") },
    BuiltIn { name: "probes", family: None, text: include_str!("../../../runbooks/kubernetes/probes.md") },
    BuiltIn { name: "network", family: None, text: include_str!("../../../runbooks/kubernetes/network.md") },
    BuiltIn { name: "spring-boot", family: None, text: include_str!("../../../runbooks/kubernetes/spring-boot.md") },
];

// Genres first, directions after: the listing prints the table in order, and
// a guide is read as one of each.
const PROTOTYPE: &[BuiltIn] = &[
    BuiltIn { name: "landing", family: Some(Family::Genre), text: include_str!("../../../runbooks/prototype/landing.md") },
    BuiltIn { name: "dashboard", family: Some(Family::Genre), text: include_str!("../../../runbooks/prototype/dashboard.md") },
    BuiltIn { name: "ecommerce", family: Some(Family::Genre), text: include_str!("../../../runbooks/prototype/ecommerce.md") },
    BuiltIn { name: "mobile-app", family: Some(Family::Genre), text: include_str!("../../../runbooks/prototype/mobile-app.md") },
    BuiltIn { name: "onboarding", family: Some(Family::Genre), text: include_str!("../../../runbooks/prototype/onboarding.md") },
    BuiltIn { name: "pitch-deck", family: Some(Family::Genre), text: include_str!("../../../runbooks/prototype/pitch-deck.md") },
    BuiltIn { name: "report-deck", family: Some(Family::Genre), text: include_str!("../../../runbooks/prototype/report-deck.md") },
    BuiltIn { name: "editorial", family: Some(Family::Direction), text: include_str!("../../../runbooks/prototype/editorial.md") },
    BuiltIn { name: "brutalist", family: Some(Family::Direction), text: include_str!("../../../runbooks/prototype/brutalist.md") },
    BuiltIn { name: "luxury", family: Some(Family::Direction), text: include_str!("../../../runbooks/prototype/luxury.md") },
    BuiltIn { name: "playful", family: Some(Family::Direction), text: include_str!("../../../runbooks/prototype/playful.md") },
    BuiltIn { name: "industrial", family: Some(Family::Direction), text: include_str!("../../../runbooks/prototype/industrial.md") },
    BuiltIn { name: "retro-futuristic", family: Some(Family::Direction), text: include_str!("../../../runbooks/prototype/retro-futuristic.md") },
    BuiltIn { name: "minimal", family: Some(Family::Direction), text: include_str!("../../../runbooks/prototype/minimal.md") },
    BuiltIn { name: "maximalist", family: Some(Family::Direction), text: include_str!("../../../runbooks/prototype/maximalist.md") },
];

impl Shelf {
    /// Every shelf there is — a new one is listed here, and the Catalog's
    /// runbook roles are held to this list by a test.
    pub const ALL: [Shelf; 2] = [Self::Kubernetes, Self::Prototype];

    /// The shelf a role or a catalog entry names by its folder, `None` for
    /// anything else.
    pub fn parse(name: &str) -> Option<Self> {
        match name {
            "kubernetes" => Some(Self::Kubernetes),
            "prototype" => Some(Self::Prototype),
            _ => None,
        }
    }

    /// The folder under `runbooks/`, and the role the shelf is for.
    pub fn name(self) -> &'static str {
        match self {
            Self::Kubernetes => "kubernetes",
            Self::Prototype => "prototype",
        }
    }

    /// What the cue line of a note of this shelf starts with.
    fn marker(self) -> &'static str {
        match self {
            Self::Kubernetes => "Sign:",
            Self::Prototype => "When:",
        }
    }

    fn built_in(self) -> &'static [BuiltIn] {
        match self {
            Self::Kubernetes => KUBERNETES,
            Self::Prototype => PROTOTYPE,
        }
    }

    fn listing_intro(self) -> &'static str {
        match self {
            Self::Kubernetes => {
                "Runbooks — how this kind of failure is taken apart here, step by step and with your tools. When you see a \
                 sign below, read its runbook with kubeRunbook before you dig, and follow it; read one once per conversation. \
                 Those marked (the user's) are this company's own and outrank what you know in general."
            }
            Self::Prototype => {
                "Style guides — how this kind of page is built here: what it is made of, the type and tokens that carry it, \
                 what to animate, and the moves to avoid. Before the first file read one genre guide for what the page must \
                 do and one direction guide for the look you settled on, both with styleGuide, and follow them — the direction \
                 decides the palette, the type pair and the composition, not a default. If none of the directions fits this \
                 brief, settle your own direction the same way. Those marked (the user's) are this company's own and \
                 outrank what you know in general."
            }
        }
    }
}

/// The shelf a role reads: the Kubernetes role its runbooks, the Prototype role
/// its style guides, and a role with no reading tool none. A test holds this
/// to the tools the role is offered.
pub fn shelf_for_role(role: ChatRole) -> Option<Shelf> {
    match role {
        ChatRole::Kubernetes => Some(Shelf::Kubernetes),
        ChatRole::Prototype => Some(Shelf::Prototype),
        _ => None,
    }
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Runbook {
    /// The file's name without `.md`, and what `kubeRunbook` or `styleGuide`
    /// takes.
    pub name: String,
    /// When to read it, in a line: a failure's sign or a brief. Stored without
    /// its `Sign:`/`When:` marker.
    pub when: String,
    pub text: String,
    /// The user's file, not the app's.
    pub own: bool,
    /// A prototype guide's family; absent for a runbook and for a guide of the
    /// user's that is not named as one of ours.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub family: Option<Family>,
}

/// Whether the app ships a note of this shelf under this name — a file of the
/// user's by that name takes its place (`merged`).
pub fn is_built_in(shelf: Shelf, name: &str) -> bool {
    shelf.built_in().iter().any(|built_in| built_in.name == name)
}

/// A note from a file's name and text. The cue is the line that starts with
/// the shelf's marker, or else the first line that is not a heading. `None`
/// for a name that is not lowercase letters, digits and dashes, or a file that
/// says nothing.
pub fn parse(shelf: Shelf, name: &str, text: &str, own: bool) -> Option<Runbook> {
    let named = !name.is_empty() && name.chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-');
    let lines = || text.lines().map(str::trim).filter(|line| !line.is_empty() && !line.starts_with('#'));
    let when = lines().find_map(|line| line.strip_prefix(shelf.marker())).or_else(|| lines().next())?;
    let when: String = when.trim().chars().take(CUE_MOST).collect();
    let family = shelf.built_in().iter().find(|built_in| built_in.name == name).and_then(|built_in| built_in.family);
    named.then(|| Runbook { name: name.to_string(), when, text: text.trim().to_string(), own, family })
}

/// The app's notes of a shelf with the user's: one of theirs takes the place of
/// the app's of the same name, and the rest of theirs follow, by name.
pub fn merged(shelf: Shelf, mut own: Vec<Runbook>) -> Vec<Runbook> {
    own.sort_by(|a, b| a.name.cmp(&b.name));
    own.dedup_by(|b, a| a.name == b.name);
    let mut all: Vec<Runbook> = shelf.built_in().iter().filter_map(|built_in| parse(shelf, built_in.name, built_in.text, false)).collect();
    for note in own {
        match all.iter_mut().find(|built_in| built_in.name == note.name) {
            Some(built_in) => *built_in = note,
            None => all.push(note),
        }
    }
    all
}

/// What the role's prompt says of them: the names and cues, not the texts.
pub fn listing(shelf: Shelf, runbooks: &[Runbook]) -> Option<String> {
    if runbooks.is_empty() {
        return None;
    }
    let lines: Vec<String> = runbooks.iter().map(|runbook| format!("- {}{} — {}", runbook.name, if runbook.own { " (the user's)" } else { "" }, runbook.when)).collect();
    Some(format!("{}\n{}", shelf.listing_intro(), lines.join("\n")))
}

#[cfg(test)]
mod tests {
    use super::*;

    /// The ten families the canvas bundles, as `scripts/build-prototype-libs.ts`
    /// writes their tokens — a guide may name no other `font-*` utility.
    const BUNDLED_FONTS: &[&str] = &[
        "font-playfair-display",
        "font-fraunces",
        "font-manrope",
        "font-onest",
        "font-bricolage-grotesque",
        "font-unbounded",
        "font-rubik",
        "font-oswald",
        "font-jetbrains-mono",
        "font-caveat",
    ];

    #[test]
    fn every_built_in_runbook_has_a_name_a_sign_and_tools_that_exist() {
        let all = merged(Shelf::Kubernetes, Vec::new());
        assert_eq!(all.iter().map(|r| r.name.as_str()).collect::<Vec<_>>(), KUBERNETES.iter().map(|built_in| built_in.name).collect::<Vec<_>>());
        let tools: Vec<&str> = crate::domain::chat::chat_role::ChatRole::Kubernetes.tools().iter().map(|tool| tool.wire_name()).collect();
        for runbook in &all {
            assert!(!runbook.own && runbook.text.starts_with("# ") && runbook.text.contains("\nSign: "), "{}", runbook.name);
            assert!(runbook.when.len() > 20 && !runbook.when.starts_with("Sign"), "{}: {}", runbook.name, runbook.when);
            // Half a page each: they are read whole into the conversation.
            assert!(runbook.text.len() < 4_000, "{} is {} bytes", runbook.name, runbook.text.len());
            for word in runbook.text.split(|c: char| !c.is_ascii_alphanumeric()).filter(|word| word.starts_with("kube") && word.len() > 4) {
                assert!(tools.contains(&word) || word == "kubelet" || word == "kubernetes", "{} names {word}, which is no tool", runbook.name);
            }
            for other in runbook.text.split("runbook `").skip(1).map(|rest| rest.split('`').next().unwrap()) {
                assert!(all.iter().any(|r| r.name == other), "{} points at {other}", runbook.name);
            }
        }
    }

    /// The same shape as a runbook, plus what a guide is written for: the
    /// canvas's ten fonts, the imports it lets a page make, and guides that
    /// exist.
    #[test]
    fn every_built_in_guide_says_when_and_names_only_what_the_canvas_has() {
        let all = merged(Shelf::Prototype, Vec::new());
        assert!(!all.is_empty(), "the prototype shelf has no guides");
        assert_eq!(all.iter().map(|r| r.name.as_str()).collect::<Vec<_>>(), PROTOTYPE.iter().map(|built_in| built_in.name).collect::<Vec<_>>());
        // The script that writes the faces is what the list of fonts is held
        // to: a family added there or dropped shows up here.
        let script = std::fs::read_to_string(std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../scripts/build-prototype-libs.ts")).unwrap();
        let bundled: Vec<String> = script
            .lines()
            .filter_map(|line| line.trim().strip_prefix("{ slug: \""))
            .filter_map(|rest| rest.split('"').next())
            .map(|slug| format!("font-{slug}"))
            .collect();
        assert_eq!(bundled, BUNDLED_FONTS.iter().map(|font| font.to_string()).collect::<Vec<_>>(), "the build script and the list of bundled fonts have drifted");
        let provided = crate::domain::pages::prototype::canvas::PROVIDED;
        for guide in &all {
            assert!(!guide.own && guide.text.starts_with("# ") && guide.text.contains("\nWhen: "), "{}", guide.name);
            // The file's own `When:` line, before `parse` cuts it to a line for
            // the listing: one long enough to say when, short enough to read.
            let cue = guide.text.lines().find_map(|line| line.trim().strip_prefix("When:")).unwrap_or_default().trim();
            assert!(cue.chars().count() > 20 && cue.chars().count() <= 200 && !cue.starts_with("When"), "{}: {cue}", guide.name);
            assert_eq!(guide.when, cue, "{}: the listing carries the guide's own cue", guide.name);
            assert!(guide.text.len() < 4_000, "{} is {} bytes", guide.name, guide.text.len());
            // The sections a guide is written in, in order (decision 8 of
            // `docs/87-prototype-style-guides.md`).
            let mut at = 0;
            for heading in ["## Structure", "## Type and tokens", "## Motion", "## Don'ts", "## Checklist"] {
                let mark = format!("\n{heading}\n");
                let found = guide.text[at..].find(&mark).unwrap_or_else(|| panic!("{}: no {heading} after what comes before it", guide.name));
                at += found + mark.len();
            }
            // A `font-<name>` utility is one the canvas bundles, a Tailwind
            // weight or generic, or a token the guide declares itself as
            // `--font-<name>` in `theme.css`.
            let declared: Vec<String> = guide
                .text
                .match_indices("--font-")
                .map(|(at, _)| format!("font-{}", guide.text[at + "--font-".len()..].chars().take_while(|c| c.is_ascii_alphanumeric() || *c == '-').collect::<String>()))
                .collect();
            for (at, _) in guide.text.match_indices("font-").filter(|(at, _)| !guide.text[..*at].ends_with("--")) {
                let token: String = guide.text[at..].chars().take_while(|c| c.is_ascii_alphanumeric() || *c == '-').collect();
                let tailwind = ["font-thin", "font-extralight", "font-light", "font-normal", "font-medium", "font-semibold", "font-bold", "font-extrabold", "font-black", "font-sans", "font-serif", "font-mono"];
                assert!(bundled.contains(&token) || tailwind.contains(&token.as_str()) || declared.contains(&token), "{} names {token}, which is neither bundled nor declared in the guide", guide.name);
            }
            for rest in guide.text.split("from \"").skip(1) {
                let specifier = rest.split('"').next().unwrap();
                assert!(provided.contains(&specifier), "{} imports {specifier}, which the canvas does not provide", guide.name);
            }
            for other in guide.text.split("guide `").skip(1).map(|rest| rest.split('`').next().unwrap()) {
                assert!(all.iter().any(|g| g.name == other), "{} points at guide {other}", guide.name);
            }
        }
    }

    #[test]
    fn a_runbook_is_its_files_name_and_the_line_that_says_when() {
        let signed = parse(Shelf::Kubernetes, "quota", "# Quota\n\nAt our company.\nSign:  pods are not created  \nThen…", true).unwrap();
        assert_eq!((signed.name.as_str(), signed.when.as_str(), signed.own, signed.family), ("quota", "pods are not created", true, None));
        assert_eq!(parse(Shelf::Kubernetes, "quota", "\n# Quota\n\nPending is nearly always the quota.\nMore.", true).unwrap().when, "Pending is nearly always the quota.");
        assert_eq!(parse(Shelf::Kubernetes, "long", &"я".repeat(500), true).unwrap().when.chars().count(), 200);
        for (name, text) in [("quota", ""), ("quota", "# Only a heading\n"), ("", "text"), ("My Notes", "text"), ("Quota", "text"), ("../etc", "text"), ("a_b", "text")] {
            assert_eq!(parse(Shelf::Kubernetes, name, text, true), None, "{name:?} {text:?}");
        }
    }

    #[test]
    fn a_guide_is_cued_by_when_and_keeps_the_family_its_name_has() {
        let guide = parse(Shelf::Prototype, "landing", "# Landing\n\nWhen: a marketing page for one product\nBody.", true).unwrap();
        assert_eq!((guide.when.as_str(), guide.family), ("a marketing page for one product", Some(Family::Genre)));
        // A guide of the user's under a name of ours inherits the family; a
        // name of their own has none, and the listing puts it last.
        let own = parse(Shelf::Prototype, "saas-pricing", "# Pricing\n\nWhen: our pricing page\nBody.", true).unwrap();
        assert_eq!(own.family, None);
        let mixed = merged(Shelf::Prototype, vec![own, guide]);
        assert_eq!(mixed[0].family, Some(Family::Genre));
        assert_eq!(mixed.last().map(|note| (note.name.as_str(), note.family)), Some(("saas-pricing", None)));
        // A guide file is not a runbook and a runbook file is not a guide.
        assert_eq!(parse(Shelf::Kubernetes, "landing", "# Landing\n\nWhen: a page\nBody.", true).unwrap().when, "When: a page");
    }

    #[test]
    fn the_users_runbook_replaces_the_apps_of_its_name_and_the_rest_follow() {
        let own = |name: &str| parse(Shelf::Kubernetes, name, "Sign: ours", true).unwrap();
        let all = merged(Shelf::Kubernetes, vec![own("zeta"), own("pending"), own("alpha")]);
        let names: Vec<(&str, bool)> = all.iter().map(|r| (r.name.as_str(), r.own)).collect();
        assert_eq!(names[..3], [("crashloop", false), ("image-pull", false), ("pending", true)]);
        assert_eq!(names[KUBERNETES.len()..], [("alpha", true), ("zeta", true)]);
        assert_eq!(all[2].when, "ours");
    }

    /// Each genre's `When:` is the brief it answers: the words a brief of that
    /// kind carries are in its cue, one cue word picks that guide and no other,
    /// the guide is of the genre family, and the guides named here and the
    /// built-in genres are the same list.
    #[test]
    fn every_genre_guide_catches_its_own_brief() {
        // The guide, the word that names its brief and no other's, and the rest
        // of the words its brief carries.
        let briefs: &[(&str, &str, &[&str])] = &[
            ("landing", "marketing", &["product"]),
            ("dashboard", "dashboard", &["admin", "data"]),
            ("ecommerce", "basket", &["shop"]),
            ("mobile-app", "phone", &["app"]),
            ("onboarding", "first-run", &["steps"]),
            ("pitch-deck", "investor", &["deck", "slides"]),
            ("report-deck", "quarterly", &["report", "slides"]),
        ];
        let all = merged(Shelf::Prototype, Vec::new());
        for (name, unique, words) in briefs {
            let guide = all.iter().find(|guide| guide.name == *name).unwrap_or_else(|| panic!("no genre guide {name}"));
            assert_eq!(guide.family, Some(Family::Genre), "{name}");
            let cue = guide.when.to_lowercase();
            for word in words.iter().chain([unique]) {
                assert!(cue.contains(word), "{name}: its cue never says {word}: {}", guide.when);
            }
            let owners: Vec<&str> = all.iter().filter(|g| g.when.to_lowercase().contains(unique)).map(|g| g.name.as_str()).collect();
            assert_eq!(owners, [*name], "{name}: '{unique}' does not pick it out of the shelf");
        }
        let genres: Vec<&str> = all.iter().filter(|guide| guide.family == Some(Family::Genre)).map(|guide| guide.name.as_str()).collect();
        let named: Vec<&str> = briefs.iter().map(|(name, _, _)| *name).collect();
        assert_eq!(genres, named, "the genre guides and the briefs they answer have drifted apart");
        let cues: std::collections::HashSet<&str> = all.iter().map(|guide| guide.when.as_str()).collect();
        assert_eq!(cues.len(), all.len(), "two guides answer the same cue");
    }

    /// Every direction the Prototype prompt names has a guide of its own on
    /// the shelf in the prompt's order, its cue says the word as a word and no
    /// other guide's does, and the list prints the genres before the directions.
    #[test]
    fn every_direction_the_prompt_names_has_a_guide() {
        // Whether `cue` says `word` as a word — `minimal` is not in `minimalist`.
        let says = |cue: &str, word: &str| cue.split(|c: char| !(c.is_alphanumeric() || c == '-')).any(|token| token == word);
        let prompt = crate::domain::chat::chat_role::ChatRole::Prototype.prompt();
        let listed = prompt
            .split("the look it takes — ")
            .nth(1)
            .and_then(|rest| rest.split('.').next())
            .expect("the prompt still names the directions after the look it takes")
            .replace(" or ", ", ");
        let named: Vec<&str> = listed
            .split(',')
            .map(|word| word.trim().trim_start_matches("or ").trim_start_matches("and ").trim())
            .filter(|word| !word.is_empty())
            .collect();
        assert!(!named.is_empty(), "the prompt names no direction after the look it takes");
        let all = merged(Shelf::Prototype, Vec::new());
        for word in &named {
            let guide = all.iter().find(|guide| guide.name == *word).unwrap_or_else(|| panic!("the prompt names {word}, and the shelf has no guide of that direction"));
            assert_eq!(guide.family, Some(Family::Direction), "{word}");
            let cue = guide.when.to_lowercase();
            assert!(says(&cue, word), "{word}: its cue never says {word}: {}", guide.when);
            let owners: Vec<&str> = all.iter().filter(|g| says(&g.when.to_lowercase(), word)).map(|g| g.name.as_str()).collect();
            assert_eq!(owners, [*word], "{word}: the word does not pick this guide out of the shelf");
        }
        let directions: Vec<&str> = all.iter().filter(|guide| guide.family == Some(Family::Direction)).map(|guide| guide.name.as_str()).collect();
        assert_eq!(directions, named, "the direction guides and the prompt's list have drifted apart");
        let families: Vec<Family> = all.iter().filter_map(|guide| guide.family).collect();
        let first_direction = families.iter().position(|family| *family == Family::Direction).unwrap_or(families.len());
        assert!(
            families[..first_direction].iter().all(|family| *family == Family::Genre) && families[first_direction..].iter().all(|family| *family == Family::Direction),
            "the list prints the genres before the directions: {families:?}"
        );
    }

    /// The Prototype listing asks for both guides before the first file, and
    /// leaves room for a direction of the model's own when none fits.
    #[test]
    fn the_prototype_listing_asks_for_a_genre_and_a_direction() {
        let intro = Shelf::Prototype.listing_intro();
        assert!(intro.contains("read one genre guide") && intro.contains("one direction guide"), "{intro}");
        assert!(intro.contains("both with styleGuide"), "{intro}");
        assert!(intro.contains("settle your own direction"), "{intro}");
    }

    /// Every direction is a recipe, not an adjective: a named hero composition,
    /// a concrete palette in oklch whose accent no other direction repeats, and
    /// a declared type pair.
    #[test]
    fn every_direction_names_a_hero_a_concrete_palette_and_type() {
        let all = merged(Shelf::Prototype, Vec::new());
        let directions: Vec<&Runbook> = all.iter().filter(|guide| guide.family == Some(Family::Direction)).collect();
        assert_eq!(directions.len(), 8, "the shelf has lost its directions");
        let mut accents: Vec<String> = Vec::new();
        for guide in &directions {
            let text = guide.text.as_str();
            assert!(text.contains("Hero:"), "{}: no hero composition of its own", guide.name);
            assert!(text.contains("--color-paper: oklch(") && text.contains("--color-ink: oklch("), "{}: no concrete palette", guide.name);
            assert!(text.contains("--font-body"), "{}: declares no body face", guide.name);
            assert!(guide.name == "minimal" || text.contains("--font-display"), "{}: declares no display face", guide.name);
            let accent = text
                .split("--color-accent: oklch(")
                .nth(1)
                .unwrap_or_else(|| panic!("{}: no concrete accent colour", guide.name))
                .split(')')
                .next()
                .unwrap_or_default();
            accents.push(accent.split_whitespace().collect::<String>());
        }
        accents.sort();
        let total = accents.len();
        accents.dedup();
        assert_eq!(accents.len(), total, "two directions share one accent colour: {accents:?}");
    }

    /// The landing guide leaves the hero shape to the direction, and forbids
    /// invented proof and a mandatory price section.
    #[test]
    fn the_landing_guide_leaves_the_hero_and_proof_to_the_direction_and_brief() {
        let all = merged(Shelf::Prototype, Vec::new());
        let landing = all.iter().find(|guide| guide.name == "landing").unwrap();
        for rule in ["The direction's guide names the hero composition", "its composition wins over this skeleton", "Never invent metrics", "price only when the brief sells on price"] {
            assert!(landing.text.contains(rule), "landing guide has lost: {rule}");
        }
        assert!(!landing.text.contains("one price card"), "the price card is mandatory again");
    }

    /// Every file in a shelf's folder is one the app ships: a file added there
    /// without a row in the built-in table would never be listed.
    #[test]
    fn every_guide_file_is_a_built_in_one() {
        for (folder, built_in) in [("kubernetes", KUBERNETES), ("prototype", PROTOTYPE)] {
            let dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("runbooks").join(folder);
            let entries = std::fs::read_dir(&dir).unwrap_or_else(|e| panic!("no notes folder {}: {e}", dir.display()));
            let mut files: Vec<String> = entries
                .filter_map(Result::ok)
                .filter_map(|entry| entry.file_name().into_string().ok())
                .filter_map(|name| name.strip_suffix(".md").map(str::to_string))
                .collect();
            files.sort();
            let mut listed: Vec<String> = built_in.iter().map(|note| note.name.to_string()).collect();
            listed.sort();
            assert_eq!(files, listed, "a note file and the built-in table of {folder} disagree");
        }
    }

    #[test]
    fn every_shelf_round_trips_through_its_name() {
        assert_eq!(Shelf::ALL.len(), 2, "a shelf was added or removed — list it in ALL");
        for shelf in Shelf::ALL {
            assert_eq!(Shelf::parse(shelf.name()), Some(shelf), "{shelf:?}");
        }
        assert_eq!(Shelf::parse("docker"), None);
    }

    #[test]
    fn the_shelf_a_role_reads_is_the_one_its_reading_tool_reads() {
        use crate::domain::chat::tools::ToolName;
        for role in ChatRole::ALL {
            let shelf = shelf_for_role(*role);
            let kube = role.tools().contains(&ToolName::KubeRunbook);
            let guide = role.tools().contains(&ToolName::StyleGuide);
            assert_eq!(shelf == Some(Shelf::Kubernetes), kube, "{role:?}");
            assert_eq!(shelf == Some(Shelf::Prototype), guide, "{role:?}");
            assert!(!(kube && guide), "{role:?} reads two shelves, and a turn loads one");
        }
    }

    #[test]
    fn the_prompt_lists_names_and_signs_and_no_text() {
        let all = merged(Shelf::Kubernetes, vec![parse(Shelf::Kubernetes, "quota", "Sign: pods are not created\nThe secret procedure.", true).unwrap()]);
        let said = listing(Shelf::Kubernetes, &all).unwrap();
        assert!(said.contains("\n- crashloop — a pod in CrashLoopBackOff") && said.ends_with("\n- quota (the user's) — pods are not created"), "{said}");
        assert!(!said.contains("secret procedure") && !said.contains("In order"), "{said}");
        assert_eq!(listing(Shelf::Kubernetes, &[]), None);
        // A guide's listing names its guide tool and nothing of the text.
        let guides = merged(Shelf::Prototype, vec![parse(Shelf::Prototype, "saas-pricing", "When: our pricing page\nThe secret recipe.", true).unwrap()]);
        let said = listing(Shelf::Prototype, &guides).unwrap();
        assert!(said.contains("with styleGuide") && said.contains("\n- landing — ") && said.ends_with("\n- saas-pricing (the user's) — our pricing page"), "{said}");
        assert!(!said.contains("secret recipe") && !said.contains("kubeRunbook"), "{said}");
    }
}
