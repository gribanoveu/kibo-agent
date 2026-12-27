// A Markdown file opened with the app, in a window of its own
// (src-tauri/src/commands/window/viewer.rs). Only the Markdown and the theme come
// along: none of App's hooks, so no folder, index or agent starts for it.
import React, { useEffect, useState, type CSSProperties } from "react";
import ReactDOM from "react-dom/client";
import "@fontsource-variable/rubik/index.css";
import "@fontsource/ibm-plex-sans/400.css";
import "@fontsource/ibm-plex-sans/600.css";
import "@fontsource/jetbrains-mono/400.css";
import "./styles/tokens.css";
import "./viewer.css";
import { Markdown } from "./components/ui/Markdown";
import { Titlebar } from "./components/window/Titlebar";
import { useTheme } from "./hooks/settings/useTheme";
import { AArrowDown, AArrowUp } from "./components/icons";
import { useShortcuts } from "./hooks/ui/useShortcuts";
import { useViewerTextSize } from "./hooks/settings/useViewerTextSize";
import { shortcutText } from "./lib/shortcuts";
import { nativeFrame, nativeMenu, viewerFile, viewerUiLanguage, windowsFrame } from "./lib/window/window";
import { fileAssetUrl } from "./lib/window/viewerImage";
import { startLanguage, errorText, t, useT } from "./lib/ui/i18n";
import { watchFrontendErrors } from "./lib/window/frontendLog";
import { ErrorBoundary } from "./components/ui/ErrorBoundary";

document.addEventListener("contextmenu", (e) => nativeMenu(e) || e.preventDefault());
// Before the first render, as the main window does: a failure this window
// reports to the same table (`~/.kibo/logs.db`) and keeps the same card for.
watchFrontendErrors();

// This window has its own command for the setting: it may not call the main one.
void startLanguage(viewerUiLanguage);

function Viewer() {
  useTheme();
  // Redraws the window's own three buttons when the language changes.
  useT();
  const size = useViewerTextSize();
  useShortcuts({ textLarger: size.larger, textSmaller: size.smaller, textReset: size.reset });
  const [file, setFile] = useState<{ name: string; text: string; dir: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  useEffect(() => {
    viewerFile().then(setFile, (e: unknown) => setError(errorText(e)));
  }, []);
  return (
    <div className={`viewer${nativeFrame || windowsFrame ? " framed" : ""}`}>
      <Titlebar
        actions={
          <>
            <button type="button" className="viewer-size" title={t("ui.viewer.smaller", { keys: shortcutText("textSmaller") })} aria-label={t("ui.shortcut.textSmaller")} onClick={size.smaller}>
              <AArrowDown size={15} aria-hidden />
            </button>
            <button type="button" className="viewer-size percent" title={t("ui.viewer.reset", { keys: shortcutText("textReset") })} onClick={size.reset}>
              {size.scale !== null && `${Math.round(size.scale * 100)}%`}
            </button>
            <button type="button" className="viewer-size" title={t("ui.viewer.larger", { keys: shortcutText("textLarger") })} aria-label={t("ui.shortcut.textLarger")} onClick={size.larger}>
              <AArrowUp size={15} aria-hidden />
            </button>
          </>
        }
      >
        {file?.name}
      </Titlebar>
      <main className="viewer-scroll chat-text" style={{ "--chat-font-scale": size.scale ?? undefined } as CSSProperties}>
        <article className="viewer-page">
          {error !== null ? (
            <p className="viewer-error">{error}</p>
          ) : (
            file !== null && size.scale !== null && <Markdown text={file.text} streaming={false} baseDir={file.dir} assetUrl={fileAssetUrl} />
          )}
        </article>
      </main>
    </div>
  );
}

ReactDOM.createRoot(document.getElementById("root") as HTMLElement).render(
  <React.StrictMode>
    <ErrorBoundary>
      <Viewer />
    </ErrorBoundary>
  </React.StrictMode>,
);
