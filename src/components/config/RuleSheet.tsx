import { BookText } from "lucide-react";
import { Markdown } from "../ui/Markdown";
import { PageSheet } from "../ui/Page";
import type { RuleListItem } from "../../lib/config/skills";
import { t } from "../../lib/ui/i18n";
import "./RuleSheet.css";

type Props = {
  rule: RuleListItem;
  onClose: () => void;
  /** The whole file in the viewer beside the chat — what the cut leaves out. */
  onOpenFile?: (link: string) => void;
};

/**
 * An instruction file read in a sheet over the chat's right side, as the
 * catalog reads its cards: the list's row is narrow and the file is not. The
 * switch stays in the list; here is what the model is told, the path it comes
 * from, and — when the file is longer than the limit — that the rest is cut.
 */
export function RuleSheet({ rule, onClose, onOpenFile }: Props) {
  return (
    <PageSheet icon={BookText} title={rule.name} label={rule.path} onClose={onClose}>
      <div className="rule-sheet-view">
        {rule.error ? (
          <p className="sheet-note">{rule.error}</p>
        ) : (
          <>
            {rule.truncated && <p className="sheet-note">{t("ui.pane.rule.cut_note")}</p>}
            <Markdown text={rule.content} streaming={false} />
          </>
        )}
        <div className="rule-source">
          {rule.path}
          {onOpenFile && (
            <button type="button" className="link-btn" onClick={() => onOpenFile(rule.path)}>
              {t("ui.pane.rule.open_file")}
            </button>
          )}
        </div>
      </div>
    </PageSheet>
  );
}
