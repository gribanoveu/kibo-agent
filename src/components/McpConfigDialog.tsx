import { Modal } from "./Modal";
import { McpInstall } from "./McpInstall";
import { t } from "../lib/i18n";
import { ConfigFileEditor } from "./ConfigFileEditor";
import { mergeMcp } from "../lib/configSnippets";
import type { McpView } from "../lib/mcp";
import type { EntryDialog } from "../hooks/useConfigDialogs";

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
  return (
    <Modal
      title={dialog === "json" || dialog === null ? t("ui.mcp.dialog.file") : dialog.entry ?? t("ui.mcp.dialog.add")}
      wide
      open={dialog !== null}
      onClose={onClose}
    >
      {dialog !== null && dialog !== "json" ? (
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
        note={<>{t("ui.mcp.dialog.note", { path: view?.path || t("ui.mcp.dialog.app_dir") })}</>}
      />
      )}
    </Modal>
  );
}