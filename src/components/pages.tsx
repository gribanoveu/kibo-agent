import type { ComponentType, ReactNode } from "react";
import { AudioLines, FolderOpen, Globe, Inbox, LayoutGrid, Radio, SquareKanban, Store } from "./icons";
import { ArtifactsPage } from "./pages/artifacts/ArtifactsPage";
import { BoardPage } from "./pages/board/BoardPage";
import { CatalogPage } from "./pages/catalog/CatalogPage";
import { HttpPage } from "./pages/http/HttpPage";
import { KubePage } from "./pages/kube/KubePage";
import { KubernetesIcon } from "./pages/kube/KubernetesIcon";
import { MailPage } from "./pages/mail/MailPage";
import { MeetingsPage } from "./pages/meetings/MeetingsPage";
import { KafkaPage } from "./pages/kafka/KafkaPage";
import { MongoPage } from "./pages/mongo/MongoPage";
import { MongoIcon } from "./pages/mongo/MongoIcon";
import type { AsideTab } from "../types";
import type { MessageKey } from "../lib/ui/i18n";
import "./pages.css";

/** What a page gets from the window. */
export type PageContext = {
  visible?: boolean;
  /** Shows a pane in the column beside the page — only a page with `dock` has one. */
  openPane: (id: AsideTab) => void;
  /** What the page was opened on — a meeting's id for Meetings. */
  item?: string;
  /** Another page, opened on `item`. */
  openPage: (id: PageId, item?: string) => void;
  /** A Chat mode chat opened, leaving the page — a prototype's. */
  openChat: (id: string) => void;
  /** A Chat mode chat deleted, as the sidebar deletes one; `false` while it must stay open. */
  removeChat: (id: string) => Promise<boolean>;
  /** The Chat mode chats, as the sidebar lists them. */
  chats: readonly { id: string }[];
};

/** A menu in the sidebar: several pages of one group stand under one head
    that opens them, instead of a row each — a lone page of the group on
    screen stays a plain row. */
export const PAGE_GROUPS = {
  tools: { label: "ui.page.tools", title: "ui.page.tools.title", icon: LayoutGrid },
} as const satisfies Record<string, { label: MessageKey; title: MessageKey; icon: typeof Store }>;

export type PageGroup = keyof typeof PAGE_GROUPS;

export type PageDef = {
  id: string;
  label: MessageKey;
  /** The row's tooltip, read on the rail where the label is hidden. */
  title: MessageKey;
  icon: ComponentType<{ size?: number }>;
  /** The panes' column stays beside the page (MCP, Skills…), in either mode;
      without it the page takes everything right of the sidebar. */
  dock: boolean;
  /** The feature it belongs to (`lib/pages/catalog/features.ts`): listed only while that is on. */
  feature?: string;
  /** The sidebar menu it folds under (`PAGE_GROUPS`) when more than one page
      of the group is listed; alone on screen it stays a plain row. */
  group?: PageGroup;
  /** Stays mounted once opened, hidden while away, so the work on it survives a visit elsewhere.
      Pages with subscriptions must suspend them while hidden. */
  keep?: boolean;
  Component: (ctx: PageContext) => ReactNode;
};

// Every page the sidebar lists under the modes, in its order. A page is drawn
// with `Page` (title, pinned bar, its content) and opens what it is about in a
// `PageSheet` over its right side (Page.tsx). It takes the chat's place; the
// sidebar stays as it is, a chat picked there leaves the page, and the chat stays
// mounted underneath, so a draft or a running turn survives a visit. Adding one is an
// entry here — nothing else names a page.
export const PAGES = [
  { id: "catalog", label: "ui.page.catalog", title: "ui.page.catalog.title", icon: Store, dock: false, Component: CatalogPage },
  { id: "board", label: "ui.page.board", title: "ui.page.board.title", icon: SquareKanban, dock: false, feature: "board", Component: BoardPage },
  { id: "mail", label: "ui.page.mail", title: "ui.page.mail.title", icon: Inbox, dock: false, feature: "mail", Component: MailPage },
  { id: "meetings", label: "ui.page.meetings", title: "ui.page.meetings.title", icon: AudioLines, dock: false, feature: "meeting-notes", Component: MeetingsPage },
  { id: "http", label: "ui.page.http", title: "ui.page.http.title", icon: Globe, dock: false, feature: "http-client", group: "tools", Component: HttpPage },
  { id: "mongodb", label: "ui.page.mongodb", title: "ui.page.mongodb.title", icon: MongoIcon, dock: false, feature: "mongodb", group: "tools", keep: true, Component: MongoPage },
  { id: "kafka", label: "ui.page.kafka", title: "ui.page.kafka.title", icon: Radio, dock: false, feature: "kafka", group: "tools", Component: KafkaPage },
  { id: "kubernetes", label: "ui.page.kubernetes", title: "ui.page.kubernetes.title", icon: KubernetesIcon, dock: false, feature: "kubernetes", group: "tools", keep: true, Component: KubePage },
  { id: "artifacts", label: "ui.page.artifacts", title: "ui.page.artifacts.title", icon: FolderOpen, dock: false, Component: ArtifactsPage },
] as const satisfies readonly PageDef[];

export type PageId = (typeof PAGES)[number]["id"];

/** The pages the sidebar lists: every one not of a feature, and those of the features that are on. */
export const pagesShown = (isOn: (feature: string) => boolean) =>
  PAGES.filter((page) => {
    const feature = (page as PageDef).feature;
    return !feature || isOn(feature);
  });
