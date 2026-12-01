import { GitCompare, MessagesSquare } from "lucide-react";
import { addressCommentsRequest, resolveConflictsRequest, type PrTasks } from "../lib/pullRequestView";
import { t, type PluralBase } from "../lib/i18n";
import "./PrTaskCards.css";

/**
 * The pull request's tasks under the agent's answer (docs/62-bitbucket-prs.md,
 * BB-8): Resolve conflicts while the server says conflicted, Address comments
 * while remarks are open. Each puts its request into the message box — the
 * user reads it and sends, as a review's Fix does; nothing leaves on the press.
 */
export function PrTaskCards({ tasks, onTask }: { tasks: PrTasks; onTask: (text: string) => void }) {
  return (
    <section className="pr-task-cards" aria-label={t("ui.pr.tasks")}>
      <span className="pr-task-cards-caption" aria-hidden="true">
        {t("ui.pr.tasks")}
      </span>
      {tasks.conflicted && (
        <button
          type="button"
          className="pr-task-card conflicts"
          title={t("ui.pr.task.conflicts.hint", { branch: tasks.pr.toBranch })}
          onClick={() => onTask(resolveConflictsRequest(tasks.pr))}
        >
          <span className="pr-task-card-icon">
            <GitCompare size={14} />
          </span>
          <span className="pr-task-card-label">{t("ui.pr.task.conflicts")}</span>
        </button>
      )}
      {tasks.comments.length > 0 && (
        <button
          type="button"
          className="pr-task-card"
          title={t("ui.pr.task.comments.hint" as PluralBase, { count: tasks.comments.length })}
          onClick={() => onTask(addressCommentsRequest(tasks.pr, tasks.comments))}
        >
          <span className="pr-task-card-icon">
            <MessagesSquare size={14} />
          </span>
          <span className="pr-task-card-label">{t("ui.pr.task.comments")}</span>
        </button>
      )}
    </section>
  );
}