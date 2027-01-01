// Layout email keeps its look inside the letter: `style` attributes and a
// `<style>` block. Neither can be trusted as it stands — a stylesheet in the
// window's own document loads whatever it names, covers what it likes and reads
// a field one character at a time — so only a whitelist of properties and
// selectors goes through, read by a real CSS parser rather than matched by hand
// (`mailHtml` drops everything else about the markup).

import { List, generate, parse, walk, type CssNode, type Declaration, type Selector, type SelectorList } from "css-tree";

// What a letter may say about itself: type, colour, spacing, borders, tables.
// Nothing here takes a box out of the flow (position, inset, z-index), loads a
// distant resource (url(), image-set(), @import, @font-face) or outlives the page
// (animation, transition).
const properties = new Set([
  "background", "background-color", "background-image", "background-position", "background-repeat", "background-size",
  "border", "border-top", "border-right", "border-bottom", "border-left",
  "border-color", "border-top-color", "border-right-color", "border-bottom-color", "border-left-color",
  "border-style", "border-top-style", "border-right-style", "border-bottom-style", "border-left-style",
  "border-width", "border-top-width", "border-right-width", "border-bottom-width", "border-left-width",
  "border-collapse", "border-spacing",
  "border-radius", "border-top-left-radius", "border-top-right-radius", "border-bottom-left-radius", "border-bottom-right-radius",
  "box-sizing", "clear", "color", "display", "empty-cells", "float",
  "font", "font-family", "font-size", "font-style", "font-variant", "font-weight",
  "height", "letter-spacing", "line-height",
  "list-style", "list-style-position", "list-style-type",
  "margin", "margin-top", "margin-right", "margin-bottom", "margin-left",
  "max-height", "max-width", "min-height", "min-width",
  "opacity", "overflow-wrap", "padding", "padding-top", "padding-right", "padding-bottom", "padding-left",
  "table-layout", "text-align", "text-decoration", "text-decoration-color", "text-decoration-line", "text-decoration-style",
  "text-indent", "text-transform", "vertical-align", "white-space", "width", "word-break", "word-spacing", "word-wrap",
]);

// Values are read, not grepped: `url()`, `var()` and `expression()` are refused
// along with every other function not named here.
const functions = new Set([
  "rgb", "rgba", "hsl", "hsla", "hwb", "lab", "lch", "oklab", "oklch", "color", "color-mix",
  "calc", "min", "max", "clamp",
  "linear-gradient", "repeating-linear-gradient", "radial-gradient", "repeating-radial-gradient",
]);

// A selector may only name what it is made of: elements, classes, ids,
// attributes, combinators and the pseudo-classes below.
const selectorNodes = new Set([
  "SelectorList", "Selector", "TypeSelector", "ClassSelector", "IdSelector", "AttributeSelector",
  "Combinator", "PseudoClassSelector", "PseudoElementSelector", "Nth", "AnPlusB", "Identifier", "String",
]);
const pseudoClasses = new Set([
  "active", "any-link", "checked", "disabled", "empty", "enabled", "first-child", "first-of-type", "focus",
  "focus-visible", "focus-within", "has", "hover", "is", "last-child", "last-of-type", "link", "not",
  "nth-child", "nth-last-child", "nth-last-of-type", "nth-of-type", "only-child", "only-of-type", "where",
]);
const pseudoElements = new Set(["after", "before", "first-letter", "first-line"]);

const maxStylesheet = 65_536;
const maxStyleAttribute = 8_192;

// A class of the letter's own is renamed: the window's stylesheets know classes
// like `btn` or `page-sheet`, and a letter must not wear one of them.
const classPrefix = "x-";

export function sanitizeClass(value: string): string {
  return value.split(/\s+/)
    .filter((name) => /^[A-Za-z0-9_-]{1,64}$/.test(name))
    .slice(0, 16)
    .map((name) => classPrefix + name)
    .join(" ");
}

function safeValue(value: CssNode) {
  let ok = true;
  walk(value, (node) => {
    if (node.type === "Url" || node.type === "Raw" || node.type === "FeatureFunction" || node.type === "GeneralEnclosed") ok = false;
    else if (node.type === "Function" && !functions.has(node.name.toLowerCase())) ok = false;
  });
  return ok;
}

function keeps(declaration: Declaration) {
  if (!properties.has(declaration.property.toLowerCase())) return false;
  if (declaration.important !== false && declaration.important !== true) return false;
  return safeValue(declaration.value);
}

function safeSelector(selector: Selector) {
  let ok = true;
  walk(selector, (node) => {
    if (!selectorNodes.has(node.type)) ok = false;
    else if (node.type === "PseudoClassSelector" && !pseudoClasses.has(node.name.toLowerCase())) ok = false;
    else if (node.type === "PseudoElementSelector" && !pseudoElements.has(node.name.toLowerCase())) ok = false;
  });
  return ok;
}

// Every selector reads under the letter's own box: a rule of the letter's cannot
// reach the window around it, and `body { … }` matches nothing at all.
function scoped(selector: Selector): Selector {
  walk(selector, (node) => {
    if (node.type === "ClassSelector") node.name = classPrefix + node.name;
  });
  const children = new List<CssNode>();
  children.appendData({ type: "ClassSelector", name: "mail-html" });
  children.appendData({ type: "Combinator", name: " " });
  selector.children.forEach((child) => children.appendData(child));
  return { type: "Selector", children };
}

/** A `<style>` block of a letter, its rules scoped to the letter and filtered. */
export function sanitizeStylesheet(css: string): string {
  const source = css.trim();
  if (!source || source.length > maxStylesheet) return "";
  let ast: CssNode;
  try {
    ast = parse(source);
  } catch {
    return "";
  }
  walk(ast, {
    visit: "Atrule",
    enter(node, item, list) {
      if (node.name.toLowerCase() !== "media" || !node.block || !node.prelude || !safeValue(node.prelude)) list.remove(item);
    },
  });
  walk(ast, {
    visit: "Declaration",
    enter(node, item, list) {
      if (!keeps(node)) list.remove(item);
    },
  });
  walk(ast, {
    visit: "Rule",
    enter(node, item, list) {
      const kept = new List<CssNode>();
      if (node.prelude.type === "SelectorList") {
        node.prelude.children.forEach((selector) => {
          if (selector.type === "Selector" && safeSelector(selector)) kept.appendData(scoped(selector));
        });
      }
      if (kept.isEmpty || node.block.children.isEmpty) {
        list.remove(item);
        return;
      }
      node.prelude = { type: "SelectorList", children: kept } as SelectorList;
    },
  });
  // Whatever the parser could not read in full stays unread.
  walk(ast, {
    visit: "Raw",
    enter(_node, item, list) {
      if (item && list) list.remove(item);
    },
  });
  walk(ast, {
    visit: "Atrule",
    enter(node, item, list) {
      if (node.block && node.block.children.isEmpty) list.remove(item);
    },
  });
  return generate(ast);
}

function keptDeclarations(css: string): Declaration[] {
  if (!css.trim() || css.length > maxStyleAttribute) return [];
  let ast: CssNode;
  try {
    ast = parse(css, { context: "declarationList" });
  } catch {
    return [];
  }
  walk(ast, {
    visit: "Declaration",
    enter(node, item, list) {
      if (!keeps(node)) list.remove(item);
    },
  });
  const children = (ast as { children?: List<CssNode> }).children;
  return children ? children.toArray().filter((node): node is Declaration => node.type === "Declaration") : [];
}

/** A `style` attribute of a letter, reduced to the declarations that may stay. */
export function sanitizeStyle(css: string): string {
  return keptDeclarations(css).map((declaration) =>
    `${declaration.property.toLowerCase()}:${generate(declaration.value)}${declaration.important === true ? " !important" : ""}`).join(";");
}

/** The same declarations as React's `style` prop. */
export function styleObject(css: string): Record<string, string> | undefined {
  const kept = keptDeclarations(css);
  if (!kept.length) return undefined;
  const style: Record<string, string> = {};
  for (const declaration of kept) {
    const name = declaration.property.toLowerCase().replace(/-([a-z])/g, (_, letter: string) => letter.toUpperCase());
    style[name] = generate(declaration.value);
  }
  return style;
}
