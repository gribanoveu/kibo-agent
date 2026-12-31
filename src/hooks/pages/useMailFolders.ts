import { useEffect, useMemo, useRef, useState } from "react";
import { folderOptions, mailEditFolder, type FolderEdit, type InboxSnapshot } from "../../lib/pages/mail";
import { errorText, isUiError, t } from "../../lib/ui/i18n";

export function useMailFolders(snapshot: InboxSnapshot | undefined, reload: (folder: string | null) => void) {
  const session = snapshot?.session;
  const [open, show] = useState(false);
  const [edit, setEdit] = useState<FolderEdit>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [refresh, setRefresh] = useState(false);
  const [notice, setNotice] = useState("");
  const generation = useRef(0);
  const sending = useRef(false);
  const options = useMemo(() => folderOptions(snapshot?.folders ?? []), [snapshot?.folders]);
  const custom = options.filter((folder) => folder.kind === 12);
  const parents = [{ value: "", label: t("ui.mail.folderRoot") }, ...options.filter((folder) => folder.kind !== 6)];
  const target = edit && edit.kind !== "create" ? custom.find((folder) => folder.value === edit.id) : undefined;

  useEffect(() => {
    show(false);
    setEdit(undefined);
    setBusy(false);
    sending.current = false;
    return () => { generation.current++; };
  }, [session]);

  function change(next?: FolderEdit) {
    if (sending.current) return;
    setError("");
    setRefresh(false);
    setEdit(next);
  }

  function begin() {
    if (!session || sending.current) return;
    setNotice("");
    change(custom.length ? undefined : { kind: "create", parent: null, name: "" });
    show(true);
  }

  function rename(id: string) {
    const folder = snapshot?.folders.find((item) => item.id === id);
    if (folder) change({ kind: "rename", id, name: folder.name });
  }

  const valid = edit && (edit.kind === "delete" || (!!edit.name.trim() &&
    (edit.kind === "create" || edit.name.trim() !== snapshot?.folders.find((f) => f.id === edit.id)?.name)));

  async function submit() {
    if (!session || !edit || !valid || sending.current || refresh) return;
    const current = generation.current;
    sending.current = true;
    setBusy(true);
    setError("");
    try {
      const folder = await mailEditFolder(session, edit.kind === "delete" ? edit : { ...edit, name: edit.name.trim() });
      if (current !== generation.current) return;
      setNotice(t(edit.kind === "create" ? "ui.mail.folderCreated" : edit.kind === "rename"
        ? "ui.mail.folderRenamed" : "ui.mail.folderDeleted"));
      show(false);
      reload(folder);
    } catch (reason) {
      if (current !== generation.current) return;
      setError(errorText(reason));
      setRefresh(isUiError(reason) && ["mail.folderChanged", "mail.folderUnconfirmed", "mail.detached", "mail.access"].includes(reason.code));
    } finally {
      if (current === generation.current) {
        sending.current = false;
        setBusy(false);
      }
    }
  }

  return { open, edit, change, begin, rename, submit, valid, busy, error, refresh, custom, parents, target, notice,
    dismiss: () => setNotice(""),
    close: () => { if (!sending.current) show(false); },
    refreshList: () => { show(false); reload(null); },
  };
}
