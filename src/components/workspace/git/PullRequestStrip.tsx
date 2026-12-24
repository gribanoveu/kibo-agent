import { useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import {
  Check,
  Circle,
  CircleAlert,
  CircleCheck,
  CircleDashed,
  CircleHelp,
  CircleX,
  ExternalLink,
  GitCompare,
  GitMerge,
  GitPullRequest,
  GitPullRequestCreate,
  GitPullRequestDraft,
  Hammer,
  Loader2,
  MessagesSquare,
  MoreHorizontal,
  RefreshCw,
  TriangleAlert,
  Undo2,
} from "lucide-react";
import { Modal } from "../../ui/Modal";
import { CodeHostConnect } from "./CodeHostConnect";
import { ChatMenu, type ChatMenuItem } from "../../chat/ChatMenu";
import { Dropdown } from "../../ui/Dropdown";
import { Switch } from "../../ui/Switch";
import { matches } from "../../../lib/shortcuts";
import type { BranchRef } from "../../../lib/workspace/git";
import { openExternal } from "../../../lib/window/window";
import { addressCommentsRequest, buildText, offersConnect, prTasksOf, readiness, resolveConflictsRequest, reviewWord, reviewersInOrder, reviewsAtAGlance } from "../../../lib/workspace/pullRequestView";
import type { Build, BuildState, PrStrip, PullRequest, ReviewStatus } from "../../../lib/workspace/pullRequests";
import type { PullRequestState } from "../../../hooks/workspace/usePullRequest";
import "./PullRequestStrip.css";
import { errorText, t, useT, type PluralBase } from "../../../lib/ui/i18n";

type Props = PullRequestState & { onNotify: (msg: string) => void; onTask?: (text: string) => void };
type Ready = Extract<PrStrip, { state: "ready" }>;

const BUILD_ICON: Record<BuildState, typeof Circle> = {
  successful: CircleCheck,
  failed: CircleX,
  inProgress: Loader2,
  unknown: CircleHelp,
};

/** Whether the pull request can go in: merge, not yet, or a draft. */
const READY_ICON: Record<"ready" | "blocked" | "draft", typeof Circle> = {
  ready: GitMerge,
  blocked: CircleAlert,
  draft: CircleDashed,
};

const REVIEW_ICON: Record<ReviewStatus, typeof Circle> = {
  approved: Check,
  needsWork: CircleAlert,
  unapproved: Circle,
};

function BuildIcon({ state }: { state: BuildState }) {
  const Icon = BUILD_ICON[state];
  return <Icon size={12} className={`pr-build ${state}`} aria-label={t("ui.pr.build_title", { state })} />;
}

/**
 * The branch's pull request, under the branch in Overview's Changes card
 * (docs/62-bitbucket-prs.md, decision 5): its title, "repo #id" and the
 * reviews under it, a dot for whether it can go in, the "⋯" of what else can
 * be done, and a row of buttons under it — the next step (Mark ready on a draft,
 * Merge while the server allows it) and Open, that pull request's page in the
 * browser, its label kept to one word and the server and number in its
 * tooltip: the two fit a narrow panel this way. Clicked, it opens into its
 * reviewers and why it
 * cannot be merged. A button shows only when it can do something — Approve
 * while the token's user may, Create once the branch is pushed, has none and
 * is not the default branch — and a folder that
 * has nothing to show shows nothing. A read that failed keeps the last row,
 * grey, with the reason and a way to read again.
 */
export function PullRequestStrip(props: Props) {
  useT();
  const { strip, error, reading, refresh } = props;
  const [connecting, setConnecting] = useState(false);

  const failed = error && (
    <div className="pr-failed">
      <TriangleAlert size={12} />
      <span className="pr-failed-text" title={error}>
        {error}
      </span>
      <button type="button" className="pr-icon-btn" title={t("ui.pr.read_again")} aria-label={t("ui.pr.refresh")} onClick={refresh}>
        <RefreshCw size={12} className={reading ? "pr-spin" : undefined} />
      </button>
    </div>
  );

  // A server out of reach (off the VPN) leaves the branch alone, with no complaint under it.
  if (!strip || strip.state === "noRemote" || strip.state === "noBranch" || strip.state === "unreachable") return failed || null;

  if (strip.state === "notConnected") {
    const { remote } = strip;
    // A GitHub or GitLab folder has no Bitbucket to connect.
    if (!offersConnect(remote.host)) return failed || null;
    return (
      <>
        <button type="button" className="pr-row pr-quiet" title={t("ui.pr.connect.hint", { host: remote.host })} onClick={() => setConnecting(true)}>
          <GitPullRequest size={14} />
          <span className="pr-name">{t("ui.pr.connect")}</span>
        </button>
        <CodeHostConnect
          open={connecting}
          server={{ id: "", baseUrl: remote.baseUrl, hosts: [], trustedCertPem: null, tokenSet: false }}
          forFolder
          onClose={() => setConnecting(false)}
          onSave={props.connect}
          onDetect={props.detect}
          onFetch={props.fetchCert}
        />
        {failed}
      </>
    );
  }

  return <ReadyRow {...props} strip={strip} failed={failed} />;
}

function ReadyRow({ strip, error, create, approve, merge, setDraft, onNotify, onTask, branches, loadBranches, failed }: Props & { strip: Ready; failed: ReactNode }) {
  const [open, setOpen] = useState(false);
  const [confirm, setConfirm] = useState<"merge" | "create" | null>(null);
  const [busy, setBusy] = useState(false);
  const { snapshot, branch } = strip;
  const pr = snapshot.pr;
  const build = strip.latestBuild && <BuildRow build={strip.latestBuild} />;

  const run = async (action: () => Promise<unknown>, done?: string) => {
    setBusy(true);
    try {
      await action();
      if (done) onNotify(done);
      setConfirm(null);
    } catch (e) {
      onNotify(errorText(e));
    } finally {
      setBusy(false);
    }
  };

  // No pull request: Create, once there is something on the server to open it
  // from — and not on the default branch, which pull requests go into.
  if (!pr) {
    if (!snapshot.branchOnServer) return failed || null;
    const onDefault = branch === snapshot.defaultBranch;
    if (onDefault && !build) return failed || null;
    return (
      <div className={error ? "pr-stale" : undefined}>
        {build}
        {!onDefault && (
          <button type="button" className="pr-row pr-quiet" disabled={busy} onClick={() => setConfirm("create")}>
            <GitPullRequestCreate size={14} />
            <span className="pr-name">{t("ui.pr.create.cta")}</span>
          </button>
        )}
        {failed}
        <CreateDialog
          open={confirm === "create"}
          branch={branch}
          target={snapshot.defaultBranch ?? ""}
          branches={branches}
          onLoadBranches={loadBranches}
          busy={busy}
          onClose={() => setConfirm(null)}
          onCreate={(title, to, draft) => void run(() => create(title, to, draft), draft ? t("ui.pr.created_draft") : t("ui.pr.created"))}
        />
      </div>
    );
  }

  const reviews = reviewsAtAGlance(pr.reviewers);
  // The work the pull request asks of the agent: conflicts and open remarks.
  const tasks = prTasksOf(strip);
  // A draft's next step is Mark ready, never Merge: the button below picks one.
  const canMerge = strip.mergeBlocked === null;
  const blocked = strip.mergeBlocked ?? [];
  const mayApprove = strip.canApprove || strip.approved;
  const draft = pr.draft === true;
  const ready = readiness(draft, strip.mergeBlocked);
  const ReadyIcon = READY_ICON[ready.kind];
  const Icon = draft ? GitPullRequestDraft : GitPullRequest;
  const menu: ChatMenuItem[] = [
    ...(mayApprove
      ? [
          {
            id: "approve",
            label: strip.approved ? t("ui.pr.unapprove") : t("ui.pr.approve"),
            icon: <Check size={14} />,
            disabled: busy,
            onSelect: () => void run(() => approve(!strip.approved)),
          },
        ]
      : []),
    // A server before drafts says neither, and has nothing to convert to.
    ...(pr.draft !== false
      ? []
      : [
          {
            id: "draft",
            label: t("ui.pr.convert_draft"),
            hint: t("ui.pr.convert_draft.hint"),
            icon: <Undo2 size={14} />,
            divided: true,
            disabled: busy,
            onSelect: () => void run(() => setDraft(pr.id, pr.version, true), t("ui.pr.converted_draft")),
          },
        ]),
  ];
  return (
    <div className={error ? "pr-stale" : undefined}>
      {build}
      <div className="pr-card">
        <div className="pr-row pr-head">
          <Icon size={14} aria-label={draft ? t("ui.pr.kind.draft") : t("ui.pr.kind.open")} />
          <span className="pr-lines">
            {/* The head is not one button: "N/M approved" on the line under the
                title is a button of its own, and a button may not hold one. */}
            <button type="button" className="pr-name pr-head-toggle" aria-expanded={open} title={pr.title} onClick={() => setOpen(!open)}>
              {pr.title}
            </button>
            <span className="pr-sub" title={`${strip.repo} #${pr.id}`}>
              {/* Neither the number nor the repository is in the line — both only
                  cut it short — they wait under the pointer, as the folder is open. */}
              {draft && <span className="pr-draft">{t("ui.pr.draft")}</span>}
              {reviews && (
                <>
                  {/* A separator only where something stands before it. */}
                  {draft && <span aria-hidden>·</span>}
                  <ReviewsPopover reviewers={pr.reviewers} glance={reviews} />
                </>
              )}
              {(draft || reviews) && <span aria-hidden>·</span>}
              {/* Whether it can go in, at the end of the same line: the head is
                  the title and one line under it. */}
              <span className="pr-status" title={ready.text}>
                <span className="pr-status-text">{ready.label}</span>
                <span className="pr-ready-box">
                  <ReadyIcon size={12} className={`pr-ready ${ready.kind}`} role="img" aria-label={ready.text} />
                </span>
              </span>
            </span>
          </span>
        </div>
        {/* Nothing left to do in here — a draft on a server before approvals —
            leaves no "⋯" at all. */}
        {menu.length > 0 && (
          <div className="pr-menu">
            <ChatMenu items={menu} icon={<MoreHorizontal size={15} />} />
          </div>
        )}
      </div>
      {/* The next step and the way to the pull request's page, side by side: a
          link to the page is not something the "⋯" should hide. */}
      <div className="pr-actions">
        {draft ? (
          <button type="button" className="pr-next" disabled={busy} onClick={() => void run(() => setDraft(pr.id, pr.version, false), t("ui.pr.marked_ready"))}>
            {t("ui.pr.mark_ready")}
          </button>
        ) : (
          canMerge && (
            <button type="button" className="pr-next" disabled={busy} onClick={() => setConfirm("merge")}>
              <GitMerge size={12} /> {t("ui.pr.merge")}
            </button>
          )
        )}
        <button
          type="button"
          className="pr-next"
          title={t("ui.pr.open_in", { repo: strip.repo, id: pr.id })}
          onClick={() => void openExternal(pr.url)}
        >
          <ExternalLink size={12} /> {t("ui.pr.open")}
        </button>
      </div>
      {/* The agent's tasks, each putting its request in the message box — the
          user reads it and sends, as a review's Fix does. */}
      {onTask && tasks && (
        <div className="pr-tasks">
          {tasks.conflicted && (
            <button type="button" className="pr-next" onClick={() => onTask(resolveConflictsRequest(pr))}>
              <GitCompare size={12} /> {t("ui.pr.resolve_conflicts")}
            </button>
          )}
          {tasks.comments.length > 0 && (
            <button type="button" className="pr-next" onClick={() => onTask(addressCommentsRequest(pr, tasks.comments))}>
              <MessagesSquare size={12} /> {t("ui.pr.address_comments")}
            </button>
          )}
        </div>
      )}
      {failed}

      {open && (
        <div className="pr-more">
          <div className="pr-meta">
            <span title={pr.author}>{pr.authorName}</span> → {pr.toBranch}
          </div>
          {blocked.length > 0 && (
            <ul className="pr-vetoes" aria-label={t("ui.pr.why_blocked")}>
              {blocked.map((veto) => (
                <li key={veto}>{veto}</li>
              ))}
            </ul>
          )}
        </div>
      )}

      <Modal
        title={t("ui.pr.merge.title")}
        open={confirm === "merge"}
        onClose={() => setConfirm(null)}
        footer={
          <>
            <button type="button" className="btn btn-ghost" onClick={() => setConfirm(null)}>
              {t("ui.common.cancel")}
            </button>
            <button
              type="button"
              className="btn btn-primary"
              disabled={busy}
              onClick={() => void run(() => merge(pr.id, pr.version), t("ui.pr.merged", { id: pr.id }))}
            >
              {t("ui.pr.merge")}
            </button>
          </>
        }
      >
        <p className="pr-confirm">
          {t("ui.pr.merge.confirm", { id: pr.id, title: pr.title, from: pr.fromBranch, to: pr.toBranch })}
        </p>
      </Modal>
    </div>
  );
}

/** The reviewers' names past this many wait behind "N more". */
const REVIEWERS_SHOWN = 5;

/**
 * "1/2 approved" — a button, and the reviewers themselves in a popover pinned
 * to it: the count does not say who holds the pull request up, and the list is
 * wanted without opening the whole row for it.
 *
 * Portaled to the viewport like the "⋯" menu, and for the same reason: the
 * card sits in a panel that scrolls, which would clip it and carry it away.
 */
function ReviewsPopover({ reviewers, glance }: { reviewers: PullRequest["reviewers"]; glance: string }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const popover = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const close = useCallback(() => {
    setOpen(false);
    setPos(null);
  }, []);

  // Below the line, flipped above when the window's lower edge is nearer,
  // never past its right.
  useLayoutEffect(() => {
    if (!open) return;
    const button = trigger.current?.getBoundingClientRect();
    const box = popover.current?.getBoundingClientRect();
    if (!button || !box) return;
    const below = button.bottom + 6;
    const top = below + box.height > window.innerHeight - 8 && button.top - 6 - box.height >= 8 ? button.top - 6 - box.height : below;
    const left = Math.max(8, Math.min(button.left, window.innerWidth - box.width - 8));
    setPos((was) => (was && Math.abs(was.top - top) < 0.5 && Math.abs(was.left - left) < 0.5 ? was : { top, left }));
  });

  // Dismissed as every other popup here is — an outside press or Escape. A
  // scroll of what holds the trigger closes it: the trigger has moved.
  useEffect(() => {
    if (!open) return;
    const onDown = (e: PointerEvent) => {
      if (!trigger.current?.contains(e.target as Node) && !popover.current?.contains(e.target as Node)) close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (!matches(e, "close")) return;
      e.preventDefault();
      close();
    };
    const onScroll = (e: Event) => {
      if (e.target instanceof Node && trigger.current && e.target.contains(trigger.current)) close();
    };
    document.addEventListener("pointerdown", onDown);
    document.addEventListener("keydown", onKey, true);
    document.addEventListener("scroll", onScroll, true);
    window.addEventListener("resize", close);
    return () => {
      document.removeEventListener("pointerdown", onDown);
      document.removeEventListener("keydown", onKey, true);
      document.removeEventListener("scroll", onScroll, true);
      window.removeEventListener("resize", close);
    };
  }, [open, close]);

  const approved = reviewers.filter((reviewer) => reviewer.status === "approved").length;
  return (
    <>
      <button
        type="button"
        ref={trigger}
        className="pr-glance"
        title={t("ui.pr.reviewers_count", { approved, total: reviewers.length })}
        aria-label={t("ui.pr.reviewers_aria", { approved, total: reviewers.length })}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => {
          if (open) {
            close();
            return;
          }
          // Somewhere on screen at once: the popover places itself once drawn.
          const button = trigger.current?.getBoundingClientRect();
          setPos(button ? { top: button.bottom + 6, left: button.left } : null);
          setOpen(true);
        }}
      >
        {glance}
      </button>
      {open &&
        pos &&
        createPortal(
          <div ref={popover} className="pr-reviewers-pop" role="dialog" aria-label={t("ui.pr.reviewers")} style={{ position: "fixed", top: pos.top, left: pos.left }}>
            <Reviewers reviewers={reviewers} />
          </div>,
          document.body,
        )}
    </>
  );
}

/** One reviewer a line, who holds it up first, the status in words at the end; the login under the pointer. */
function Reviewers({ reviewers }: { reviewers: PullRequest["reviewers"] }) {
  const [all, setAll] = useState(false);
  const ordered = reviewersInOrder(reviewers);
  // Folding one name away saves no line: "1 more" takes its place.
  const shown = all || ordered.length <= REVIEWERS_SHOWN + 1 ? ordered : ordered.slice(0, REVIEWERS_SHOWN);
  return (
    <ul className="pr-reviewers" aria-label={t("ui.pr.reviewers")}>
      {shown.map((r) => {
        const Mark = REVIEW_ICON[r.status];
        return (
          <li key={r.slug} className={r.status} title={r.slug}>
            <Mark size={12} />
            <span className="pr-reviewer-name">{r.displayName}</span>
            <span className="pr-reviewer-status">{reviewWord(r.status)}</span>
          </li>
        );
      })}
      {shown.length < ordered.length && (
        <li>
          <button type="button" className="pr-reviewers-more" onClick={() => setAll(true)}>
            {t("ui.pr.more_reviewers" as PluralBase, { count: ordered.length - shown.length })}
          </button>
        </li>
      )}
    </ul>
  );
}

/** The latest build of the branch's commit: what it is doing, its page a click away. */
function BuildRow({ build }: { build: Build }) {
  return (
    <button
      type="button"
      className="pr-row pr-quiet"
      title={build.url ? t("ui.pr.build_open", { name: build.name }) : build.name}
      disabled={!build.url}
      onClick={() => void openExternal(build.url)}
    >
      <Hammer size={14} />
      <span className="pr-name">{buildText(build.state)}</span>
      <BuildIcon state={build.state} />
    </button>
  );
}

/**
 * The branches a pull request can go into: this folder's own, the default one
 * first — it is where a pull request goes — and never the branch it comes from,
 * a pull request into itself being nothing. The default stays listed even where
 * only its remote side is known: the server has that branch either way.
 */
function intoBranches(branches: BranchRef[], target: string, from: string): { value: string; hint?: string }[] {
  const local = branches.filter((branch) => !branch.remote).map((branch) => branch.name);
  const rest = local.filter((name) => name !== target && name !== from).map((value) => ({ value }));
  return target && target !== from ? [{ value: target, hint: t("ui.pr.default_branch") }, ...rest] : rest;
}

function CreateDialog({
  open,
  branch,
  target,
  branches,
  onLoadBranches,
  busy,
  onClose,
  onCreate,
}: {
  open: boolean;
  branch: string;
  target: string;
  branches: BranchRef[];
  onLoadBranches: () => void;
  busy: boolean;
  onClose: () => void;
  onCreate: (title: string, to: string | null, draft: boolean) => void;
}) {
  const [title, setTitle] = useState("");
  const [to, setTo] = useState(target);
  const [draft, setDraft] = useState(false);
  // Read when the dialog opens: the branches asked for are the folder's at this
  // moment, not whatever it had when the strip was drawn.
  useEffect(() => {
    if (open) onLoadBranches();
  }, [open, onLoadBranches]);
  return (
    <Modal
      title={t("ui.pr.create")}
      open={open}
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn-ghost" onClick={onClose}>
            {t("ui.common.cancel")}
          </button>
          <button type="button" className="btn btn-primary" disabled={busy} onClick={() => onCreate(title, to.trim() || null, draft)}>
            {draft ? t("ui.pr.create.do_draft") : t("ui.pr.create.do")}
          </button>
        </>
      }
    >
      <div className="modal-field">
        <label htmlFor="pr-title">{t("ui.pr.create.title")}</label>
        <input id="pr-title" value={title} placeholder={branch} onChange={(e) => setTitle(e.target.value)} />
      </div>
      <div className="modal-field">
        <label>{t("ui.pr.create.into")}</label>
        {/* The branches this folder has, the default one first — and a branch not
            read here can still be typed, the server being the one that knows. */}
        <div className="pr-create-into">
          <Dropdown
            label={to}
            title={t("ui.pr.create.into.title")}
            options={intoBranches(branches, target, branch)}
            value={to}
            onPick={setTo}
            below
            custom={{ placeholder: t("ui.pr.create.another"), onEnter: setTo, onType: setTo }}
            emptyLabel={t("ui.pr.create.no_branch")}
          />
        </div>
      </div>
      <label className="pr-create-draft">
        <span>{t("ui.pr.create.as_draft")}</span>
        <Switch label={t("ui.pr.create.switch")} on={draft} onChange={setDraft} />
      </label>
      <p className="modal-note">
        {t("ui.pr.create.note", { branch })}
      </p>
    </Modal>
  );
}
