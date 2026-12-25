import { t, type PluralBase } from "../../../lib/ui/i18n";
import { Bot, ChevronRight, SearchCheck, Wrench } from "lucide-react";
import type { Finding, Review } from "../../../lib/chat/finding";
import { Markdown } from "../../ui/Markdown";
import "./ReviewCard.css";

type Props = {
  finding: Finding;
  /** Opens the finding's file in the viewer, at its line. */
  onOpenFile?: (link: string) => void;
  /** Puts a request to fix the finding into the message box. */
  onFix?: (text: string) => void;
};

export const lines = (f: Finding) => (f.startLine === f.endLine ? `${f.startLine}` : `${f.startLine}-${f.endLine}`);

/** One problem a review reported, where it stands in the turn: what, where, why, and Fix. */
export function FindingCard({ finding, onOpenFile, onFix }: Props) {
  const place = `${finding.path}:${lines(finding)}`;
  return (
    <div className="review-finding">
      <div className="review-finding-head">
        <span className={`review-severity ${finding.severity}`}>{finding.severity}</span>
        <div className="review-finding-title">
          <Markdown text={finding.title} streaming={false} />
        </div>
        {onFix && (
          <button
            type="button"
            className="review-fix"
            title={t("ui.review.fix.hint")}
            onClick={() => onFix(`Fix the finding from the review: ${finding.title} (${place})`)}
          >
            <Wrench size={12} />
            {t("ui.review.fix")}
          </button>
        )}
      </div>
      {onOpenFile ? (
        <button type="button" className="review-link review-path" onClick={() => onOpenFile(`${finding.path}:${finding.startLine}`)}>
          {place}
        </button>
      ) : (
        <span className="review-path">{place}</span>
      )}
      <div className="review-body">
        <Markdown text={finding.body} streaming={false} />
      </div>
      {finding.suggestion && <pre className="review-suggestion">{finding.suggestion}</pre>}
    </div>
  );
}

/**
 * A review a subagent ran, as one card: what it found, each finding with
 * Fix — the findings are always the user's to act on, by the button or in
 * the next message — and what the reviewer said.
 */
export function ReviewReport({
  review,
  onOpenFile,
  onFix,
  onOpenAgent,
}: {
  review: Review;
  onOpenFile?: (link: string) => void;
  onFix?: (text: string) => void;
  onOpenAgent?: (agent: { id: number; task: string }) => void;
}) {
  const count = review.findings.length;
  return (
    <section className="review-report" aria-label={t("ui.review.label")}>
      <div className="review-report-head">
        <span className="review-report-icon">
          <SearchCheck size={14} />
        </span>
        <span className="review-report-title">{t("ui.review.label")}</span>
        <span className="review-report-meta">
          {count === 0 ? t("ui.review.none") : t("ui.review" as PluralBase, { count })}
        </span>
        {onOpenAgent && (
          <button
            type="button"
            className="review-fix"
            title={t("ui.review.subagent.hint")}
            data-sheet-opener
            onClick={() => onOpenAgent({ id: review.agent, task: t("ui.review.task") })}
          >
            <Bot size={12} />
            {t("ui.review.subagent")}
          </button>
        )}
      </div>
      {review.findings.map((finding) => (
        <FindingCard
          key={`${finding.path}:${finding.startLine}:${finding.title}`}
          finding={finding}
          onOpenFile={onOpenFile}
          onFix={onFix}
        />
      ))}
      {/* The reviewer's own words are secondary to the findings, so they fold
          away below them — but with no findings they are the whole report,
          and stand open. */}
      {(review.range || review.summary) && (
        <details className="review-notes" open={count === 0 || undefined}>
          <summary title={t("ui.review.summary.hint")}>
            <ChevronRight className="chev" size={12} aria-hidden />
            {t("ui.review.summary")}
          </summary>
          {review.range && <div className="review-report-range">{review.range}</div>}
          {review.summary && (
            <div className="review-report-summary">
              <Markdown text={review.summary} streaming={false} />
            </div>
          )}
        </details>
      )}
    </section>
  );
}
