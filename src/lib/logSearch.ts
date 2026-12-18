/** Count literal, non-overlapping hits without allocating a DOM node or a
 * match object for every occurrence in a multi-megabyte log. */
export function searchLog(lines: string[], query: string) {
  const pattern = new RegExp(query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "giu");
  const rows: { line: number; first: number }[] = [];
  let count = 0;
  if (query) {
    for (const [line, text] of lines.entries()) {
      const first = count;
      while (pattern.test(text)) count++;
      if (first < count) rows.push({ line, first });
    }
  }
  return {
    count,
    pattern,
    hit(index: number) {
      if (!count) return null;
      let at = rows.length - 1;
      while (at > 0 && rows[at].first > index) at--;
      const row = rows[at];
      const text = lines[row.line];
      pattern.lastIndex = 0;
      for (let i = row.first; i < index; i++) pattern.test(text);
      const match = pattern.exec(text)!;
      return { line: row.line, from: match.index, to: pattern.lastIndex };
    },
  };
}
