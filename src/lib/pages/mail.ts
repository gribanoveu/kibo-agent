import { invoke } from "@tauri-apps/api/core";

export type MailMessage = {
  id: string;
  sender: string;
  subject: string;
  received: number | null;
  read: boolean;
  text: string;
  truncated: boolean;
};

export type InboxSnapshot = { messages: MailMessage[]; partial: boolean };

export const mailConnected = () => invoke<boolean>("mail_connected");
export const mailInbox = () => invoke<InboxSnapshot>("mail_inbox");
