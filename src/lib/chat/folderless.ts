/**
 * Whether the chat on screen works without a project folder: its session
 * already does, or a fresh draft is folderless (picked so, or no folder is
 * open in the window). `shownWorkspacePath` is then null even when another
 * project stays open behind the chat in `workspace.path`.
 */
export function isFolderlessView(sessionFolderless: boolean, draftFolderless: boolean, unstarted: boolean, openFolder: string | null): boolean {
  return sessionFolderless || (unstarted && (draftFolderless || openFolder === null));
}
