import { Modal } from "../ui/Modal";
import { McpInstall } from "./McpInstall";
import { t } from "../../lib/ui/i18n";
import { ConfigFileEditor } from "./ConfigFileEditor";
import { mergeMcp } from "../../lib/configSnippets";
import type { McpView } from "../../lib/config/mcp";
import type { EntryDialog } from "../../hooks/config/useConfigDialogs";

/** The MCP file's dialog: one server's form, or the whole file as JSON. */
export function McpConfigDialog({
  dialog,
  view,
  error,
  onSave,
  onClose,
  onEditJson,
}: {
  dialog: EntryDialog<string>;
  view: McpView | null;
  error: string | null;
  onSave: (text: string) => Promise<boolean>;
  onClose: () => void;
  onEditJson: () => void;
}) {
  const wholeFile = dialog === "json" || dialog === null;
  // What the format is and where the file lives comes as an ⓘ beside the
  // title: a sentence the reader wants once and then knows, not a column
  // beside the box.
  return (
    <Modal
      title={wholeFile ? t("ui.mcp.dialog.file") : dialog.entry ?? t("ui.mcp.dialog.add")}
      titleInfo={
        wholeFile ? t("ui.mcp.dialog.note", { path: view?.path || t("ui.mcp.dialog.app_dir") }) : undefined
      }
      wide
      open={dialog !== null}
      onClose={onClose}
    >
      {!wholeFile ? (
        <McpInstall
          key={dialog.entry ?? ""}
          name={dialog.entry}
          text={view?.text}
          path={view?.path ?? ""}
          error={error}
          onSave={onSave}
          onClose={onClose}
          onEditJson={onEditJson}
        />
      ) : (
      <ConfigFileEditor
        label={t("ui.mcp.dialog.label")}
        merge={mergeMcp}
        text={view?.text}
        error={error}
        onSave={onSave}
        onClose={onClose}
      />
      )}
    </Modal>
  );
}