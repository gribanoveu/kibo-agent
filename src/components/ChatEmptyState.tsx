import { useMemo } from "react";
import { KiboBrand } from "./KiboBrand";
import { KiboPuff } from "./KiboPuff";
import { greetingsAt, pickSuggestions } from "../lib/chatSuggestions";
import { t, useT } from "../lib/i18n";
import { usePet } from "../lib/pet";
import { useGaze } from "../lib/petGaze";
import "./ChatEmptyState.css";

type Props = {
  /** The open chat: the greeting is picked once per chat, not per render. */
  chatId?: string | null;
};

/** Fills the thread while there is nothing to show: the wordmark — or Puff, when the
    pet is on (`docs/81-pet-poof.md`), looking at the message box's caret — and the
    hour's greeting, as a start screen's is: a new chat is a place, not a list
    that is empty. The folder, open or not, is the composer's business. */
export function ChatEmptyState({ chatId = null }: Props) {
  useT();
  const pet = usePet();
  const gaze = useGaze();
  // A greeting per empty chat, not per render: it must not change while the user types.
  const greeting = useMemo(() => pickSuggestions(greetingsAt(new Date().getHours()), 1)[0], [chatId]);
  return (
    <div className="chat-empty">
      {pet.on ? <KiboPuff size={120} look={pet.look} gaze={gaze} /> : <KiboBrand />}
      <h2>{t(greeting)}</h2>
    </div>
  );
}
