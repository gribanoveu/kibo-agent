import { t, useT, type MessageKey } from "../lib/i18n";
import { type CSSProperties, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import type { ChatUsage, ContextUsage } from "../lib/chat";
import { InfoTip } from "./InfoTip";
import { ProviderMeterRows } from "./ProviderMeter";
import { useProviderMeter } from "../hooks/useProviderMeter";
import "./ContextMeter.css";
import { compactTokens } from "../lib/usage";
import { matches } from "../lib/shortcuts";
import type { AsideTab } from "../types";

// How full the model's window is, as a ring beside the send button; a click opens
// the provider's meter, the window as one bar with its total, and the one thing to
// do about it — fold the older part of the conversation into a summary. The parts
// the window is spent on are not listed here: Overview breaks it down, and the
// panel stays short beside the quota lines.
//
// This is the backend's estimate; the provider's own count for the last
// request goes next to it rather than implying the two agree.

// Zero is also what a provider that reports nothing sends, so it is not
// called a miss.
const cacheNote = ({ promptTokens, cachedTokens = 0 }: ChatUsage) =>
  cachedTokens && promptTokens
    ? t("ui.ctx.cache.part", {
        tokens: compactTokens(cachedTokens),
        percent: Math.round((cachedTokens / promptTokens) * 100),
      })
    : t("ui.ctx.cache.none");

// Of the last request; a dash where nothing was reported as cached, for the same reason.
const cacheShare = ({ promptTokens, cachedTokens = 0 }: ChatUsage) =>
  cachedTokens && promptTokens ? `${Math.round((cachedTokens / promptTokens) * 100)}%` : "—";

// In the order of the bar: the fixed parts first, the conversation last.
const PARTS = [
  { key: "instructions", label: "ui.ctx.part.instructions" },
  { key: "tools", label: "ui.ctx.part.tools" },
  { key: "skills", label: "ui.ctx.part.skills" },
  { key: "mcp", label: "ui.ctx.part.mcp" },
  { key: "conversation", label: "ui.ctx.part.conversation" },
] as const;

/** The parts something can be done about: the pane each is made in. */
const PANE_OF: Partial<Record<(typeof PARTS)[number]["key"], AsideTab>> = { instructions: "rules", skills: "skills", mcp: "mcp" };

const R = 7;
const CIRCUMFERENCE = 2 * Math.PI * R;

// No window is a number with no scale — the ring stays empty rather than
// filling against a guess.
const shareOf = (context: ContextUsage) => (context.limit ? Math.min(1, context.total / context.limit) : null);

/** What the tokens are spent on: the Overview pane's, and the ring's panel in brief (`rows` off —
    one bar and the total, `docs/88-go-allowance.md`). `above` goes on top of the panel, before
    the window (the provider's meter — `ProviderMeter`); `cache` adds the last request's cache
    hit as a row; `children` go under the rows. `spent` adds what the whole session has cost,
    every model call of it; `subagents` the share of it the chat's subagents spent, under it.
    `onOpenPane` makes a part's row a link to the pane it is made in. A `null` context is one
    still being read: the same rows with placeholders where the numbers go, so nothing moves
    when they arrive. */
export function ContextDetails({
  context,
  cache,
  spent,
  subagents,
  onOpenPane,
  above,
  rows = true,
  children,
}: {
  context: ContextUsage | null;
  cache?: ChatUsage | null;
  spent?: number | null;
  subagents?: number | null;
  onOpenPane?: (pane: AsideTab) => void;
  above?: ReactNode;
  /** The part-by-part rows under the window — the ring's panel leaves them out. */
  rows?: boolean;
  children?: ReactNode;
}) {
  useT();
  const share = context && shareOf(context);
  const percent = share == null ? null : Math.round(share * 100);
  const reading = <span className="ctx-skeleton" />;
  return (
    <>
      {above}
      <div className="ctx-head">
        <span>{t("ui.ctx.window")}</span>
        {percent !== null && <span className="ctx-percent">{percent}%</span>}
      </div>

      {!context ? (
        <>
          <div className="ctx-bar" aria-hidden="true" />
          <p className="ctx-total">{reading}</p>
        </>
      ) : context.limit ? (
        <>
          <div className="ctx-bar" aria-hidden="true">
            {PARTS.map(({ key }) => (
              <span
                key={key}
                className={`ctx-part--${key}`}
                style={{ width: `${(context[key] / (context.limit ?? 1)) * 100}%` }}
              />
            ))}
          </div>
          <p className="ctx-total">
            {t("ui.ctx.of_tokens", { used: compactTokens(context.total), limit: compactTokens(context.limit) })}
          </p>
        </>
      ) : (
        <p className="ctx-total">
          {t("ui.ctx.unknown_limit", { total: compactTokens(context.total) })}
        </p>
      )}

      {rows && (
        <dl className="ctx-rows">
          {PARTS.map(({ key, label }) => {
            const pane = PANE_OF[key];
            return (
              <div key={key}>
                <dt>
                  <i className={`ctx-dot ctx-part--${key}`} />
                  {pane && onOpenPane ? (
                    <button type="button" className="ctx-link" onClick={() => onOpenPane(pane)}>
                      {t(label as MessageKey)}
                    </button>
                  ) : (
                    t(label as MessageKey)
                  )}
                </dt>
                <dd>{context ? compactTokens(context[key]) : reading}</dd>
              </div>
            );
          })}
          {cache !== undefined && (
            <div>
              <dt>
                <i className="ctx-dot ctx-dot--cache" />
                {t("ui.ctx.cache")}
              </dt>
              <dd>{cache ? cacheShare(cache) : context ? "—" : reading}</dd>
            </div>
          )}
          {spent !== undefined && (
            <div title={t("ui.ctx.session.hint")}>
              <dt>
                <i className="ctx-dot ctx-dot--spent" />
                {t("ui.ctx.session")}
              </dt>
              <dd>{spent !== null ? compactTokens(spent) : context ? "—" : reading}</dd>
            </div>
          )}
          {subagents !== undefined && (
            <div>
              <dt>
                <i className="ctx-dot ctx-dot--subagents" />
                {t("ui.ctx.subagents")}
                <InfoTip text={t("ui.ctx.subagents.hint")} />
              </dt>
              <dd>{subagents !== null ? compactTokens(subagents) : context ? "—" : reading}</dd>
            </div>
          )}
        </dl>
      )}

      {children}
    </>
  );
}

type Props = {
  context: ContextUsage;
  usage: ChatUsage | null;
  /** Mid-turn the history is the turn's: folding it from under a running request is not offered. */
  running: boolean;
  onCompact: () => void;
  /** Opens the panel upwards — for a meter at the bottom of the window. */
  up?: boolean;
  /** The provider the chat's turns go to: what it says about its limit — a balance,
      or Go's allowance windows — is read and shown in the panel (`docs/88-go-allowance.md`). */
  providerId?: string | null;
};

export function ContextMeter({ context, usage, running, onCompact, up = false, providerId }: Props) {
  useT();
  const { meter, error } = useProviderMeter(providerId ?? null, running);
  const [open, setOpen] = useState(false);
  const wrap = useRef<HTMLDivElement>(null);
  const pop = useRef<HTMLDivElement>(null);
  // The panel lives in the body, not in the column: a column clips what
  // overflows it, and a narrow one has no room for a panel anchored to the
  // ring's edge. Its place is measured from the ring and kept inside the
  // window — the side with more room wins, and the panel scrolls within it.
  const [place, setPlace] = useState<CSSProperties | null>(null);

  useLayoutEffect(() => {
    if (!open) {
      setPlace(null);
      return;
    }
    const fit = () => {
      const el = wrap.current;
      if (!el) return;
      const r = el.getBoundingClientRect();
      const vw = window.innerWidth;
      const vh = window.innerHeight;
      const width = Math.min(280, vw - 16);
      const left = Math.max(8, Math.min(r.right - width, vw - width - 8));
      const above = r.top - 12;
      const below = vh - r.bottom - 12;
      const useUp = up ? above >= below : below >= above;
      setPlace({
        position: "fixed",
        left,
        width,
        right: "auto",
        maxHeight: Math.max(120, (useUp ? above : below) - 8),
        overflowY: "auto",
        ...(useUp ? { bottom: vh - r.top + 6, top: "auto" } : { top: r.bottom + 6, bottom: "auto" }),
      });
    };
    fit();
    window.addEventListener("resize", fit);
    return () => window.removeEventListener("resize", fit);
  }, [open, up]);

  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      const t = e.target as Node;
      if (!wrap.current?.contains(t) && !pop.current?.contains(t)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => matches(e, "close") && setOpen(false);
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const share = shareOf(context);
  const percent = share === null ? null : Math.round(share * 100);
  const tone = share === null || share < 0.7 ? "ok" : share < 0.9 ? "warn" : "full";

  return (
    <div className="ctx" ref={wrap}>
      <button
        type="button"
        className={`ctx-ring ctx-ring--${tone}${open ? " open" : ""}`}
        aria-label={
          percent === null ? t("ui.ctx.usage") : t("ui.ctx.usage.percent", { percent })
        }
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true">
          <circle className="ctx-track" cx="9" cy="9" r={R} />
          {share !== null && (
            <circle
              className="ctx-arc"
              cx="9"
              cy="9"
              r={R}
              strokeDasharray={CIRCUMFERENCE}
              strokeDashoffset={CIRCUMFERENCE * (1 - share)}
            />
          )}
        </svg>
      </button>

      {open &&
        createPortal(
        <div ref={pop} className="ctx-pop" style={place ?? undefined} role="dialog" aria-label={t("ui.ctx.aria")}>
          <ContextDetails context={context} above={<ProviderMeterRows meter={meter} error={error} />} rows={false}>
            {context.compactsAt && (
              <p className="ctx-note">{t("ui.ctx.folds_at", { at: compactTokens(context.compactsAt) })}</p>
            )}
            {usage && (
              <p className="ctx-note">
                {t("ui.ctx.cost", { tokens: compactTokens(usage.promptTokens), cache: cacheNote(usage) })}
              </p>
            )}
            <button
              type="button"
              className="btn btn-ghost ctx-compact"
              disabled={running}
              title={running ? t("ui.ctx.compact.blocked") : undefined}
              onClick={() => {
                setOpen(false);
                onCompact();
              }}
            >
              {t("ui.ctx.compact")}
            </button>
          </ContextDetails>
        </div>,
        document.body,
      )}
    </div>
  );
}
