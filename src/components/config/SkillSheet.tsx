import { useEffect, useState } from "react";
import { Sparkles } from "lucide-react";
import { Markdown } from "../ui/Markdown";
import { PageSheet } from "../ui/Page";
import { skillRead, type SkillListItem } from "../../lib/config/skills";
import { errorText, t } from "../../lib/ui/i18n";
import "./SkillSheet.css";

type Props = {
  skill: SkillListItem;
  workspace: string | null;
  onClose: () => void;
};

/**
 * A skill's own text — the markdown after its frontmatter — read in a sheet
 * over the chat's right side, as the rules read theirs. The switch stays in
 * the list; a skill whose SKILL.md did not parse says why instead of text.
 */
export function SkillSheet({ skill, workspace, onClose }: Props) {
  const [text, setText] = useState<string | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  useEffect(() => {
    if (skill.error) return;
    let live = true;
    skillRead(skill.path, workspace).then(
      (body) => {
        if (live) setText(body);
      },
      (e) => {
        if (live) setFailed(errorText(e));
      },
    );
    return () => {
      live = false;
    };
  }, [skill.path, skill.error, workspace]);
  const note = skill.error ?? failed;
  return (
    <PageSheet icon={Sparkles} title={skill.name} label={skill.path} onClose={onClose}>
      <div className="skill-sheet-view">
        {note && <p className="sheet-note">{note}</p>}
        {text !== null && <Markdown text={text} streaming={false} />}
        {text === null && !note && <p className="empty">{t("ui.pane.skill.reading")}</p>}
        <div className="rule-source">{skill.path}</div>
      </div>
    </PageSheet>
  );
}
