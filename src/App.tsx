import { Activity, Fragment, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Sidebar } from "./components/window/Sidebar";
import { ChatPanel } from "./components/chat/thread/ChatPanel";
import { UpdateNotice } from "./components/window/UpdateNotice";
import { AgentSheet } from "./components/agents/AgentSheet";
import { PlanSheet } from "./components/chat/plan/PlanSheet";
import { RuleSheet } from "./components/config/RuleSheet";
import { SkillSheet } from "./components/config/SkillSheet";
import { Composer } from "./components/chat/composer/Composer";
import { UsageGlance } from "./components/usage/UsageGlance";
import { PlainChat } from "./components/chat/PlainChat";
import { StartBackdrop } from "./components/onboarding/StartBackdrop";
import { FolderTab } from "./components/workspace/folder/FolderTab";
import { AsidePanel } from "./components/window/AsidePanel";
import { PaneRail } from "./components/window/PaneRail";
import { PrototypePreview } from "./components/pages/artifacts/PrototypePreview";
import { FileViewer } from "./components/workspace/files/FileViewer";
import { PANES, type PaneContext } from "./components/panes";
import { Modal } from "./components/ui/Modal";
import { type SettingsSection } from "./components/settings/Settings";
import { SettingsDialog } from "./components/settings/SettingsDialog";
import { ToolLog } from "./components/chat/cards/ToolLog";
import { McpConfigDialog } from "./components/config/McpConfigDialog";
import { HooksConfigDialog } from "./components/config/HooksConfigDialog";
import { PanelResizeHandle } from "./components/ui/PanelResizeHandle";
import { Columns } from "./components/ui/Columns";
import { pagesShown, type PageDef } from "./components/pages";
import { useFeatures } from "./hooks/pages/catalog/useFeatures";
import { usePages } from "./hooks/pages/usePages";
import { useDocks } from "./hooks/window/useDocks";
import { useConfigDialogs } from "./hooks/config/useConfigDialogs";
import { useSidebarActions } from "./hooks/chat/useSidebarActions";
import { useChatRouting } from "./hooks/chat/useChatRouting";
import { useComposerCommands } from "./hooks/chat/useComposerCommands";
import { ChatSwitcher } from "./components/chat/ChatSwitcher";
import { Toast } from "./components/ui/Toast";
import { History, PanelLeft, Plus } from "./components/icons";
import { Titlebar } from "./components/window/Titlebar";
import { shortcutText } from "./lib/shortcuts";
import { useAgentTurn } from "./hooks/chat/useAgentTurn";
import { usePlainChat } from "./hooks/chat/usePlainChat";
import { usePrototypePreview } from "./hooks/pages/artifacts/usePrototypePreview";
import { useChatHistory } from "./hooks/chat/useChatHistory";
import { useChatGroups } from "./hooks/chat/useChatGroups";
import { modelChoices, useLlmSettings } from "./hooks/settings/useLlmSettings";
import { useUiLanguage } from "./hooks/settings/useUiLanguage";
import { useKubeconfigs } from "./hooks/pages/kube/useKubeconfigs";
import { useWorkspace } from "./hooks/workspace/useWorkspace";
import { useOnboarding } from "./hooks/onboarding/useOnboarding";
import { Onboarding } from "./components/onboarding/Onboarding";
import { Tour } from "./components/onboarding/Tour";
import { useIndexStatus } from "./hooks/workspace/useIndexStatus";
import { useAppUpdate } from "./hooks/window/useAppUpdate";
import { useMcp } from "./hooks/config/useMcp";
import { useHooks } from "./hooks/config/useHooks";
import { useSkills } from "./hooks/config/useSkills";
import { useToolLog } from "./hooks/chat/useToolLog";
import { errorText, t, useT } from "./lib/ui/i18n";
import { PANE_RAIL, usePanelSizes } from "./hooks/window/usePanelSizes";
import { sideOf, useTheme } from "./hooks/settings/useTheme";
import { useChatFontSize } from "./hooks/settings/useChatFontSize";
import { useGitBranch, useWorktreeOf } from "./hooks/workspace/useGitBranch";
import { useChangeTotals } from "./hooks/workspace/useChangeTotals";
import { useToast } from "./hooks/ui/useToast";
import { nativeFrame, windowsFrame } from "./lib/window/window";
import { useApprovalMemory } from "./hooks/chat/useApprovalMemory";
import { useFolderConversation } from "./hooks/chat/useFolderConversation";
import { chatDraftKey, forgetChatDraft } from "./hooks/chat/useChatDraft";
import { forgetKeptPictures } from "./hooks/chat/useAttachments";
import { useTurnAlerts } from "./hooks/chat/useTurnAlerts";
import { useRunningProcesses } from "./hooks/agents/useProcesses";
import { DEFAULT_ALERTS, isAlertPrefs } from "./lib/window/attention";
import { isBoolean, useStoredState } from "./hooks/ui/useStoredState";
import { removeHook, removeMcpServer } from "./lib/configEntries";
import { togglePane, toggleTerminal } from "./lib/window/docks";
import { useShortcuts } from "./hooks/ui/useShortcuts";
import { type ApprovalMode, type PendingToolCall, previewCalls } from "./lib/chat/chat";
import type { ImagePart } from "./lib/chat/images";
import { type ChatSummary, revealFolderlessChat } from "./lib/chat/savedChats";
import { isFolderlessView } from "./lib/chat/folderless";
import { DEFAULT_TURN_LIMITS, policyProvider } from "./lib/settings/settings";
import type { TurnState } from "./lib/chatTurnReducer";
import { isAppMode, type AppMode } from "./types";
import { turnsIn, useFolderSwitch } from "./hooks/workspace/useFolderSwitch";
import { fileLink, useOpenFiles } from "./hooks/workspace/useOpenFiles";
import type { RuleListItem, SkillListItem } from "./lib/config/skills";
import { FolderSwitchDialog } from "./components/workspace/folder/FolderSwitchDialog";
import { FolderTrustDialog } from "./components/workspace/folder/FolderTrustDialog";
import { useFolderTrust } from "./hooks/workspace/useFolderTrust";
import { useBranchPicker } from "./hooks/workspace/useBranchPicker";
import { BranchConflictDialog } from "./components/workspace/git/BranchConflictDialog";
import { releaseWorktree, useWorktreeRemoval } from "./hooks/workspace/useWorktreeRemoval";
import { usePullRequest } from "./hooks/workspace/usePullRequest";
import { WorktreeRemoveDialog } from "./components/workspace/git/WorktreeRemoveDialog";
import { RewindDialog } from "./components/chat/RewindDialog";
import { useRewind } from "./hooks/chat/useRewind";
import { useCommandFiles } from "./hooks/chat/useCommandFiles";
import { useMcpPrompts } from "./hooks/chat/useMcpPrompts";
import "./App.css";
import type { AgentFocus } from "./lib/chat/describeTool";

/** The open chat's name. A chat's first turn ends before it is saved and named: its first message is its name. */
function chatName(chats: ChatSummary[], id: string | null, turn: TurnState): string | null {
  return chats.find((one) => one.id === id)?.title ?? turn.blocks.find((block) => block.kind === "user")?.text ?? null;
}

export default function App() {
  // Agent works in the open folder; Chat only talks. Chat's conversations live
  // here rather than in its panel: the sidebar lists them, and a reply keeps
  // arriving while Agent is shown.
  const [mode, setMode] = useStoredState<AppMode>("atlas-mode", "agent", isAppMode);
  const agentMode = mode === "agent";
  // Files left, the file in the middle, the chat right: for reading and writing documents.
  const [ideLayout, setIdeLayout] = useStoredState("atlas-ide-layout", false, isBoolean);
  // The tour points at the sidebar. Temporarily show it even when a
  // previous launch left the IDE layout selected.
  const [tourOpen, setTourOpen] = useState(false);
  const ide = agentMode && ideLayout && !tourOpen;
  // A sidebar page in the chat's place; picking a mode or a chat leaves it.
  const features = useFeatures();
  const pages = pagesShown(features.isOn);
  const pageTabs = usePages(ide, pages);
  const { onPage, pageItem, openPages, openPage, leavePage } = pageTabs;
  // Before Chat mode: a new chat starts at the kubeconfig picked last.
  const kube = useKubeconfigs();
  const llm = useLlmSettings();
  const uiLanguage = useUiLanguage();
  // The first-run screen: up when the settings say no provider is saved, and
  // never asked twice in one launch (docs/66-onboarding.md).
  const toast = useToast();
  const onboarding = useOnboarding(llm.settings, toast.show);
  // The first run hands the window over as the agent's: a chat mode left from
  // an earlier launch has no panel menu, folder or Overview, and the wizard
  // talks about the window the agent works in. Switched under the screen, so
  // the tour that follows finds what it names.
  useEffect(() => {
    if (onboarding.open) setMode("agent");
  }, [onboarding.open, setMode]);
  // Each provider's own model pin, auto resolved: the cache-miss hint compares
  // the model a turn actually sends, not the chip's display label.
  const providerModels = Object.fromEntries((llm.settings?.providers ?? []).map((p) => [p.id, p.model ?? llm.served[p.id]?.[0] ?? null]));
  // The global choice goes to the chat hooks: its pair is what a new chat's
  // first save stamps.
  const plain = usePlainChat(kube.active?.name ?? null, llm.models.current, !agentMode && !onPage, providerModels, features.isOn);
  const prototypePreview = usePrototypePreview(plain.chatId, plain.role === "prototype" ? plain.turn.blocks : null,
    plain.turn.status === "running" || plain.turn.status === "awaitingApproval");
  // Held here, not in the Changes pane: closing the pane, or moving it to the
  // other dock, would otherwise throw away a message half written. A different
  // folder is a different repository, and starts empty.
  const [commitMessage, setCommitMessage] = useState("");
  // The title bar's room for the chat's header, once it is on screen.
  const [chatColumn, setChatColumn] = useState<HTMLElement | null>(null);
  const [headSlot, setHeadSlot] = useState<HTMLDivElement | null>(null);
  // Which background process a chat row asked the Terminal tab to show — `null`
  // for the list. The row and the tab are in different subtrees, so it passes through here.
  const [processFocus, setProcessFocus] = useState<{ id: number | null } | null>(null);
  // The helper run opened in a sheet over the chat, with the chat it is from:
  // another chat's sheet is not drawn over this one.
  const [agentShown, setAgentShown] = useState<{ run: AgentFocus; chatId: string | null } | null>(null);
  const closeAgent = useCallback(() => setAgentShown(null), []);
  // The instruction file opened from the Rules list, read over the chat.
  const [ruleShown, setRuleShown] = useState<RuleListItem | null>(null);
  // The skill opened from the Skills list, its text read over the chat.
  const [skillShown, setSkillShown] = useState<SkillListItem | null>(null);
  // A shell block an answer asked to put in a shell, until the Terminal tab
  // takes it. Kept only till then: an ask still held when the tab is drawn
  // again would be pasted again. `pasteInTerminal` is stable, so the answers'
  // Markdown does not re-render with every App render.
  const [terminalPaste, setTerminalPaste] = useState<{ command: string } | null>(null);
  const pasteInTerminal = useCallback((command: string) => setTerminalPaste({ command }), []);
  const terminalPasted = useCallback(() => setTerminalPaste(null), []);
  // A terminal selection on its way to the composer, from the other subtree —
  // and pictures a note carried back out of a running turn.
  const [quote, setQuote] = useState<{ text: string; seq: number; images?: ImagePart[] } | null>(null);
  // Text put into the box: a message not sent after all (the composer had
  // cleared the box), a terminal selection, a fix to ask for — with the
  // pictures that were going to be sent with it.
  const giveBack = useCallback((text: string, images: ImagePart[] = []) => setQuote((last) => ({ text, images, seq: (last?.seq ?? 0) + 1 })), []);
  const [settingsOpen, setSettingsOpen] = useState(false);
  // Which section it opens at: Models, unless something sent the user elsewhere.
  const [settingsAt, setSettingsAt] = useState<SettingsSection | undefined>();
  const openSettings = (at?: SettingsSection) => {
    setSettingsAt(at);
    setSettingsOpen(true);
  };
  // Bumped to put the cursor in the message box, which lives in another subtree.
  const [composerFocus, setComposerFocus] = useState(0);
  const [queueList, setQueueList] = useState<HTMLUListElement | null>(null);
  const focusComposer = () => setComposerFocus((n) => n + 1);
  const [logOpen, setLogOpen] = useState(false);
  // The MCP and hooks dialogs: a form for one entry, or the whole file as JSON.
  const { mcpDialog, hooksDialog, mcpEditing, hooksEditing, addMcp, editMcp, editMcpFile, closeMcp, addHook, editHook, editHooksFile, closeHooks } = useConfigDialogs();
  // Whoever is asked before a turn acts is enforced on the backend, so this
  // holds only what the chip reads back.
  useT();
  const workspace = useWorkspace();
  const index = useIndexStatus(workspace.path);
  useEffect(() => setCommitMessage(""), [workspace.path]);
  // The files open in the viewer beside the chat, from Changes or Files.
  const viewer = useOpenFiles(workspace.path);
  const openFileLink = useCallback(
    (link: string) => {
      const place = workspace.path && fileLink(link, workspace.path);
      if (place) viewer.openAt(place);
    },
    [workspace.path, viewer.openAt],
  );
  // On unless turned off in Settings: the viewer is a column beside the chat,
  // rarely wide enough for a long line.
  const [wrapLines, setWrapLines] = useStoredState("viewer-wrap", true, isBoolean);
  // Chat mode has no folder to show: the panes beside the chat stay out of
  // it, and the viewer's place holds a Prototype chat's preview — a page
  // wants the width of a file, not of a side panel.
  const previewShown = !agentMode && !onPage && prototypePreview.open && plain.chatId !== null;
  const viewerOpen = (agentMode && !onPage && viewer.active !== null) || previewShown;
  const toolLog = useToolLog(logOpen);
  const history = useChatHistory(workspace.folders, workspace.path);
  const chatGroups = useChatGroups(agentMode ? "projects" : "chat");
  // The Overview pane is what reads the session's totals, and the docks know
  // whether it is on screen — a render behind, since they need the chat started.
  const [overviewShown, setOverviewShown] = useState(false);
  // The list is redrawn from disk after every save rather than guessed at
  // here: what belongs in it, and in what order, is the store's rule.
  // Queued messages that will not be sent after all go back to the box.
  const agent = useAgentTurn({
    choice: llm.models.current,
    agentPrompt: llm.settings?.agentPrompt,
    providerModels,
    folder: workspace.path,
    folderlessIds: history.folderlessIds,
    onSaved: history.refresh,
    onGiveBack: giveBack,
    spentShown: agentMode && overviewShown,
  });
  // A chat before its first message: nothing said yet, and nothing running.
  const unstarted = agent.turn.blocks.length === 0 && agent.turn.status !== "running";
  // The layout: what fits the window, what is shown, and the panes' own keys.
  // Before the chat's first message there is no Overview to open (`useDocks`).
  const { compactSidebar, toggleCompact, historyOpen, tab, topHidden, bottomShown, planSheet, closePlan, dockShown, docks, setDocks, openTab, toggleIde, toggleHistory, shown, setHistoryOpen, hideAside, closeBottom } = useDocks({
    agentMode,
    ideLayout: ideLayout && !tourOpen,
    setIdeLayout,
    page: onPage,
    panes: PANES,
    viewerOpen,
    closeViewer: viewer.closeAll,
    swapViewer: viewer.swap,
    terminalPaste,
    newChat: agentMode && unstarted,
  });
  const overviewOnScreen = agentMode && shown("overview");
  useEffect(() => {
    if (overviewShown !== overviewOnScreen) setOverviewShown(overviewOnScreen);
  }, [overviewShown, overviewOnScreen]);
  // The chip shows the open chat's own model; a new chat shows the global
  // choice. Assembled here, not in useLlmSettings: the chat hooks already
  // take the global choice from it, and the pin travels the other way.
  const models = modelChoices(llm.settings, llm.served, agentMode ? agent.chatModel : plain.chatModel);
  // Counted in the chat beside the turn's clock: they outlive the turn.
  const runningProcesses = useRunningProcesses(agent.chatId);
  const worktreeOf = useWorktreeOf(workspace.path);
  // A turn keeps its own folder while the window moves (F-8.7): only closing
  // that folder, or switching its branch, waits for it.
  const turnsInFolder = turnsIn(agent.chatActivity, history.folderOf);
  const folderSwitch = useFolderSwitch(turnsInFolder);
  // Getting a chat on screen and a message out of the box.
  const {
    pendingChat,
    pendingChatOpened,
    selectChat,
    newChat,
    newChatIn,
    newFolderlessChat,
    folderlessDraft,
    pickFolderlessDraft,
    clearFolderlessDraft,
    send,
    pickOffer,
    implement,
    exportOpenChat,
    compactNow,
  } = useChatRouting({
    agentMode,
    agent,
    plain,
    history,
    workspace,
    folderSwitch,
    replyLanguage: llm.settings?.replyLanguage ?? "auto",
    notify: toast.show,
    focusComposer,
    leavePage,
    giveBack,
    worktreeMain: worktreeOf,
    pullRequestsOn: features.isOn("pull-requests"),
    openPlan: () => openTab("plan"),
    // Declared below; the closure runs on a press, long after this render.
    askWorktreeRemoval: (path) => worktreeRemoval.ask(path),
  });
  // A folderless chat keeps its own session directory even while a project
  // folder stays open behind it in `workspace.path`.
  const currentFolderless = isFolderlessView(agent.folderless, folderlessDraft, unstarted, workspace.path);
  const shownWorkspacePath = currentFolderless ? null : workspace.path;
  // Full access belongs to the chat it was turned on in, so a fresh chat
  // names itself by its session key, the id it is saved under.
  const approval = useApprovalMemory(agent.sessionKey, shownWorkspacePath, () =>
    toast.show(t("ui.chat.auto_on")),
    currentFolderless,
  );
  const branch = useGitBranch(shownWorkspacePath, agent.turn.status);
  const changeTotals = useChangeTotals(shownWorkspacePath);
  // The branch's pull request, read once for the whole window (BB-8).
  const pr = usePullRequest(features.isOn("pull-requests"), shownWorkspacePath);
  // An archived chat is not where the user left off, even when it was touched last.
  useFolderConversation(
    workspace.path,
    workspace.resumed,
    history.chats.find((one) => !one.archived)?.id,
    agent,
    pendingChat,
    pendingChatOpened,
  );
  // Sounds and notifications when the agent finishes or asks, each switched in Settings.
  const [alerts, setAlerts] = useStoredState("turn-alerts", DEFAULT_ALERTS, isAlertPrefs);
  // The update the strip offers, and the release About knows of (`docs/71-auto-update.md`).
  const updates = useAppUpdate();
  const [aboutSignal, setAboutSignal] = useState(0);
  // Every chat's, the ones left working in another chat or folder too.
  const everyChat = [...Object.values(history.byFolder).flat(), ...history.folderlessChats];
  useTurnAlerts({
    turns: Object.fromEntries(
      Object.entries(agent.turns).map(([key, one]) => [
        key,
        { status: one.turn.status, failed: one.failed, queued: one.queued, runningProcesses: key === agent.chatId ? runningProcesses.length : 0, chatTitle: chatName(everyChat, key, one.turn) },
      ]),
    ),
    prefs: alerts,
  });
  // A turn with no model pinned pins the provider's first one
  // (llm_session::effective_model). The settings are read again as a turn
  // starts or ends, as the branch is, so the line names the model that went
  // out rather than the auto guess.
  useEffect(() => {
    void llm.reload();
  }, [agent.turn.status, plain.turn.status, llm.reload]);
  // Servers start with an Agent turn and may stop during one.
  // Settings shows both in "Where your data goes".
  const mcp = useMcp(shown("mcp") || shown("overview") || mcpEditing || settingsOpen, shownWorkspacePath, agent.turn.status, currentFolderless);
  const hooks = useHooks(shown("hooks") || hooksEditing || settingsOpen);
  // Settings has its own copy: which skills folders are read. The Skills
  // pane reads the same list for itself while it is open.
  const skillSources = useSkills(settingsOpen, workspace.path);
  const commandFiles = useCommandFiles(shownWorkspacePath);
  // The folder's own commands are listed only once it is trusted.
  const trust = useFolderTrust(shownWorkspacePath, commandFiles.reload);
  const serverPrompts = useMcpPrompts(shownWorkspacePath, agent.turn.status, currentFolderless);
  const theme = useTheme();
  const fontSize = useChatFontSize();
  const canvasKey = !agentMode && prototypePreview.open ? prototypePreview.canvasKey : null;
  const panels = usePanelSizes({}, canvasKey);
  // The chat column is read for two things: the tab strip over it
  // (`setChatColumn`) and the canvas measuring its own width (`chatRef`).
  const setChatBox = useCallback(
    (el: HTMLElement | null) => {
      panels.chatRef.current = el;
      setChatColumn(el);
    },
    [panels.chatRef],
  );

  // Agent mode's history is the modal; Chat mode's is the sidebar's own list,
  // so there the same button and key fold it to the rail — and only with no
  // room to unfold (a window too narrow for it) do they open the modal.
  const historyToggle = agentMode ? toggleHistory : (toggleCompact ?? toggleHistory);

  // The window's own keys; a pane's key lives in `useDocks`. The first-run
  // screen has the window to itself: nothing behind it answers a key, so the
  // Settings dialog cannot be opened over it and a provider saved there cannot
  // slip past what the screen assumes.
  useShortcuts(
    onboarding.open
      ? {}
      : {
          newChat: () => { setHistoryOpen(false); newChat(); },
          focusInput: focusComposer,
          sidebar: historyToggle,
          settings: () => openSettings(),
          ideLayout: agentMode ? toggleIde : undefined,
        },
  );

  // A deleted chat takes its unsent message with it — the sidebar's own path
  // and the Artifacts page's prototype, which deletes its chat through the same
  // `plain.remove`.
  const dropDraft = (mode: "agent" | "chat", id: string) => {
    const key = chatDraftKey(mode, id);
    forgetChatDraft(key);
    forgetKeptPictures(key);
  };
  const sidebarActions = useSidebarActions({ agentMode, agent, plain, history, groups: chatGroups, notify: toast.show, dropDraft });

  // What `/name` in the composer runs: the app's own, the user's files, the servers' prompts.
  const commands = useComposerCommands({
    agent,
    folder: shownWorkspacePath,
    folderless: currentFolderless,
    compact: () => void compactNow(),
    send,
    trust: trust.ask,
    commandFiles,
    serverPrompts,
    notify: toast.show,
  });

  // Said out loud in one direction only. Turning confirmations back on needs
  // no warning; Auto means the next write happens without anyone seeing it,
  // and Full access that nothing is held back at all.
  const pickApproval = async (next: ApprovalMode) => {
    const failed = await approval.pick(next);
    if (failed) toast.show(failed);
    else if (next === "auto") toast.show(t("ui.chat.auto_now"));
    else if (next === "full") toast.show(t("ui.chat.full_now"));
  };

  // Read from state rather than after the `await`: the closure there still
  // holds the render before the failure.
  useEffect(() => {
    if (workspace.error) toast.show(workspace.error);
  }, [workspace.error]);

  // Opening a folder closes none (F-8.6); closing one stops what runs in it, and says so first.
  const openFolder = (path: string) =>
    folderSwitch.guard(() =>
      workspace.open(path).then((ok) => {
        if (ok) clearFolderlessDraft();
        return ok;
      }),
    );
  const chooseFolder = () =>
    folderSwitch.guard(() =>
      workspace.pick().then((ok) => {
        if (ok) clearFolderlessDraft();
        return ok;
      }),
    );
  const closeFolder = (path: string) => void folderSwitch.guard(() => void workspace.close(path), undefined, [path]);
  // Before the first message the branch is where the chat starts; after it,
  // the chat's own branch — switched only between turns, never under one.
  const branchPicker = useBranchPicker({
    workspace: shownWorkspacePath,
    current: branch,
    guard: folderSwitch.guard,
    open: workspace.open,
    notify: toast.show,
    onSwitched: agent.saveBranch,
  });
  // A turn working in the folder forbids switching its branch under it; the
  // menu still opens, so a worktree — the way round — stays reachable.
  const branchLocked =
    shownWorkspacePath && turnsInFolder(shownWorkspacePath).length > 0
      ? t("ui.chat.branch_locked")
      : undefined;
  // In the IDE the composer stays at the bottom even before the first turn.
  const startScreen = agentMode ? unstarted && !ide : plain.turn.blocks.length === 0 && plain.turn.status !== "running";
  // A chat that has not started is where the cursor goes at once: the box is
  // the screen's one control, as Chat mode's own box does on mount.
  useEffect(() => {
    if (agentMode && unstarted && !onPage) focusComposer();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const turnBusy = agent.turn.status === "running" || agent.turn.status === "awaitingApproval";
  // The provider turns go to now — the open chat's own, not the global one.
  const imagesEnabled = !!llm.settings?.providers.find((p) => p.id === models.current?.providerId)?.supportsImages;
  // The chats of the worktree being removed: their sessions go on confirm,
  // their drafts and pictures only once the worktree is gone — a refusal
  // leaves the text where the user typed it.
  const removingChats = useRef<string[]>([]);
  const worktreeRemoval = useWorktreeRemoval({
    notify: toast.show,
    refreshRecent: workspace.refreshRecent,
    // The dialog's Remove: the chats of the worktree leave their tabs and
    // their sessions go — waiting out a write in flight so none lands after
    // they are gone — and the folder closes, before the worktree is deleted.
    // One chat that cannot be let go refuses the whole removal before
    // anything is closed or a draft is erased.
    beforeRemove: async (path) => {
      const wasOpen = workspace.folders.includes(path);
      const chats = wasOpen ? (history.byFolder[path] ?? []).map((chat) => chat.id) : [];
      removingChats.current = chats;
      const busy = (id: string) => agent.chatActivity[id] === "running" || agent.chatActivity[id] === "awaitingApproval";
      const outcome = await releaseWorktree({
        chats,
        busy,
        discard: (id) => agent.discard(id),
        close: () => (wasOpen ? workspace.close(path) : Promise.resolve(true)),
      });
      if (outcome === "chat") toast.show(t("ui.sidebar.stay_deleting"));
      return outcome === "ok";
    },
    afterRemove: () => {
      for (const id of removingChats.current) dropDraft("agent", id);
      removingChats.current = [];
    },
  });
  // A worktree in the open list is an open folder: the dialog reads it as it
  // is — its chats keep their tabs and the chat on screen — and the folder
  // closes only once the user confirms. The guard says first what closing
  // stops, the same as any other close; a closed one has nothing to stop.
  const removeFolderWorktree = (path: string) => folderSwitch.guard(() => void worktreeRemoval.ask(path), undefined, [path]);
  // One dialog for either chat: the one on screen is the one being rewound.
  const rewinding = useRewind(
    agentMode
      ? { preview: agent.previewRewind, rewind: agent.rewind, notify: toast.show }
      : { preview: plain.previewRewind, rewind: plain.rewind, notify: toast.show },
  );

  // A chat row or Overview asking to see one: Terminal shows it. The layout's
  // `openTab` is rebuilt with the layout on every render, and `App` renders on
  // every delta — the ref keeps the handler the transcript is given steady.
  const openTabNow = useRef(openTab);
  useEffect(() => {
    openTabNow.current = openTab;
  });
  const openProcess = useCallback((id: number | null) => {
    openTabNow.current("terminal");
    setProcessFocus({ id });
  }, []);
  // A chat row, Overview or the Agents tab: the run opens over the chat.
  const openAgent = useCallback((run: AgentFocus) => setAgentShown({ run, chatId: agent.chatId }), [agent.chatId]);
  // Held only till Terminal takes it, as `terminalPaste` is: the pane is drawn
  // anew each time it opens, and an ask still held would be taken again.
  const focusTaken = useCallback(() => setProcessFocus(null), []);

  // What every pane is drawn from, whichever dock it sits in.
  const panes: Omit<PaneContext, "active"> = {
    workspace: shownWorkspacePath,
    ide,
    onNotify: toast.show,
    commitDraft: { message: commitMessage, onMessage: setCommitMessage },
    pullRequests: features.isOn("pull-requests"),
    pr,
    processFocus,
    chatId: agent.chatId,
    onOpenAgent: openAgent,
    onOpenRule: setRuleShown,
    onOpenSkill: setSkillShown,
    onFocusTaken: focusTaken,
    terminalPaste,
    onTerminalPasted: terminalPasted,
    onAddToChat: giveBack,
    chatBlocks: agent.turn.blocks,
    openFile: viewer.active,
    onOpenFile: viewer.open,
    mcp: {
      view: mcp.view,
      error: mcpEditing ? null : mcp.error,
      onAdd: addMcp,
      onEditServer: editMcp,
      onRemoveServer: (name) => {
        const next = removeMcpServer(mcp.view?.text ?? "", name);
        if (next) void mcp.save(next);
      },
      onToggle: mcp.setEnabled,
      onToggleTool: mcp.setToolShown,
      onOpen: mcp.connect,
      onEditFile: editMcpFile,
      // The Catalog's MCP servers tab, where the servers are listed.
      onOpenCatalog: () => openPage("catalog", "mcp"),
    },
    hooks: {
      view: hooks.view,
      error: hooksEditing ? null : hooks.error,
      onAdd: addHook,
      onEditHook: editHook,
      onRemoveHook: (index) => {
        const next = removeHook(hooks.view?.text ?? "", index);
        if (next) void hooks.save(next);
      },
      onEditFile: editHooksFile,
    },
    overview: {
      branch,
      changes: changeTotals,
      context: agent.context,
      contextPending: agent.contextPending,
      usage: agent.turn.usage,
      spent: agent.spent,
      subagents: agent.subagents,
      onOpenProcess: openProcess,
      // Not `openTab`: Terminal would show whichever of its tabs was last picked.
      onOpenProcesses: () => openProcess(null),
      onOpenAgent: openAgent,
      onOpenPanel: openTab,
    },
    plan: {
      plan: agent.plan,
      checklist: agent.checklist,
      onEdit: agent.editPlan,
      // Not while a turn waits on a card either: the message would queue, and
      // a queued one drops the checklist.
      onImplement: turnBusy ? undefined : implement,
      locked: agent.turn.status === "running",
    },
  };

  // The terminal, under the message box: the only pane that opens there.
  const bottomPane = bottomShown && (
    <AsidePanel key="bottom" tab={bottomShown} dock="bottom" ctx={{ ...panes, active: true }} onClose={closeBottom} />
  );

  // Kept steady for the transcript's sake: its rows are memoised by their props,
  // and a fresh array or arrow on every delta would walk every one of them.
  const processIds = useMemo(() => runningProcesses.map((process) => process.id), [runningProcesses]);
  const previewFor = useCallback((calls: PendingToolCall[]) => previewCalls(agent.chatId ?? "", calls), [agent.chatId]);
  // `useRewind`'s `ask` is rebuilt whenever the chat's own preview and rewind
  // are, and Chat mode's are not callbacks — the ref keeps the handler the
  // bubbles are given the same for every render, which is what their memo needs.
  const askRewind = useRef(rewinding.ask);
  useEffect(() => {
    askRewind.current = rewinding.ask;
  });
  const rewindTo = useCallback((id: string) => void askRewind.current(id), []);

  // The update, at the top of the column and above whatever the column holds:
  // the chat panel is bottom-anchored before its first message (`App.css`), so
  // a strip inside it would float in the middle of the window.
  const updateStrip = updates.state ? (
    <UpdateNotice
      state={updates.state}
      running={agent.turn.status === "running" || processIds.length > 0}
      onDownload={() => void updates.download()}
      onInstall={() => void updates.install()}
      onDismiss={updates.dismiss}
      onDetails={() => setAboutSignal((seen) => seen + 1)}
    />
  ) : null;

  const chat = (
    <main
      key="chat"
      ref={setChatBox}
      inert={agentMode && agent.switchingFolder}
      className={`main${startScreen && !onPage ? " chat-new" : ""}`}
    >
      {updateStrip}
      {startScreen && !onPage && <StartBackdrop />}
      {agentMode ? (
        <>
          <ChatPanel
            // A page has the title bar to itself: the head stays in the hidden chat.
            headSlot={onPage ? null : headSlot}
            chatId={agent.chatId}
            sessionKey={agent.sessionKey}
            sendRevision={agent.sendRevision}
            turn={agent.turn}
            onDecide={agent.decide}
            onAnswerQuestion={agent.answerQuestion}
            ideLayout={ide}
            checklist={agent.checklist}
            onOpenProcess={openProcess}
            onOpenAgent={openAgent}
            runningProcesses={processIds}
            onPasteCommand={shownWorkspacePath ? pasteInTerminal : undefined}
            onOpenFile={shownWorkspacePath ? openFileLink : undefined}
            preview={previewFor}
            branchable={agent.branchable}
            onBranch={agent.branch}
            onRewind={rewindTo}
            onFix={giveBack}
            onOffer={(offer) => void pickOffer(offer)}
            steered={agent.steered}
            queueList={queueList}
            onWithdraw={agent.withdraw}
          />
          <Composer
            tab={
              <FolderTab
                path={shownWorkspacePath}
                recent={workspace.recent}
                onOpenFolder={openFolder}
                onPickFolder={chooseFolder}
                folderless={currentFolderless}
                onPickFolderless={pickFolderlessDraft}
                onRevealFolder={() => {
                  const id = agent.chatId;
                  if (id) revealFolderlessChat(id).catch((e) => toast.show(errorText(e)));
                }}
                onRemoveWorktree={removeFolderWorktree}
                onForgetFolder={(path) => void workspace.forget(path)}
                branch={branch}
                worktreeOf={currentFolderless ? null : worktreeOf}
                branchPicker={{
                  branches: branchPicker.branches,
                  onOpen: branchPicker.load,
                  onPick: (name) => {
                    if (branchLocked) {
                      toast.show(branchLocked);
                      return;
                    }
                    void branchPicker.pick(name);
                  },
                  onWorktreeFrom: (name) => void branchPicker.startWorktree(name),
                  locked: branchLocked,
                }}
                // A started chat stays in its folder, its branch shown in
                // Overview: only a new one picks either.
                folderFixed={!unstarted}
              />
            }
            // Today's spend, the week's, and the run of days, under the card —
            // once anything has been counted, and only before the chat starts.
            below={startScreen ? <UsageGlance /> : null}
            index={shownWorkspacePath ? index : null}
            placeholder={unstarted ? t("ui.composer.placeholder.agent") : undefined}
            onSend={(text, images) => send(text, undefined, images)}
            stacked={!startScreen}
            imagesEnabled={imagesEnabled}
            onQueue={agent.queue}
            queued={agent.queued}
            queueRef={setQueueList}
            onUnqueue={agent.unqueue}
            focus={composerFocus}
            // Not behind a page: the box is hidden there and the key would dictate into nothing to see.
            dictate={features.isOn("voice-input") && !onPage}
            layoutCorrection={features.isOn("layout-correction") && !onPage}
            switchLayoutAfterFix={features.layoutSwitch}
            onLayoutCorrectionError={toast.show}
            // The box is this chat's: what was typed in another one waits there.
            draftKey={chatDraftKey("agent", agent.chatId)}
            owner={agent.sessionKey}
            onStop={agent.cancel}
            running={agent.turn.status === "running"}
            blocked={agent.compacting}
            approvalMode={approval.mode}
            onApprovalMode={pickApproval}
            folderOpen={!currentFolderless && workspace.path !== null}
            draft={agent.draft}
            quote={quote}
            models={models}
            onModel={(choice) => {
              // The pick stays in this chat, and moves the global choice too:
              // the next new chat starts where this one ended.
              agent.pickChatModel(choice.providerId, choice.model);
              void llm.pickModel(choice.providerId, choice.model);
            }}
            onEffort={(effort) => llm.pickEffort(effort, models.current?.providerId)}
            onLoadModels={llm.loadModels}
            // Nothing to measure yet: an empty chat's prompt and schemas are
            // read in Overview, and the ring waits for the first message.
            context={unstarted ? null : agent.context}
            usage={agent.turn.usage}
            onCompact={compactNow}
            commands={commands}
            onCommandsOpen={() => {
              commandFiles.reload();
              serverPrompts.start();
            }}
            pendingCommands={serverPrompts.starting ? t("ui.mcp.loading_prompts") : undefined}
          />
          {bottomPane && (
            <PanelResizeHandle
              axis="y"
              invert
              ariaLabel={t("ui.columns.resize.terminal")}
              onResize={panels.resizeBottomBy}
              onResizeEnd={(size) => panels.endResize("bottom", size)}
            />
          )}
          {bottomPane}
          {agentShown && agentShown.chatId === agent.chatId && (
            <AgentSheet chatId={agent.chatId} run={agentShown.run} onClose={closeAgent} onOpenFile={shownWorkspacePath ? openFileLink : undefined} />
          )}
          {planSheet && <PlanSheet plan={panes.plan} onClose={closePlan} />}
          {ruleShown && <RuleSheet rule={ruleShown} onClose={() => setRuleShown(null)} onOpenFile={shownWorkspacePath ? openFileLink : undefined} />}
          {skillShown && <SkillSheet skill={skillShown} workspace={shownWorkspacePath} onClose={() => setSkillShown(null)} />}
        </>
      ) : (
        <PlainChat
          chat={plain}
          featureOn={features.isOn}
          dictate={features.isOn("voice-input") && !onPage}
          layoutCorrection={features.isOn("layout-correction") && !onPage}
          switchLayoutAfterFix={features.layoutSwitch}
          onLayoutCorrectionError={toast.show}
          focus={composerFocus}
          models={models}
          imagesEnabled={imagesEnabled}
          onModel={(choice) => {
            plain.pickChatModel(choice.providerId, choice.model);
            void llm.pickModel(choice.providerId, choice.model);
          }}
          onEffort={(effort) => llm.pickEffort(effort, models.current?.providerId)}
          onLoadModels={llm.loadModels}
          kube={kube}
          onSetUpKube={() => openSettings("kubernetes")}
          onCompact={async () => {
            const folded = await plain.compact();
            // The reason comes back from the call: the hook's error is a render behind.
            if (folded !== true) toast.show(typeof folded === "string" ? folded : t("ui.chat.nothing_to_fold"));
          }}
          onRewind={rewindTo}
          pages={
            plain.role === "prototype"
              ? {
                  onOpenVersion: prototypePreview.openCard,
                  fix: prototypePreview.fix,
                  pointed: prototypePreview.pointed,
                  onUnpoint: prototypePreview.unpoint,
                  onShowAssets: prototypePreview.showAssets,
                }
              : undefined
          }
        />
      )}
    </main>
  );
  const fileViewer = agentMode && viewer.active ? (
    <FileViewer
      key="viewer"
      files={viewer.files}
      active={viewer.active}
      preview={viewer.preview}
      workspace={workspace.path}
      onActivate={viewer.open}
      onPin={viewer.pin}
      onClose={viewer.close}
      onCloseAll={viewer.closeAll}
      wrap={wrapLines}
      compact={ide}
      edits={viewer.edits}
      reveal={viewer.reveal}
    />
  ) : previewShown && plain.chatId !== null ? (
    <PrototypePreview
      key="viewer"
      preview={prototypePreview}
      chatId={plain.chatId}
      onNotify={toast.show}
      onRestore={
        plain.busy
          ? undefined
          : async (version) => {
              if (!(await plain.restore(version))) return;
              // The folder as it now is — the version brought back.
              prototypePreview.show(null);
              prototypePreview.refresh();
            }
      }
    />
  ) : null;
  const topPane = (
    <AsidePanel key="top" tab={tab} dock="right" ctx={{ ...panes, active: !topHidden }} onClose={hideAside} />
  );
  const renderPage = (one: PageDef) => (
    <one.Component
      visible={one === onPage}
      openPane={openTab}
      item={one === onPage ? pageItem : undefined}
      openPage={openPage}
      openChat={(id) => {
        leavePage();
        setHistoryOpen(false);
        setMode("chat");
        void plain.open(id).then((opened) => opened || toast.show(t("ui.chat.stay")));
      }}
      removeChat={async (id) => {
        const removed = await plain.remove(id);
        if (removed) dropDraft("chat", id);
        return removed;
      }}
      chats={plain.chats}
    />
  );

  return (
    <div
      className={`window${compactSidebar ? " compact-sidebar" : ""}${nativeFrame ? " native-frame" : ""}${windowsFrame ? " windows-frame" : ""}${dockShown ? "" : " aside-hidden"}${ide ? " ide" : ""}${onPage ? " on-page" : ""}${previewShown && canvasKey !== null ? " canvas-open" : ""}${previewShown && prototypePreview.expanded ? " preview-expanded" : ""}`}
      style={
        {
          "--aside-width": `${panels.widths.aside}px`,
          "--bottom-height": `${panels.widths.bottom}px`,
          "--viewer-width": `${panels.widths.viewer}px`,
          "--chat-width": `${panels.widths.chat}px`,
          // A page has the window to itself: the rail is the chat's, and goes with it.
          "--pane-rail": `${agentMode && !onPage ? PANE_RAIL : 0}px`,
        } as React.CSSProperties
      }
    >
      <Titlebar
        // The first-run screen owns the window: the header it leaves in view —
        // the chat's ⋮ and layout buttons, the history button — takes no
        // press while it is up, or a panel opens behind a dimmed screen and is
        // found already open when it closes.
        held={onboarding.open}
        slot={setHeadSlot}
        tabs={
          <ChatSwitcher
            pageTabs={ide ? undefined : pageTabs}
            key={mode}
            mode={mode}
            chats={agentMode ? everyChat : plain.chats}
            column={ide ? undefined : chatColumn}
            activeChat={agentMode ? agent.chatId : plain.chatId}
            activity={agentMode ? agent.chatActivity : plain.chatActivity}
            onSelect={selectChat}
            onNew={newChat}
            onDrop={agentMode ? agent.drop : plain.drop}
          />
        }
        leading={
          <>
            {toggleCompact && (
              <button type="button" className="iconbtn" title={t(compactSidebar ? "ui.shell.expand_nav" : "ui.shell.compact_nav")}
                aria-expanded={!compactSidebar} onClick={toggleCompact}>
                <PanelLeft size={15} />
              </button>
            )}
            {/* Chat mode's history sits in the sidebar itself — only the rail the
                window can't unfold (no toggleCompact) has no room for the list,
                and asks for the modal there. */}
            {(agentMode || !toggleCompact) && (
              <button type="button" className="iconbtn" data-tour="history" title={t("ui.shell.history_hint", { keys: shortcutText("sidebar") })}
                aria-label={t("ui.shell.history")} aria-expanded={historyOpen} onClick={historyToggle}>
                <History size={15} />
              </button>
            )}
            {/* The action last: view controls first, the "+" nearest the tabs it acts on. */}
            <button type="button" className="iconbtn" data-tour="new-chat" title={t("ui.chat.new.shortcut", { keys: shortcutText("newChat") })}
              aria-label={t("ui.chat.new")} onClick={() => { setHistoryOpen(false); newChat(); }}>
              <Plus size={15} />
            </button>
          </>
        }
      />

      <div className={`body${onboarding.open ? " onboarding-open" : ""}`}>
        <Sidebar
          historyOpen={historyOpen}
          onHistory={setHistoryOpen}
          onAddProject={agentMode ? () => { leavePage(); void chooseFolder(); } : undefined}
          mode={mode}
          onMode={(next) => {
            leavePage();
            setHistoryOpen(false);
            setMode(next);
          }}
          pages={pages}
          page={onPage?.id ?? null}
          onPage={openPage}
          sections={
            agentMode
              ? [
                  ...workspace.folders.map((path) => ({
                    path,
                    worktreeOf: workspace.worktrees[path] ?? null,
                    chats: history.byFolder[path] ?? [],
                  })),
                  // Always last: open projects keep their places above it.
                  { path: null, folderless: true, chats: history.folderlessChats },
                ]
              : [{ path: null, chats: plain.chats }]
          }
          groups={chatGroups.groups}
          activeFolder={agentMode ? shownWorkspacePath : null}
          folderlessActive={agentMode && currentFolderless}
          onNewChatIn={agentMode ? newChatIn : undefined}
          onNewFolderlessChat={agentMode ? newFolderlessChat : undefined}
          onCloseFolder={agentMode ? closeFolder : undefined}
          onRemoveWorktree={agentMode ? removeFolderWorktree : undefined}
          onMoveFolder={agentMode ? workspace.move : undefined}
          activeChat={agentMode ? agent.chatId : plain.chatId}
          chatActivity={agentMode ? agent.chatActivity : plain.chatActivity}
          onSelectChat={selectChat}
          {...sidebarActions}
          onOpenSettings={() => openSettings()}
          themeSide={sideOf(theme.choice)}
          onToggleTheme={theme.toggle}
          aboutSignal={aboutSignal}
          update={{
            latest: updates.latest,
            // What About offers is what it knows, not what the strip shows: a
            // release closed with «×» must still be downloadable here.
            state: updates.raw,
            // What the strip shows: nothing for a release closed with «×».
            dot: updates.state !== null,
            running: agent.turn.status === "running" || processIds.length > 0,
            checking: updates.raw.state === "checking",
            onCheck: () => void updates.check(),
            onDownload: () => void updates.download(),
            onInstall: () => void updates.install(),
          }}
        />

        {/* Before the columns in the DOM and last on screen: the buttons come
            first in the tab order, the rail at the window's right edge. A page
            hides the chat and its panels, so the rail goes with them. */}
        {agentMode && !onPage && (
          <PaneRail
            ideLayout={ide}
            onToggleIde={toggleIde}
            terminalOpen={bottomShown === "terminal"}
            onToggleTerminal={() => setDocks(toggleTerminal(docks))}
            overviewOpen={shown("overview")}
            overviewDisabled={unstarted}
            onToggleOverview={() => setDocks(togglePane(docks, "overview", "right"))}
            onOpenPanel={openTab}
            onOpenSettings={ide ? () => openSettings() : undefined}
            onExport={exportOpenChat}
          />
        )}
        <Columns
          ide={ide}
          chat={chat}
          pageShown={onPage !== null}
          page={
            openPages.length > 0 ? (
              <Fragment key="page">
                {openPages.map((one) => (
                  <div key={one.id} className="page-kept" hidden={one !== onPage}>
                    {one.keep ? renderPage(one) : (
                      <Activity mode={one === onPage ? "visible" : "hidden"}>
                        {renderPage(one)}
                      </Activity>
                    )}
                  </div>
                ))}
              </Fragment>
            ) : null
          }
          viewer={fileViewer}
          top={topPane}
          topShown={dockShown}
          panels={panels}
        />
        {onboarding.open && (
          <Onboarding
            uiLanguage={uiLanguage.picked ?? "auto"}
            onUiLanguage={uiLanguage.choose}
            onSkip={onboarding.dismiss}
            onFinish={onboarding.finish}
            onTour={() => setTourOpen(true)}
            provider={{ busy: llm.busy, error: llm.error, onSave: llm.save, onProbe: llm.probe }}
            features={{ list: features.features, onSet: features.set, error: features.error }}
          />
        )}
        {tourOpen && (
          <Tour
            onDone={() => setTourOpen(false)}
            onOpen={(id) => {
              if (id === "catalog") openPage("catalog");
              else if (onPage?.id === "catalog") pageTabs.closePage("catalog");
            }}
          />
        )}
      </div>

      <FolderSwitchDialog
        blocked={folderSwitch.blocked}
        onStopAgent={(chats) => void agent.cancelAll(chats)}
        onClose={folderSwitch.close}
      />
      <FolderTrustDialog
        trust={trust.trust}
        open={trust.asking}
        error={trust.error}
        onDecide={(trusted) => void trust.decide(trusted)}
        onClose={trust.close}
      />
      <RewindDialog
        asked={rewinding.asked}
        summarizing={rewinding.summarizing}
        onConfirm={(summarize) => void rewinding.confirm(summarize)}
        onClose={rewinding.close}
      />
      <WorktreeRemoveDialog
        asked={worktreeRemoval.asked}
        removing={worktreeRemoval.removing}
        onConfirm={() => void worktreeRemoval.confirm()}
        onClose={worktreeRemoval.close}
      />
      <BranchConflictDialog
        conflict={branchPicker.conflict}
        onWorktree={branchPicker.startWorktree}
        onClose={branchPicker.closeConflict}
      />

      <SettingsDialog
        open={settingsOpen}
        onClose={() => setSettingsOpen(false)}
        section={settingsAt}
        kube={kube}
        skills={{ view: skillSources.view, error: skillSources.error, onToggle: skillSources.setSourceEnabled }}
        provider={{
          settings: llm.settings,
          busy: llm.busy,
          error: llm.error,
          onSave: llm.save,
          onRemove: llm.remove,
          onSelect: llm.select,
          onKeyStore: llm.keyStore,
          onProbe: llm.probe,
          served: llm.served,
        }}
        remember={approval.remember}
        onRemember={async (next) => {
          const failed = await approval.pickRemember(next);
          if (failed) toast.show(failed);
        }}
        debugLogging={llm.settings?.debugLogging ?? false}
        onDebugLogging={llm.debugLogging}
        replyLanguage={llm.settings?.replyLanguage ?? "auto"}
        onReplyLanguage={llm.replyLanguage}
        onAgentPrompt={llm.agentPrompt}
        uiLanguage={uiLanguage.picked ?? "auto"}
        onUiLanguage={uiLanguage.choose}
        turnLimits={llm.settings?.turnLimits ?? DEFAULT_TURN_LIMITS}
        onTurnLimits={llm.turnLimits}
        theme={theme.choice}
        onThemeMode={theme.setMode}
        onThemePalette={theme.setPalette}
        fontSize={fontSize.size}
        onFontSize={fontSize.setSize}
        wrapLines={wrapLines}
        onWrapLines={setWrapLines}
        alerts={alerts}
        onAlerts={setAlerts}
        updates={{ auto: updates.auto, onAuto: updates.setAuto }}
        onOpenLog={() => {
          setSettingsOpen(false);
          setLogOpen(true);
        }}
        policy={{
          // The open chat's provider, not the global one: the question is
          // where these messages go (docs/64-chat-model.md).
          provider: policyProvider(llm.settings, models.current?.providerId),
          debugLogging: llm.settings?.debugLogging ?? false,
          mcpServers: mcp.view?.servers ?? null,
          hooks: hooks.view?.hooks ?? null,
        }}
      />

      <Modal title={t("ui.log.title")} wide open={logOpen} onClose={() => setLogOpen(false)}>
        <ToolLog
          rows={toolLog.rows}
          total={toolLog.total}
          filter={toolLog.filter}
          onFilter={toolLog.setFilter}
          onMore={toolLog.more}
          onClear={toolLog.clear}
          enabled={toolLog.enabled}
          onToggle={toolLog.toggle}
          error={toolLog.error}
        />
      </Modal>

      <McpConfigDialog dialog={mcpDialog} view={mcp.view} error={mcp.error} onSave={mcp.save} onClose={closeMcp} onEditJson={editMcpFile} />

      <HooksConfigDialog dialog={hooksDialog} view={hooks.view} error={hooks.error} onSave={hooks.save} onClose={closeHooks} onEditJson={editHooksFile} />

      <Toast message={toast.message} />
    </div>
  );
}
