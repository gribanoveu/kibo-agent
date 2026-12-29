import { t } from "../../lib/ui/i18n";
import { Modal } from "../ui/Modal";
import { HookForm } from "./ConfigEntryForm";
import { ConfigFileEditor } from "./ConfigFileEditor";
import { mergeHooks } from "../../lib/configSnippets";
import type { HooksView } from "../../lib/config/agentHooks";
import type { EntryDialog } from "../../hooks/config/useConfigDialogs";

/** The hooks file's dialog: one hook's form, or the whole file as JSON. */
export function HooksConfigDialog({
  dialog,
  view,
  error,
  onSave,
  onClose,
  onEditJson,
}: {
  dialog: EntryDialog<number>;
  view: HooksView | null;
  error: string | null;
  onSave: (text: string) => Promise<boolean>;
  onClose: () => void;
  onEditJson: () => void;
}) {
  return (
    <Modal
      title={
        dialog === "json" || dialog === null
          ? t("ui.hooks.title")
          : dialog.entry === null
            ? t("ui.hooks.add")
            : t("ui.hooks.edit")
      }
      wide={dialog === "json"}
      open={dialog !== null}
      onClose={onClose}
    >
      {dialog !== null && dialog !== "json" ? (
        <HookForm
          key={dialog.entry ?? -1}
          index={dialog.entry}
          text={view?.text}
          error={error}
          onSave={onSave}
          onClose={onClose}
          onEditJson={onEditJson}
        />
      ) : (
      <ConfigFileEditor
        label={t("ui.hooks.config")}
        merge={mergeHooks}
        text={view?.text}
        error={error}
        onSave={onSave}
        onClose={onClose}
        note={
          <>
            {t("ui.hooks.note", { path: view?.path || t("ui.mcp.dialog.app_dir") })}
          </>
        }
      />
      )}
    </Modal>
  );
}