import { ErrorNote } from "../../ui/ErrorNote";
import type { useMailFolders } from "../../../hooks/pages/useMailFolders";
import { useT } from "../../../lib/ui/i18n";
import { ArrowLeft, Folder, FolderPlus, Pencil, Trash2 } from "../../icons";
import { Dropdown } from "../../ui/Dropdown";
import { PageSheet } from "../../ui/Page";
import "./MailFoldersSheet.css";

export function MailFoldersSheet({ folders }: { folders: ReturnType<typeof useMailFolders> }) {
  const t = useT();
  const { open, edit, busy, change, close, parents, target, refresh } = folders;
  if (!open) return null;
  const title = t(!edit ? "ui.mail.manageFolders" : edit.kind === "create" ? "ui.mail.newFolder"
    : edit.kind === "rename" ? "ui.mail.renameFolder" : "ui.mail.deleteFolder");
  const footer = edit && <>
    <button type="button" className="btn btn-ghost" disabled={busy}
      onClick={close}>{t("ui.common.cancel")}</button>
    {refresh ? <button type="button" className="btn btn-primary" onClick={folders.refreshList}>{t("ui.mail.refresh")}</button>
      : <button type="button" className={edit.kind === "delete" ? "btn mail-folder-delete" : "btn btn-primary"}
        disabled={busy || !folders.valid} onClick={folders.submit}>{title}</button>}
  </>;
  const back = edit && folders.custom.length > 0 && !refresh && (
    <button type="button" className="btn btn-ghost" disabled={busy} onClick={() => change()}>
      <ArrowLeft size={14} />{t("ui.mail.backToList")}
    </button>
  );
  return <PageSheet icon={Folder} title={title} label={title} onClose={close} actions={back}>
    <div className="mail-folders">
      {!edit && <>
        <button type="button" className="btn btn-ghost" onClick={() => change({ kind: "create", name: "", parent: null })}>
          <FolderPlus size={15} />{t("ui.mail.newFolder")}
        </button>
        {folders.custom.map(({ value, label }) => <div className="mail-folder-row" key={value}>
          <Folder size={15} /><span dir="auto">{label}</span>
          <button type="button" className="iconbtn" title={t("ui.mail.renameFolder")}
            aria-label={t("ui.mail.renameNamedFolder", { folder: label })} onClick={() => folders.rename(value)}><Pencil size={15} /></button>
          <button type="button" className="iconbtn" title={t("ui.mail.deleteFolder")}
            aria-label={t("ui.mail.deleteNamedFolder", { folder: label })} onClick={() => change({ kind: "delete", id: value })}><Trash2 size={15} /></button>
        </div>)}
      </>}
      {edit?.kind === "create" && <div className="mail-folder-parent">
        <span>{t("ui.mail.folderParent")}</span>
        <Dropdown below locked={busy || refresh} value={edit.parent ?? ""} options={parents}
          label={<span>{parents.find((item) => item.value === (edit.parent ?? ""))?.label}</span>}
          title={t("ui.mail.folderParent")} onPick={(value) => change({ ...edit, parent: value || null })} />
      </div>}
      {edit?.kind === "rename" && <p dir="auto">{target?.label}</p>}
      {edit && edit.kind !== "delete" && <label>{t("ui.mail.folderName")}
        <input autoFocus maxLength={255} disabled={busy || refresh} value={edit.name}
          onChange={(e) => change({ ...edit, name: e.target.value })} />
      </label>}
      {edit?.kind === "delete" && <p>{t("ui.mail.deleteFolderWarning", { folder: target?.label ?? "" })}</p>}
      {folders.error && <ErrorNote message={folders.error} />}
    </div>
    {footer && <div className="mail-sheet-actions">{footer}</div>}
  </PageSheet>;
}
