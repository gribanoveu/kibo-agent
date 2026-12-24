import { useEffect, useRef, useState } from "react";
import { AppWindow, Download, FolderOpen, Images, Maximize2, Minimize2, MousePointerClick, Play, RotateCcw, RotateCw, Wrench, X } from "lucide-react";
import { Dropdown } from "../../ui/Dropdown";
import { PrototypeAssets } from "./PrototypeAssets";
import { PrototypeFrame } from "./PrototypeFrame";
import { PrototypeCanvas } from "./PrototypeCanvas";
import { usePrototypeCanvas } from "../../../hooks/pages/artifacts/usePrototypeCanvas";
import type { PrototypePreview as Preview } from "../../../hooks/pages/artifacts/usePrototypePreview";
import { pickSavePath } from "../../../lib/ui/dialog";
import { exportPrototype, pointedOf, revealPrototype } from "../../../lib/pages/artifacts/prototype";
import "./PrototypePreview.css";
import { errorText, t } from "../../../lib/ui/i18n";

type Props = {
  preview: Preview;
  chatId: string;
  onNotify: (message: string) => void;
  /** Puts the folder back to the version shown; absent while a turn is under way. */
  onRestore?: (version: number) => void;
};

/** The working folder as it is now, in the picker beside the versions. */
const NOW = "now";

/**
 * The Preview panel in the column right of a Prototype chat: the page in a
 * sandboxed frame (`PrototypeFrame`, docs/31-prototype-role.md, decision 4).
 * What goes wrong on the page arrives as a message (`prototype_protocol`'s
 * reporter) and is listed under it, to hand to the model.
 */
export function PrototypePreview(props: Props) {
  const { preview, chatId } = props;
  if (preview.canvasKey !== null) {
    return <CanvasPanel key={JSON.stringify([chatId, preview.shown])} {...props} />;
  }
  return <PreviewPanel {...props} />;
}

function CanvasPanel(props: Props) {
  const canvas = usePrototypeCanvas(props.chatId, props.preview, props.onNotify);
  return <PreviewPanel {...props} canvas={canvas} />;
}

function PreviewPanel({ preview, chatId, onNotify, onRestore, canvas }: Props & { canvas?: ReturnType<typeof usePrototypeCanvas> }) {
  const frame = useRef<HTMLIFrameElement>(null);
  const [errors, setErrors] = useState<string[]>([]);
  // The pointer is on in the page: the next click there names an element.
  const [legacyPicking, setPicking] = useState(false);
  const picking = canvas?.picking ?? legacyPicking;
  // What the listener below reads as it is now, not as it was when the frame was drawn.
  const now = useRef({ picking, page: preview.page?.path, point: preview.point });
  now.current = { picking, page: preview.page?.path, point: preview.point };

  // Each drawing of the page reports its own; a frame drawn anew starts clean,
  // its pointer off.
  useEffect(() => {
    if (canvas) return;
    setErrors([]);
    setPicking(false);
    const heard = (e: MessageEvent) => {
      // Only this frame's, and only what the panel's scripts send.
      if (e.source !== frame.current?.contentWindow) return;
      const data = e.data as { kibo?: unknown; message?: unknown } | null;
      if (data?.kibo === "page-error" && typeof data.message === "string") {
        const message = data.message;
        setErrors((was) => (was.includes(message) ? was : [...was, message].slice(-3)));
      }
      // An element only while the user asked for one: the page cannot put one there itself.
      if (data?.kibo === "picked" && now.current.picking && now.current.page) {
        const pointed = pointedOf(data, now.current.page);
        if (pointed) now.current.point(pointed);
        setPicking(false);
      }
      if (data?.kibo === "pick-cancelled") setPicking(false);
    };
    addEventListener("message", heard);
    return () => removeEventListener("message", heard);
  }, [preview.key]);

  const options = [
    { value: NOW, label: t("ui.proto.version.now"), hint: t("ui.proto.version.now.hint") },
    ...preview.versions
      .slice()
      .reverse()
      .map((v) => ({ value: `${v.version}`, label: t("ui.proto.version.n", { version: v.version }), hint: v.title })),
  ];
  const value = preview.shown === null ? NOW : `${preview.shown}`;

  // Legacy HTML supports picking only in the working folder. Canvas snapshots carry their version.
  const pointer = () => {
    if (canvas) return canvas.togglePointer();
    frame.current?.contentWindow?.postMessage({ kibo: picking ? "pick-stop" : "pick" }, "*");
    setPicking(!picking);
  };

  const pointerButton = (canvas || preview.shown === null) && (
    <button
      type="button"
      className={`iconbtn canvas-pointer${picking ? " on" : ""}`}
      title={picking ? t("ui.proto.point.stop") : t("ui.proto.point.start")}
      aria-pressed={picking}
      onClick={pointer}
    >
      <MousePointerClick size={14} />
    </button>
  );

  // The page over the whole screen, as a deck's own F does from inside it. The
  // frame itself goes full screen — the page's origin is not the panel's to
  // reach — and is focused, so the deck's keys turn its slides; Escape ends it.
  const play = () => {
    if (canvas) {
      canvas.enter(null);
      void canvas.player.start(canvas.canvas?.kind === "deck" ? canvas.canvas.frames[canvas.slideIndex]?.id : undefined);
      return;
    }
    const page = frame.current;
    page?.requestFullscreen().then(
      () => page.focus(),
      (e) => onNotify(t("ui.proto.fullscreen.refused", { reason: errorText(e) })),
    );
  };

  // One file, the libraries in it, of what the panel shows now.
  const saveAs = async (frame?: { title: string; path: string }) => {
    const page = frame ?? preview.page;
    if (!page) return;
    try {
      const path = await pickSavePath(page.title, "html");
      if (!path) return;
      await exportPrototype(chatId, preview.shown, canvas && !frame ? "canvas.json" : page.path, path);
      onNotify(t("ui.proto.saved", { name: path.split(/[\\/]/).pop() ?? path }));
    } catch (e) {
      onNotify(errorText(e));
    }
  };

  return (
    <aside className="prototype-preview">
      <div className="prototype-preview-head">
        <h2 className="prototype-preview-title">
          <AppWindow size={14} />
          <span className="prototype-preview-title-text">{t("ui.proto.preview")}</span>
        </h2>
        <Dropdown
          title={t("ui.proto.version.pick")}
          heading={t("ui.proto.version.show")}
          label={value === NOW ? t("ui.proto.version.now") : t("ui.proto.version.n", { version: value })}
          options={options}
          value={value}
          onPick={(picked) => preview.show(picked === NOW ? null : Number(picked))}
          below
          right
        />
        {preview.shown !== null && (
          <button
            type="button"
            className="prototype-preview-restore"
            title={onRestore ? t("ui.proto.restore.hint") : t("ui.proto.restore.wait")}
            disabled={!onRestore}
            onClick={() => preview.shown !== null && onRestore?.(preview.shown)}
          >
            <RotateCcw size={12} />
            <span className="prototype-preview-restore-label">{t("ui.proto.restore")}</span>
          </button>
        )}
        {!canvas && pointerButton}
        <button
          type="button"
          className={`iconbtn prototype-preview-assets${preview.assetsOpen ? " on" : ""}`}
          title={preview.assetsOpen ? t("ui.proto.assets.hide") : t("ui.proto.assets.show")}
          aria-pressed={preview.assetsOpen}
          onClick={preview.toggleAssets}
        >
          <Images size={13} />
          {(preview.assets?.assets.length ?? 0) > 0 && <span>{preview.assets?.assets.length}</span>}
        </button>
        <button type="button" className="iconbtn" title={t("ui.proto.play")} disabled={canvas ? !canvas.player.first : !preview.url} onClick={play}>
          <Play size={13} />
        </button>
        <button type="button" className="iconbtn" title={t("ui.proto.reload")} onClick={preview.refresh}>
          <RotateCw size={13} />
        </button>
        <button type="button" className="iconbtn" title={t("ui.proto.save")} disabled={canvas ? !canvas.player.first : !preview.page} onClick={() => void saveAs()}>
          <Download size={13} />
        </button>
        <button
          type="button"
          className="iconbtn"
          title={t("ui.proto.folder")}
          onClick={() => revealPrototype(chatId).catch((e) => onNotify(errorText(e)))}
        >
          <FolderOpen size={13} />
        </button>
        <button
          type="button"
          className="iconbtn"
          title={preview.expanded ? t("ui.proto.collapse") : t("ui.proto.expand")}
          aria-pressed={preview.expanded}
          onClick={preview.toggleExpanded}
        >
          {preview.expanded ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
        </button>
        <button type="button" className="iconbtn" title={t("ui.proto.close")} onClick={preview.close}>
          <X size={14} />
        </button>
      </div>
      {!preview.url && <p className="prototype-preview-empty">{t("ui.proto.empty")}</p>}
      {canvas ? (
        <PrototypeCanvas pointerButton={pointerButton} saveFrame={saveAs} board={canvas} preview={preview} chatId={chatId} />
      ) : preview.url && (
        <PrototypeFrame key={preview.key} ref={frame} className="prototype-preview-frame" title={t("ui.proto.frame")} src={preview.url} />
      )}
      {errors.length > 0 && (
        <div className="prototype-preview-errors">
          {errors.map((message) => (
            <div key={message} className="prototype-preview-error">
              <span className="prototype-preview-error-text">{message}</span>
              <button
                type="button"
                className="prototype-preview-fix"
                title={t("ui.proto.fix.hint")}
                onClick={() => preview.askFix(`The page shows an error: ${message}. Fix it.`)}
              >
                <Wrench size={12} />
                {t("ui.proto.fix")}
              </button>
            </div>
          ))}
        </div>
      )}
      <PrototypeAssets preview={preview} chatId={chatId} onNotify={onNotify} />
    </aside>
  );
}
