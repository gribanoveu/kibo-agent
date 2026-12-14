//! Prepare a canvas module for JSX translation. All locations refer to the
//! original file, including those after another element on the same line.
use std::borrow::Cow;

use thiserror::Error;
use tree_sitter::{Node, Parser};

use crate::domain::prototype::canvas::Module;

#[derive(Debug)]
pub struct Prepared<'a> {
    pub jsx: Cow<'a, str>,
    pub links: Module,
    pub has_default: bool,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Target {
    Preview,
    Export,
}

#[derive(Debug, Error)]
pub enum ModuleError {
    #[error("could not load the JSX grammar: {0}")]
    Grammar(#[from] tree_sitter::LanguageError),
    #[error("{path}: parser stopped")]
    Stopped { path: String },
    #[error("{path}:{line}:{column}: {reason}")]
    Invalid { path: String, line: usize, column: usize, reason: &'static str },
    #[error("could not encode the source location: {0}")]
    Location(#[from] serde_json::Error),
}

fn position(node: Node<'_>, source: &str) -> (usize, usize) {
    let point = node.start_position();
    let offset = node.start_byte();
    (point.row + 1, source[offset - point.column..offset].chars().count() + 1)
}

fn text<'a>(node: Node<'_>, source: &'a str) -> &'a str {
    &source[node.byte_range()]
}

fn literal<'a>(node: Node<'_>, source: &'a str) -> Option<&'a str> {
    if node.kind() != "string" {
        return None;
    }
    let raw = text(node, source);
    raw.get(1..raw.len().checked_sub(1)?)
}

fn exports_default(node: Node<'_>, source: &str) -> bool {
    match node.kind() {
        "export_statement" => {
            let mut cursor = node.walk();
            let found = node.children(&mut cursor).any(|child| child.kind() == "default");
            found
        }
        "export_specifier" | "namespace_export" => {
            // In "export {default as Button}" only Button is exported.
            let name = node.child_by_field_name("alias").or_else(|| {
                let mut cursor = node.walk();
                node.children(&mut cursor).filter(|child| child.kind() != "comment").last()
            });
            name.is_some_and(|n| literal(n, source).unwrap_or_else(|| text(n, source)) == "default")
        }
        _ => false,
    }
}

/// A component receives its props unchanged. Mark the host elements inside
/// its definition instead so the pointer locates the actual markup.
fn host(node: Node<'_>, source: &str) -> bool {
    node.child_by_field_name("name").is_some_and(|name| {
        let tag = text(name, source);
        name.kind() == "identifier"
            && (tag.starts_with(|c: char| c.is_ascii_lowercase()) || tag.contains('-'))
    })
}

pub fn prepare<'a>(
    path: &str,
    source: &'a str,
    target: Target,
) -> Result<Prepared<'a>, ModuleError> {
    let mut parser = Parser::new();
    parser.set_language(&tree_sitter_javascript::LANGUAGE.into())?;
    let tree =
        parser.parse(source, None).ok_or_else(|| ModuleError::Stopped { path: path.into() })?;
    let mut links = Module::default();
    let mut has_default = false;
    let mut markers = Vec::new();
    let mut cursor = tree.walk();
    'walk: loop {
        let node = cursor.node();
        let invalid = |reason| {
            let (line, column) = position(node, source);
            ModuleError::Invalid { path: path.into(), line, column, reason }
        };
        if node.is_error() || node.is_missing() {
            return Err(invalid("invalid JSX syntax"));
        }
        has_default |= exports_default(node, source);
        match node.kind() {
            "jsx_element" => {
                let tag = |field| {
                    node.child_by_field_name(field)
                        .and_then(|tag| tag.child_by_field_name("name"))
                        .map(|name| text(name, source))
                };
                let compact =
                    |name: &str| name.chars().filter(|c| !c.is_whitespace()).collect::<String>();
                let open = tag("open_tag");
                let close = tag("close_tag");
                if open != close && open.map(compact) != close.map(compact) {
                    return Err(invalid("opening and closing JSX tags differ"));
                }
            }
            "import_statement" | "export_statement" => {
                if let Some(name) = node.child_by_field_name("source") {
                    let specifier =
                        literal(name, source).ok_or_else(|| invalid("expected a module path"))?;
                    links.imports.push(specifier.into());
                }
            }
            "call_expression"
                if node.child_by_field_name("function").is_some_and(|f| f.kind() == "import") =>
            {
                return Err(invalid(
                    "use a static import so the canvas can resolve its dependencies",
                ));
            }
            "jsx_attribute" => match node.named_child(0).map(|name| text(name, source)) {
                Some("data-goto") => {
                    let mut children = node.walk();
                    let value = node.named_children(&mut children).find_map(|v| literal(v, source));
                    if let Some(id) = value {
                        links.gotos.push(html_escape::decode_html_entities(id).into_owned());
                    }
                }
                Some("data-kibo-src") => {
                    return Err(invalid("data-kibo-src is reserved for the preview"))
                }
                _ => {}
            },
            "jsx_opening_element" | "jsx_self_closing_element"
                if target == Target::Preview && host(node, source) =>
            {
                let (line, column) = position(node, source);
                let label = serde_json::to_string(&format!("{path}:{line}:{column}"))?;
                // Last, so a preceding {...props} cannot replace the location.
                let end =
                    node.end_byte() - if node.kind() == "jsx_self_closing_element" { 2 } else { 1 };
                markers.push((end, label));
            }
            _ => {}
        }
        if cursor.goto_first_child() {
            continue;
        }
        while !cursor.goto_next_sibling() {
            if !cursor.goto_parent() {
                break 'walk;
            }
        }
    }

    let jsx = if markers.is_empty() {
        Cow::Borrowed(source)
    } else {
        // JSX inside a prop can end before the enclosing opening tag.
        markers.sort_unstable_by_key(|(end, _)| *end);
        let mut output = String::new();
        let mut start = 0;
        for (end, label) in markers {
            output.push_str(&source[start..end]);
            output.push_str(" data-kibo-src={");
            output.push_str(&label);
            output.push('}');
            start = end;
        }
        output.push_str(&source[start..]);
        Cow::Owned(output)
    };
    Ok(Prepared { jsx, links, has_default })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::domain::prototype::canvas::Canvas;
    use std::collections::BTreeMap;

    fn preview(source: &str) -> Prepared<'_> {
        prepare("frames/a.jsx", source, Target::Preview).unwrap()
    }

    #[test]
    fn imports_include_reexports_and_side_effects_but_not_strings_or_comments() {
        let module = preview(
            r#"
            import 'react';
            import { Menu } from "../components/nav.jsx";
            export { default as Logo } from './logo.jsx';
            export * from "./ui.jsx";
            // import "not-a-module"
            const sample = 'export default <div data-goto="x" />';
        "#,
        );
        assert_eq!(
            module.links.imports,
            ["react", "../components/nav.jsx", "./logo.jsx", "./ui.jsx"]
        );
        assert!(!module.has_default);
        assert!(module.links.gotos.is_empty());
        assert!(matches!(module.jsx, Cow::Borrowed(_)));
    }

    #[test]
    fn detects_default_exports_including_aliases() {
        for source in [
            "export default () => <div/>",
            "export default function Page() {}",
            "export {Page as default};",
            "export {default} from './ui.jsx'",
            "export * as default from './ui.jsx'",
        ] {
            assert!(preview(source).has_default, "{source}");
        }
        assert!(!preview("export {default as Page} from './ui.jsx'").has_default);
    }

    #[test]
    fn only_static_gotos_feed_the_graph() {
        let canvas = Canvas::read(
            Some(
                r#"{"kind":"web","frames":[
            {"id":"a","title":"A"},{"id":"b","title":"B"}
        ]}"#,
            ),
            None,
        )
        .unwrap()
        .unwrap();
        let a =
            preview(r#"import Menu from '../components/nav.jsx'; export default () => <Menu/>"#);
        let menu = preview(
            r#"export default () => <>
            <a data-goto="b"/><a data-goto='b'/><a data-goto={id}/>
            <a data-goto/><a data-foo="no"/><a data-goto={"no"}/>
        </>"#,
        );
        assert_eq!(menu.links.gotos, ["b", "b"]);
        let modules = BTreeMap::from([
            ("frames/a.jsx".into(), a.links),
            ("frames/b.jsx".into(), Module::default()),
            ("components/nav.jsx".into(), menu.links),
        ]);
        let edges = canvas.edges(&modules, None).unwrap();
        assert_eq!(edges.len(), 1);
        assert_eq!(edges.first().unwrap().to, "b");
    }

    #[test]
    fn positions_refer_to_original_unicode_text_and_skip_components_and_fragments() {
        let component = "const x = <ui.Button />";
        assert_eq!(preview(component).jsx, component);
        let source = "export default () => <>\r\n  <Card><UI.Icon/><div>Я🦊<i/></div></Card></>";
        let jsx = preview(source).jsx;
        assert_eq!(jsx, "export default () => <>\r\n  <Card><UI.Icon/><div data-kibo-src={\"frames/a.jsx:2:19\"}>Я🦊<i data-kibo-src={\"frames/a.jsx:2:26\"}/></div></Card></>");
        assert_eq!(prepare("x.jsx", source, Target::Export).unwrap().jsx, source);
    }

    #[test]
    fn nested_tags_and_spreads_keep_their_own_final_location() {
        let jsx = preview("const x=<my-tag icon={<b/>} {...p}/>;").jsx;
        assert_eq!(
            jsx,
            r#"const x=<my-tag icon={<b data-kibo-src={"frames/a.jsx:1:23"}/>} {...p} data-kibo-src={"frames/a.jsx:1:9"}/>;"#
        );
    }

    #[test]
    fn attributes_and_tag_names_follow_jsx_whitespace_and_character_references() {
        let source = r#"const el = <ui . Button><a data-goto /* note */ = "b"/>
            <a data-goto="&#98;"/><a data-goto="x&#x2d;y"/></ui.Button>"#;
        assert_eq!(preview(source).links.gotos, ["b", "b", "x-y"]);
    }

    #[test]
    fn malformed_modules_report_the_original_line_and_column() {
        let err = prepare("frames/b.jsx", "let a=1;\nconst x = ;", Target::Preview).unwrap_err();
        assert_eq!(err.to_string(), "frames/b.jsx:2:9: invalid JSX syntax");
        for bad in [
            "const a=<div></span>",
            "const a=<p>",
            "const a=<div data-kibo-src='fake'/>",
            "import('./a.jsx')",
        ] {
            assert!(prepare("x.jsx", bad, Target::Export).is_err(), "{bad}");
        }
    }
}
