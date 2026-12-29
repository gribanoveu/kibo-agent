import type { MessageKey } from "../../ui/i18n";
import type { MongoDocument, Shown } from "./mongo";

// Help while a query is typed in mongosh's syntax: the fields the documents
// shown have, the query operators, brackets and quotes that close themselves,
// and examples to start from. Pure: the query field draws what these say.

export type QueryKind = "filter" | "projection" | "sort";

/** A field of the documents shown, by its dotted path — an array's items under the array's own name, as a query reads them. */
export type KnownField = { path: string; bson: string };

/** One suggestion; `insert` replaces the word typed, `|` in it is where the caret goes. */
/**
 * One line of the list under a query field. `detail` is the field's BSON type,
 * a name no catalog translates; `asks` is what an operator asks for, a key the
 * screen reads in the window's language.
 */
export type Suggestion = { label: string; detail?: string; asks?: MessageKey; insert: string };

/** What is suggested for the word from `from` to `to`. */
export type Suggestions = { from: number; to: number; items: Suggestion[] };

/** The text after an edit, and the selection in it. */
export type Edit = { text: string; start: number; end: number };

const MAX_SUGGESTIONS = 8;

export function knownFields(documents: MongoDocument[]): KnownField[] {
  const found = new Map<string, string>();
  const walk = (path: string, value: Shown) => {
    if (!found.has(path)) found.set(path, value.kind === "value" ? value.bson : value.kind === "object" ? "Object" : "Array");
    const inner = value.kind === "object" ? [value] : value.kind === "array" ? value.items : [];
    for (const item of inner) if (item.kind === "object") for (const [key, nested] of item.fields) walk(`${path}.${key}`, nested);
  };
  for (const doc of documents) for (const [key, value] of doc.fields) walk(key, value);
  return [...found].map(([path, bson]) => ({ path, bson }));
}

/** The query operators a filter takes, with what each asks for. */
export const OPERATORS: Suggestion[] = [
  { label: "$eq", asks: "ui.mongoq.op.equal_to", insert: "$eq: |" },
  { label: "$ne", asks: "ui.mongoq.op.not_equal_to_a_missing_field_matches_too", insert: "$ne: |" },
  { label: "$gt", asks: "ui.mongoq.op.greater_than", insert: "$gt: |" },
  { label: "$gte", asks: "ui.mongoq.op.greater_than_or_equal_to", insert: "$gte: |" },
  { label: "$lt", asks: "ui.mongoq.op.less_than", insert: "$lt: |" },
  { label: "$lte", asks: "ui.mongoq.op.less_than_or_equal_to", insert: "$lte: |" },
  { label: "$in", asks: "ui.mongoq.op.equal_to_one_in_a_list", insert: "$in: [|]" },
  { label: "$nin", asks: "ui.mongoq.op.equal_to_none_in_a_list", insert: "$nin: [|]" },
  { label: "$exists", asks: "ui.mongoq.op.the_field_is_there_false_it_is_missing", insert: "$exists: true|" },
  { label: "$regex", asks: "ui.mongoq.op.text_matching_a_pattern", insert: "$regex: /|/" },
  { label: "$type", asks: "ui.mongoq.op.a_value_of_this_bson_type", insert: '$type: "|"' },
  { label: "$size", asks: "ui.mongoq.op.an_array_of_this_many_items", insert: "$size: |" },
  { label: "$all", asks: "ui.mongoq.op.an_array_holding_all_of_these", insert: "$all: [|]" },
  { label: "$elemMatch", asks: "ui.mongoq.op.an_array_item_matching_all_of_these", insert: "$elemMatch: { | }" },
  { label: "$not", asks: "ui.mongoq.op.not_matching_the_condition", insert: "$not: { | }" },
  { label: "$and", asks: "ui.mongoq.op.all_of_these_conditions", insert: "$and: [{ | }]" },
  { label: "$or", asks: "ui.mongoq.op.any_of_these_conditions", insert: "$or: [{ | }]" },
  { label: "$nor", asks: "ui.mongoq.op.none_of_these_conditions", insert: "$nor: [{ | }]" },
  { label: "$expr", asks: "ui.mongoq.op.compare_a_document_s_fields_to_each_othe", insert: "$expr: { | }" },
];

/** Queries to start from: picked, one replaces what is typed, its `field` selected to type over. */
export const EXAMPLES: Record<QueryKind, { label: MessageKey; text: string }[]> = {
  filter: [
    { label: "ui.mongoq.example.equal_to", text: '{ field: "value" }' },
    { label: "ui.mongoq.example.not_equal_to", text: '{ field: { $ne: "value" } }' },
    { label: "ui.mongoq.example.in_a_range", text: "{ field: { $gte: 10, $lt: 20 } }" },
    { label: "ui.mongoq.example.one_of_a_list", text: '{ field: { $in: ["a", "b"] } }' },
    { label: "ui.mongoq.example.the_field_is_there", text: "{ field: { $exists: true } }" },
    { label: "ui.mongoq.example.text_matching_a_pattern", text: "{ field: /^abc/i }" },
    { label: "ui.mongoq.example.either_condition", text: '{ $or: [{ field: "a" }, { other: "b" }] }' },
    { label: "ui.mongoq.example.an_array_item_matching", text: "{ field: { $elemMatch: { qty: { $gt: 5 } } } }" },
    { label: "ui.mongoq.example.after_a_date", text: '{ field: { $gt: ISODate("2026-01-01T00:00:00Z") } }' },
  ],
  projection: [
    { label: "ui.mongoq.example.only_these_fields", text: "{ field: 1, other: 1 }" },
    { label: "ui.mongoq.example.all_but_these_fields", text: "{ field: 0 }" },
    { label: "ui.mongoq.example.without_the_id", text: "{ _id: 0, field: 1 }" },
  ],
  sort: [
    { label: "ui.mongoq.example.ascending", text: "{ field: 1 }" },
    { label: "ui.mongoq.example.descending", text: "{ field: -1 }" },
    { label: "ui.mongoq.example.newest_first_by_id", text: "{ _id: -1 }" },
  ],
};

const WORD = /[\w.$]/;

/**
 * What to suggest at `caret`: only for a key being typed — first in a
 * document or after a comma — never inside a string. A word starting with `$`
 * in a filter is an operator; any other, a field of the documents shown.
 */
export function suggest(text: string, caret: number, fields: KnownField[], kind: QueryKind): Suggestions | null {
  if (inString(text, caret)) return null;
  let from = caret;
  while (from > 0 && WORD.test(text[from - 1])) from--;
  let to = caret;
  while (to < text.length && WORD.test(text[to])) to++;
  const word = text.slice(from, caret);
  if (!word) return null;
  let before = from - 1;
  while (before >= 0 && /\s/.test(text[before])) before--;
  // Nothing before it: the braces come with what is picked.
  const bare = before < 0;
  if (!bare && text[before] !== "{" && text[before] !== ",") return null;
  const typed = word.toLowerCase();
  // A key renamed — an example's `field` typed over — keeps the value it has.
  const named = /^\s*:/.test(text.slice(to));
  const items = word.startsWith("$")
    ? kind === "filter"
      ? OPERATORS.filter((op) => op.label.startsWith(typed)).map((op) => (named ? { ...op, insert: op.label } : op))
      : []
    : [...fields.filter((f) => f.path.toLowerCase().startsWith(typed)), ...fields.filter((f) => !f.path.toLowerCase().startsWith(typed) && f.path.toLowerCase().includes(typed))].map(
        (f): Suggestion => ({ label: f.path, detail: f.bson, insert: named ? key(f.path) : `${key(f.path)}: ${kind === "filter" ? placeholder(f.bson) : "1|"}` }),
      );
  if (items.length === 0) return null;
  return { from, to, items: items.slice(0, MAX_SUGGESTIONS).map((s) => (bare ? { ...s, insert: `{ ${s.insert} }` } : s)) };
}

/** `text` with the word `at` covers replaced by `insert`, the caret where its `|` was. */
export function apply(text: string, at: { from: number; to: number }, insert: string): Edit {
  const caret = insert.indexOf("|");
  const clean = caret < 0 ? insert : insert.slice(0, caret) + insert.slice(caret + 1);
  const end = at.from + (caret < 0 ? clean.length : caret);
  return { text: text.slice(0, at.from) + clean + text.slice(at.to), start: end, end };
}

const PAIRS: Record<string, string> = { "{": "}", "[": "]", "(": ")", '"': '"', "'": "'" };
const CLOSERS = new Set(Object.values(PAIRS));

/** `char` typed over the selection: an opener comes with its closer, a closer already next is stepped over. `null`: typed as it is. */
export function typed(text: string, start: number, end: number, char: string): Edit | null {
  const next = text[end] ?? "";
  if (start === end && CLOSERS.has(char) && next === char) return { text, start: start + 1, end: start + 1 };
  const close = PAIRS[char];
  // Inside a string, what is typed is text.
  if (!close || inString(text, start)) return null;
  if (start === end) {
    // Before a word, an opener is likely to wrap it; after one, a quote is an apostrophe or ends a string.
    if (/\w/.test(next)) return null;
    if (char === close && /\w/.test(text[start - 1] ?? "")) return null;
  }
  const inner = text.slice(start, end);
  return { text: text.slice(0, start) + char + inner + close + text.slice(end), start: start + 1, end: start + 1 + inner.length };
}

/** Backspace between an opener and its closer takes both. */
export function erased(text: string, start: number, end: number): Edit | null {
  if (start !== end || start === 0 || PAIRS[text[start - 1]] !== text[start]) return null;
  return { text: text.slice(0, start - 1) + text.slice(start + 1), start: start - 1, end: start - 1 };
}

/** A key as mongosh takes it: a dotted path quoted. */
const key = (path: string) => (/^[A-Za-z_$][\w$]*$/.test(path) ? path : JSON.stringify(path));

/** What a field's value starts as: a string's quotes, an object's braces, the caret alone for the rest. */
const placeholder = (bson: string) => (bson === "String" ? '"|"' : bson === "Object" ? "{ | }" : "|");

/** Whether `caret` is inside a quoted string. */
function inString(text: string, caret: number): boolean {
  let quote: string | null = null;
  for (let i = 0; i < caret; i++) {
    const c = text[i];
    if (quote && c === "\\") i++;
    else if (quote ? c === quote : c === '"' || c === "'") quote = quote ? null : c;
  }
  return quote !== null;
}
