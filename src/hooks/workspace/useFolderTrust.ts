import { useCallback, useEffect, useState } from "react";
import { folderTrust, type FolderTrust, setFolderTrust } from "../../lib/config/skills";
import { errorText } from "../../lib/ui/i18n";

/**
 * Whether the open folder is trusted with its own skills and `/` commands,
 * read each time another folder opens. Asks on its own only about a folder
 * that has some and was never asked about; `ask` opens the question again.
 * `onDecided` runs after an answer is saved — what reads the folder's
 * commands reads again.
 */
export function useFolderTrust(workspace: string | null, onDecided: () => void) {
  const [trust, setTrust] = useState<FolderTrust | null>(null);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let live = true;
    setAsking(false);
    setError(null);
    folderTrust(workspace).then(
      (read) => {
        if (!live) return;
        setTrust(read);
        setAsking(!!read?.needed && read.trusted === null);
      },
      () => live && setTrust(null),
    );
    return () => {
      live = false;
    };
  }, [workspace]);

  const decide = useCallback(
    async (trusted: boolean) => {
      try {
        await setFolderTrust(workspace, trusted);
        setTrust((read) => read && { ...read, trusted });
        setAsking(false);
        onDecided();
      } catch (e) {
        setError(errorText(e));
      }
    },
    [onDecided, workspace],
  );

  return {
    trust,
    asking,
    error,
    ask: useCallback(() => setAsking(true), []),
    close: useCallback(() => setAsking(false), []),
    decide,
  };
}
