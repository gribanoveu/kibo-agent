// Namespace, not a named import: test files mock core with `invoke` alone, and
// a named `convertFileSrc` would fail their module load. Only the viewer's
// path ever calls it.
import * as tauriCore from "@tauri-apps/api/core";

/**
 * A document's relative picture as an absolute path under its folder
 * (`docs/91`): the viewer's `Image` turns the result into an asset-protocol
 * URL. `null` is a picture the window must not ask for — an escape above the
 * folder, a root-relative path, a broken %-escape — and the placeholder says
 * so instead. Backslashes become separators first: on Windows a `..\` segment
 * is the same escape as `../`.
 */
export function resolveViewerImage(baseDir: string, src: string): string | null {
  const path = src.split(/[?#]/)[0];
  if (path.startsWith("/")) return null;
  let decoded: string;
  try {
    decoded = decodeURIComponent(path);
  } catch {
    return null;
  }
  const parts: string[] = [];
  for (const seg of decoded.replace(/\\/g, "/").split("/")) {
    if (seg === "" || seg === ".") continue;
    if (seg === "..") {
      if (parts.length === 0) return null;
      parts.pop();
      continue;
    }
    parts.push(seg);
  }
  if (parts.length === 0) return null;
  return `${baseDir}/${parts.join("/")}`;
}

/** A local file as the webview may load it: the asset protocol's URL (`docs/91`). */
export const fileAssetUrl = (path: string) => tauriCore.convertFileSrc(path);
