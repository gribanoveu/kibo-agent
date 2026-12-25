import { useCallback, useLayoutEffect, useMemo, useRef, useState } from "react";
import { ArrowDownToLine, ChevronDown, ChevronUp, Search, X } from "lucide-react";
import { t, useT } from "../../../lib/ui/i18n";
import type { useLiveLog } from "../../../hooks/pages/kube/useLiveLog";
import { matches } from "../../../lib/shortcuts";
import { searchLog } from "../../../lib/logSearch";
import { useShortcuts } from "../../../hooks/ui/useShortcuts";

/** Measure only the mounted rows. Keep the same line under the reader when
 * a newly mounted row above it wraps to more than its estimated height. */
function useLogWindow(lines: string[], virtual: boolean, follow: boolean, hit: { line: number } | null) {
  const box = useRef<HTMLPreElement>(null);
  const [viewport, setViewport] = useState({ top: 0, height: 0, width: 0, estimate: 28, lines, sizes: new Map<number, number>() });
  const offsets = useMemo(() => {
    const offsets = [0];
    for (let i = 0; i < lines.length; i++) {
      const measured = viewport.lines === lines ? viewport.sizes.get(i) : undefined;
      offsets.push(offsets[i] + (measured ?? viewport.estimate));
    }
    return offsets;
  }, [lines, viewport.lines, viewport.sizes, viewport.estimate]);

  const total = offsets[lines.length];
  const top = follow ? Math.max(0, total - viewport.height) : viewport.top;
  let start = 0;
  let end = lines.length;
  if (virtual) {
    if (viewport.height) {
      while (start < lines.length && offsets[start + 1] <= top) start++;
      end = start;
      while (end < lines.length && offsets[end] < top + viewport.height) end++;
      start = Math.max(0, start - 8);
      end = Math.min(lines.length, end + 8);
    } else {
      start = Math.max(0, hit ? hit.line - 8 : lines.length - 64);
      end = Math.min(lines.length, start + 64);
    }
  }

  const measure = useCallback(() => {
    const el = box.current;
    if (!el?.clientHeight) return;
    if (follow) el.scrollTop = el.scrollHeight;
    if (!virtual) return;
    const width = el.clientWidth;
    const height = el.clientHeight;
    const estimate = (parseFloat(getComputedStyle(el).lineHeight) || 19) + 9;
    const reset = viewport.width !== width || viewport.estimate !== estimate || viewport.lines !== lines;
    let sizes = reset ? new Map<number, number>() : viewport.sizes;
    const oldTop = el.scrollTop;
    let correction = 0;
    for (const [i, node] of Array.from(el.firstElementChild!.children).entries()) {
      const index = start + i;
      const actual = node.getBoundingClientRect().height;
      if (!actual || sizes.get(index) === actual) continue;
      if (sizes === viewport.sizes) sizes = new Map(sizes);
      sizes.set(index, actual);
      if (offsets[index + 1] <= oldTop) correction += actual - (offsets[index + 1] - offsets[index]);
    }
    if (!follow && correction) el.scrollTop = oldTop + correction;
    if (sizes !== viewport.sizes || height !== viewport.height) {
      setViewport({ top: el.scrollTop, height, width, estimate, lines, sizes });
    }
  }, [follow, virtual, lines, start, offsets, viewport]);
  useLayoutEffect(measure, [measure]);
  // Seek to an unmounted row by its estimate, then centre the actual mark
  // once the wrapped row has been measured. Manual scrolling stays free.
  const pending = useRef(false);
  useLayoutEffect(() => { pending.current = !!hit; }, [hit]);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || !pending.current || !hit) return;
    const mark = el.querySelector('mark[aria-current="true"]');
    if (!mark) {
      const top = offsets[hit.line];
      el.scrollTop = top;
      setViewport((old) => old.top === top ? old : { ...old, top });
      return;
    }
    const rect = mark.getBoundingClientRect();
    el.scrollTop += rect.top - el.getBoundingClientRect().top - (el.clientHeight - rect.height) / 2;
    pending.current = false;
  }, [hit, start, end, offsets]);
  useLayoutEffect(() => {
    const el = box.current!;
    const observer = new ResizeObserver(() => {
      measure();
      if (follow && el.clientHeight) el.scrollIntoView?.({ block: "nearest" });
    });
    observer.observe(el);
    observer.observe(el.firstElementChild!);
    return () => observer.disconnect();
  }, [measure, follow]);

  return {
    box, start, end,
    padding: { paddingTop: offsets[start], paddingBottom: total - offsets[end] },
    scroll: (top: number) => setViewport((old) => old.top === top ? old : { ...old, top }),
  };
}

export function PodLog({ text, stream, active, searching, openSearch, closeSearch }: {
  text: string;
  stream: ReturnType<typeof useLiveLog>;
  active: boolean;
  searching: boolean;
  openSearch: () => void;
  closeSearch: () => void;
}) {
  useT();
  const wrapped = useMemo(() => text ? text.replace(/\r?\n$/, "").split(/\r?\n/) : [], [text]);
  const lines = stream.lines ?? wrapped;
  const virtual = stream.live || !!stream.lines;
  const [query, setQuery] = useState("");
  const [cursor, setCursor] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const hits = useMemo(() => searchLog(lines, searching ? query : ""), [lines, searching, query]);
  const index = hits.count ? cursor % hits.count : 0;
  const hit = useMemo(() => hits.hit(index), [hits, index]);
  const move = (step: number) => {
    if (hits.count) setCursor((index + step + hits.count) % hits.count);
  };
  useShortcuts(active ? {
    find: () => { openSearch(); input.current?.select(); },
    findNext: () => searching ? move(1) : false,
    findPrevious: () => searching ? move(-1) : false,
  } : {});
  useLayoutEffect(() => {
    if (searching) input.current?.select();
  }, [searching]);

  const follow = !stream.away && !stream.paused && !searching;
  const { box, start, end, padding, scroll } = useLogWindow(lines, virtual, follow, hit);
  function highlight(line: string, row: number) {
    if (!hit) return line;
    // Keep a query like "0" from creating thousands of elements per frame.
    if (hits.count > 500) {
      if (row !== hit.line) return line;
      return <>{line.slice(0, hit.from)}<mark aria-current="true">{line.slice(hit.from, hit.to)}</mark>{line.slice(hit.to)}</>;
    }
    const parts = [];
    let from = 0;
    hits.pattern.lastIndex = 0;
    for (const match of line.matchAll(hits.pattern)) {
      const at = match.index!;
      parts.push(line.slice(from, at), <mark key={at} aria-current={row === hit.line && at === hit.from}>{match[0]}</mark>);
      from = at + match[0].length;
    }
    return parts.length ? [...parts, line.slice(from)] : line;
  }
  return (
    <>
      {searching && (
        <div className="kube-page-search kube-page-log-search" onKeyDown={(e) => {
          if (matches(e, "close")) {
            e.preventDefault();
            e.stopPropagation();
            closeSearch();
          }
        }}>
          <Search size={14} />
          <input
            ref={input}
            aria-label={t("ui.kube.page.logs.search")}
            placeholder={t("ui.kube.page.logs.search")}
            value={query}
            onChange={(e) => { setQuery(e.target.value); setCursor(0); }}
            onKeyDown={(e) => {
              if (matches(e, "accept")) move(1);
              else if (matches(e, "newLine")) move(-1);
              else return;
              e.preventDefault();
              e.stopPropagation();
            }}
          />
          {query && <span role="status">{hits.count ? index + 1 : 0} / {hits.count}</span>}
          <button type="button" className="kube-page-icon-button" disabled={!hits.count} aria-label={t("ui.kube.page.logs.prev")} onClick={() => move(-1)}><ChevronUp size={15} /></button>
          <button type="button" className="kube-page-icon-button" disabled={!hits.count} aria-label={t("ui.kube.page.logs.next")} onClick={() => move(1)}><ChevronDown size={15} /></button>
          <button type="button" className="kube-page-icon-button" aria-label={t("ui.common.close")} onClick={closeSearch}><X size={15} /></button>
        </div>
      )}
      <div className="kube-page-log-wrap">
        <pre
          ref={box}
          className={`kube-page-log kube-page-log-lines${virtual ? " kube-page-log-live" : ""}`}
          aria-label={t("ui.kube.page.logs")}
          tabIndex={0}
          onScroll={({ currentTarget: el }) => {
            if (!el.clientHeight) return;
            const away = el.scrollHeight - el.clientHeight - el.scrollTop > 2;
            stream.setAway(away);
            const top = el.scrollTop;
            if (virtual) scroll(top);
          }}
        >
          <span style={virtual ? { display: "block", ...padding } : undefined}>
            {lines.slice(start, end).map((line, index) => <span className="kube-page-log-line" key={index + start}>{highlight(line, index + start)}</span>)}
          </span>
        </pre>
        {(stream.away || stream.unread > 0) && (
          <button
            type="button"
            className="kube-page-icon-button kube-page-log-bottom"
            aria-label={t("ui.kube.page.logs.bottom")}
            title={t("ui.kube.page.logs.bottom")}
            onClick={() => { closeSearch(); stream.latest(); }}
          >
            {stream.unread > 0 && <span>+{stream.unread}</span>}
            <ArrowDownToLine size={15} />
          </button>
        )}
      </div>
    </>
  );
}
