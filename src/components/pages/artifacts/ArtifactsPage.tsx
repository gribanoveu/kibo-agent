import { useState } from "react";
import { AudioLines, ChevronRight, File, FileCode, FileText, Folder, FolderOpen, Image, MoreHorizontal } from "lucide-react";
import { Dropdown } from "../../ui/Dropdown";
import { Markdown } from "../../ui/Markdown";
import { Modal } from "../../ui/Modal";
import { Page, PageEmpty, PageSheet } from "../../ui/Page";
import { PrototypeFrame } from "./PrototypeFrame";
import { KIND_NAMES, useArtifacts, type Place, type Row } from "../../../hooks/pages/artifacts/useArtifacts";
import { useLiveRead } from "../../../hooks/ui/useLiveRead";
import { artifactRead, artifactUrl, onArtifactsChanged, type ArtifactFile, type ArtifactKind, type Collection, type FileView } from "../../../lib/pages/artifacts/artifacts";
import { sizeLabel } from "../../../lib/pages/artifacts/prototype";
import { matches } from "../../../lib/shortcuts";
import type { PageContext } from "../../pages";
import "./ArtifactsPage.css";
import { errorText, t, useT, locale } from "../../../lib/ui/i18n";

const FILE_ICONS: Record<FileView, typeof File> = {
  markdown: FileText,
  code: FileCode,
  html: FileCode,
  image: Image,
  audio: AudioLines,
  other: File,
};

const when = (rfc3339: string) =>
  new Date(rfc3339).toLocaleString(locale(), {
    day: "numeric",
    month: "short",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  });

/**
 * What the app made, as folders: a kind, its
 * collections — a meeting, a prototype — and their files, as a file manager
 * lists them. A click picks a row, a double click opens it, the crumbs
 * go back up; a file picked opens in the panel on the right. A row's
 * menu renames, deletes, shows in Finder, saves a file elsewhere.
 */
export function ArtifactsPage({ openPage, openChat, removeChat, chats }: PageContext) {
  useT();
  const artifacts = useArtifacts(chats.map((c) => c.id).join());
  const [picked, setPicked] = useState<string | null>(null);
  const [said, setSaid] = useState<{ text: string; error: boolean } | null>(null);
  const [renaming, setRenaming] = useState<{
    collection: Collection;
    title: string;
    error: string | null;
  } | null>(null);
  const [deleting, setDeleting] = useState<Collection | null>(null);
  const { place, collection } = artifacts;

  // What an action did, or why it did not, on the line over the list.
  const act = (work: () => Promise<unknown>) => {
    setSaid(null);
    work().catch((e) => setSaid({ text: errorText(e), error: true }));
  };
  const rename = () => {
    if (!renaming) return;
    const { collection: c, title } = renaming;
    artifacts.rename(c, title).then(
      () => setRenaming(null),
      (e) => setRenaming({ ...renaming, error: errorText(e) }),
    );
  };
  const remove = () => {
    if (!deleting) return;
    const c = deleting;
    setDeleting(null);
    act(async () => {
      if (!(await artifacts.remove(c, removeChat)))
        setSaid({
          text: t("ui.artifacts.turn_running"),
          error: true,
        });
    });
  };
  const saveAs = (file: ArtifactFile) => {
    const stem = (file.path.split("/").pop() ?? file.path).replace(/\.[^.]*$/, "");
    // A meeting's files are all called the same: the meeting names them. A prototype's page is the prototype.
    const name = !collection
      ? undefined
      : collection.kind === "meetings"
        ? `${collection.title} ${stem}`
        : file.path === collection.page
          ? collection.title
          : undefined;
    act(async () => {
      const dest = await artifacts.saveAs(file, name);
      if (dest)
        setSaid({
          text: t("ui.artifacts.saved_to", { name: dest.split(/[\\/]/).pop() ?? "" }),
          error: false,
        });
    });
  };
  const menu = (row: Row) => {
    if (row.type === "file")
      return [
        {
          value: "save",
          label: t("ui.artifacts.save_as"),
          hint: t("ui.artifacts.save_as.hint"),
          run: () => saveAs(row.file),
        },
      ];
    if (row.type !== "collection") return [];
    const c = row.collection;
    return [
      {
        value: "rename",
        label: t("ui.artifacts.rename"),
        hint: "",
        run: () => setRenaming({ collection: c, title: c.title, error: null }),
      },
      c.kind === "meetings"
        ? {
            value: "open",
            label: t("ui.artifacts.open_meetings"),
            hint: t("ui.artifacts.open_meetings.hint"),
            run: () => openPage("meetings", c.id),
          }
        : {
            value: "open",
            label: t("ui.artifacts.open_chat"),
            hint: t("ui.artifacts.open_chat.hint"),
            run: () => openChat(c.id),
          },
      {
        value: "reveal",
        label: t("ui.artifacts.reveal"),
        hint: t("ui.artifacts.reveal.hint"),
        run: () => act(() => artifacts.reveal(c)),
      },
      {
        value: "delete",
        label: t("ui.artifacts.delete"),
        hint: c.kind === "prototypes" ? t("ui.artifacts.delete.with_chat") : "",
        run: () => setDeleting(c),
      },
    ];
  };

  // A new place starts with nothing picked.
  const go = (to: () => void) => {
    to();
    setPicked(null);
  };
  const open = (row: Row) => {
    if (row.type === "kind") go(() => artifacts.openKind(row.kind));
    else if (row.type === "collection") go(() => artifacts.openCollection(row.collection.id));
    else if (row.type === "folder") go(() => artifacts.openFolder(row.path));
    else setPicked(row.id);
  };

  const file = artifacts.rows.find((row): row is Extract<Row, { type: "file" }> => row.type === "file" && row.id === picked)?.file;

  const crumbs: { label: string; to: Place }[] = [
    { label: t("ui.artifacts.title"), to: { kind: null, id: null, folder: "" } },
  ];
  if (place.kind)
    crumbs.push({
      label: t(KIND_NAMES[place.kind]),
      to: { kind: place.kind, id: null, folder: "" },
    });
  if (place.kind && place.id)
    crumbs.push({
      label: collection?.title ?? place.id,
      to: { ...place, folder: "" },
    });
  place.folder
    .split("/")
    .filter(Boolean)
    .forEach((name, at, all) =>
      crumbs.push({
        label: name,
        to: { ...place, folder: all.slice(0, at + 1).join("/") },
      }),
    );

  return (
    <Page
      title={t("ui.artifacts.title")}
      bar={
        <>
          {/* At the top the page's title already says where you are. */}
          {crumbs.length > 1 && (
            <nav className="artifacts-crumbs" aria-label={t("ui.artifacts.where")}>
              {crumbs.map((crumb, at) => (
                <span key={at} className="artifacts-crumb">
                  {at > 0 && <ChevronRight size={13} className="artifacts-crumb-sep" />}
                  <button type="button" aria-current={at === crumbs.length - 1 ? "page" : undefined} onClick={() => go(() => artifacts.go(crumb.to))}>
                    {crumb.label}
                  </button>
                </span>
              ))}
            </nav>
          )}
          <span className="artifacts-space" aria-label={t("ui.artifacts.space")}>
            {t("ui.artifacts.used", { size: sizeLabel(artifacts.used) })}
            {artifacts.free !== null && ` · ${t("ui.artifacts.free", { size: sizeLabel(artifacts.free) })}`}
          </span>
        </>
      }
      sheet={
        file && place.kind && place.id ? (
          <PageSheet icon={FILE_ICONS[file.view]} title={file.path.split("/").pop() ?? file.path} label={t("ui.artifacts.file_label", { path: file.path })} onClose={() => setPicked(null)}>
            <ArtifactViewer kind={place.kind} id={place.id} file={file} />
          </PageSheet>
        ) : undefined
      }
    >
      <div className="artifacts-body">
        {said && <p className={said.error ? "artifacts-error" : "artifacts-said"}>{said.text}</p>}
        {artifacts.error && <p className="artifacts-error">{artifacts.error}</p>}
        {!artifacts.error && artifacts.loaded && artifacts.rows.length === 0 && (
          <PageEmpty icon={FolderOpen}>
            {place.kind === null ? t("ui.artifacts.empty_root") : t("ui.artifacts.empty_folder")}
          </PageEmpty>
        )}
        {artifacts.rows.length > 0 && (
          <div className="artifacts-list" role="listbox" aria-label={t("ui.artifacts.contents")}>
            {artifacts.rows.map((row) => (
              <ArtifactRow
                key={row.id}
                row={row}
                picked={row.id === picked}
                onPick={() => (row.type === "file" ? open(row) : setPicked(row.id))}
                onOpen={() => open(row)}
                actions={menu(row)}
              />
            ))}
          </div>
        )}
      </div>
      <Modal
        title={t("ui.artifacts.rename_title", { name: renaming?.collection.title ?? "" })}
        open={renaming !== null}
        onClose={() => setRenaming(null)}
        footer={
          <>
            <button type="button" className="btn btn-ghost" onClick={() => setRenaming(null)}>
              {t("ui.common.cancel")}
            </button>
            <button type="button" className="btn btn-primary" disabled={!renaming?.title.trim()} onClick={rename}>
              {t("ui.common.rename")}
            </button>
          </>
        }
      >
        <input
          className="artifacts-rename"
          autoFocus
          value={renaming?.title ?? ""}
          aria-label={t("ui.artifacts.new_name")}
          onChange={(e) => renaming && setRenaming({ ...renaming, title: e.target.value, error: null })}
          // A form field's Enter, as in every settings form here — not a shortcut.
          onKeyDown={(e) => {
            if (!matches(e, "accept")) return;
            e.preventDefault();
            rename();
          }}
        />
        {renaming?.error && <p className="artifacts-error">{renaming.error}</p>}
      </Modal>
      <Modal
        title={t("ui.artifacts.delete.title", { name: deleting?.title ?? "" })}
        open={deleting !== null}
        onClose={() => setDeleting(null)}
        footer={
          <>
            <button type="button" className="btn btn-ghost" onClick={() => setDeleting(null)}>
              {t("ui.common.cancel")}
            </button>
            <button type="button" className="btn btn-primary" onClick={remove}>
              {t("ui.common.delete")}
            </button>
          </>
        }
      >
        <p className="artifacts-confirm">
          {deleting?.kind === "prototypes"
            ? t("ui.artifacts.delete.prototype", { name: deleting.title })
            : t("ui.artifacts.delete.meeting")}
        </p>
      </Modal>
    </Page>
  );
}

type Action = { value: string; label: string; hint: string; run: () => void };

function ArtifactRow({ row, picked, onPick, onOpen, actions }: { row: Row; picked: boolean; onPick: () => void; onOpen: () => void; actions: Action[] }) {
  const Icon = row.type === "file" ? FILE_ICONS[row.file.view] : Folder;
  const detail = row.type === "kind" ? `${row.count}` : row.type === "collection" ? when(row.collection.updated) : "";
  const bytes = row.type === "collection" ? row.collection.bytes : row.type === "folder" ? row.bytes : row.type === "file" ? row.file.bytes : 0;
  const shown = row.type === "kind" ? t(row.name) : row.name;
  return (
    <div role="presentation" className={`artifacts-row${picked ? " on" : ""}`}>
      <button
        type="button"
        role="option"
        data-sheet-opener
        aria-selected={picked}
        className="artifacts-row-main"
        onClick={onPick}
        onDoubleClick={onOpen}
      >
        <Icon size={15} className={row.type === "file" ? "artifacts-icon" : "artifacts-icon folder"} />
        <span className="artifacts-name">{row.type === "kind" ? t(row.name) : row.name}</span>
        <span className="artifacts-detail">{detail}</span>
        <span className="artifacts-size">{bytes > 0 ? sizeLabel(bytes) : ""}</span>
      </button>
      <span className="artifacts-menu">
        {actions.length > 0 && (
          <Dropdown
            label={
              <MoreHorizontal size={14} aria-label={t("ui.artifacts.actions", { name: shown })} />
            }
            title={t("ui.artifacts.actions", { name: shown })}
            options={actions.map(({ value, label, hint }) => ({
              value,
              label,
              hint: hint || undefined,
            }))}
            value=""
            onPick={(value) => actions.find((a) => a.value === value)?.run()}
            below
            right
          />
        )}
      </span>
    </div>
  );
}

/** A file as its `view` says: text read and drawn, the rest loaded from its protocol. */
export function ArtifactViewer({ kind, id, file }: { kind: ArtifactKind; id: string; file: ArtifactFile }) {
  const text = file.view === "markdown" || file.view === "code";
  const at = `${kind}/${id}/${file.path}`;
  const read = useLiveRead(() => artifactRead(kind, id, file.path).then((body) => ({ at, body })), onArtifactsChanged, { at: "", body: "" }, text, at);
  // What loads from its protocol is drawn again on the same signal: the
  // protocol answers `no-store`, so a new element fetches the file as it is now.
  const drawn = useLiveRead(() => Promise.resolve(Date.now()), onArtifactsChanged, 0, !text, at);
  const url = artifactUrl(kind, id, file.path);
  const name = file.path.split("/").pop() ?? file.path;

  if (text) {
    if (read.error) return <p className="artifacts-viewer-note error">{read.error}</p>;
    if (read.value.at !== at) return null;
    const body = file.view === "markdown" ? read.value.body : fenced(read.value.body, name);
    return (
      <div className="artifacts-text">
        <Markdown text={body} streaming={false} />
      </div>
    );
  }
  if (file.view === "html" && url) return <PrototypeFrame key={drawn.value} className="artifacts-frame" title={t("ui.artifacts.page", { name })} src={url} />;
  if (file.view === "image" && url) return <img key={drawn.value} className="artifacts-image" src={url} alt={name} />;
  if (file.view === "audio" && url) return <audio className="artifacts-audio" controls src={url} aria-label={t("ui.artifacts.recording", { name })} />;
  return (
    <p className="artifacts-viewer-note">
      {t("ui.artifacts.no_preview", { name, size: sizeLabel(file.bytes) })}
    </p>
  );
}

/** `text` as one code block of its file's language, in a fence longer than any run of backticks in it. */
export function fenced(text: string, name: string): string {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(Math.max(3, longest + 1));
  const dot = name.lastIndexOf(".");
  return `${fence}${dot > 0 ? name.slice(dot + 1) : ""}\n${text}\n${fence}`;
}
