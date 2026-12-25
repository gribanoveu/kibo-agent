import { CornerDownLeft, GitCommitHorizontal, GitFork, GitPullRequest, ListChecks, MessageSquarePlus, RefreshCw, SearchCheck, Trash2 } from "lucide-react";
import type { Offer, OfferKind } from "../../../lib/chat/offer";
import { t, type MessageKey } from "../../../lib/ui/i18n";
import "./OfferCards.css";

const LOOK: Record<OfferKind, { label: MessageKey; icon: typeof SearchCheck }> = {
  review: { label: "ui.offer.review", icon: SearchCheck },
  commit: { label: "ui.offer.commit", icon: GitCommitHorizontal },
  worktree: { label: "ui.offer.worktree", icon: GitFork },
  pullRequest: { label: "ui.offer.pullRequest", icon: GitPullRequest },
  syncBase: { label: "ui.offer.syncBase", icon: RefreshCw },
  cleanup: { label: "ui.offer.cleanup", icon: Trash2 },
  plan: { label: "ui.offer.plan", icon: ListChecks },
  // A message offer's label is its own text; this one is never shown.
  message: { label: "ui.offer.message", icon: MessageSquarePlus },
};

/** The next steps the agent offered, after its answer: each a button that takes it — a message sent, or the plan opened. */
export function OfferCards({
  offers,
  onPick,
}: {
  offers: Offer[];
  onPick: (offer: Offer) => void;
}) {
  if (offers.length === 0) return null;
  return (
    <section className="offer-cards" aria-label={t("ui.offer.aria")}>
      <span className="offer-cards-caption" aria-hidden="true">
        {offers.length === 1 ? t("ui.offer.one") : t("ui.offer.many")}
      </span>
      {offers.map((offer) => {
        const { label, icon: Icon } = LOOK[offer.kind];
        const title = offer.kind === "message" ? (offer.text ?? "") : t(label);
        return (
          <button
            key={offer.kind === "message" ? `message:${offer.text}` : offer.kind}
            type="button"
            className={`offer-card ${offer.kind}`}
            onClick={() => onPick(offer)}
          >
            <span className="offer-card-icon">
              <Icon size={14} />
            </span>
            <span className="offer-card-text">
              <span className="offer-card-title">
                <span className="offer-card-label">{title}</span>
                {offer.kind === "worktree" && offer.base && (
                  <span className="offer-card-base">{t("ui.offer.base", { base: offer.base })}</span>
                )}
              </span>
              {offer.reason && <span className="offer-card-reason">{offer.reason}</span>}
            </span>
            <span className="offer-card-send" aria-hidden="true">
              <CornerDownLeft size={14} />
            </span>
          </button>
        );
      })}
    </section>
  );
}
