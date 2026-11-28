import { FileText } from "lucide-react";
import type { HandedOver } from "../lib/documents";
import "./DocumentCard.css";

type Props = {
  doc: HandedOver;
  /** Opens the document in the viewer beside the chat. */
  onOpen: (path: string) => void;
};

/** A document the model handed over — a card in the transcript, not a step. */
export function DocumentCard({ doc, onOpen }: Props) {
  return (
    <div className="document-card">
      <FileText size={14} className="document-icon" aria-hidden />
      <span className="document-text">
        <span className="document-title">{doc.title}</span>
        <span className="document-meta">
          {doc.path}
          {doc.note && ` · ${doc.note}`}
        </span>
      </span>
      <button type="button" className="document-open" onClick={() => onOpen(doc.path)}>
        Open
      </button>
    </div>
  );
}