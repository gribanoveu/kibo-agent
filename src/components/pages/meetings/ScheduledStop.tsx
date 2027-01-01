import { useScheduledStop } from "../../../hooks/pages/meetings/useScheduledStop";
import { locale, useT } from "../../../lib/ui/i18n";
import { Square } from "../../icons";
import "./ScheduledStop.css";

export function ScheduledStop({ onError }: { onError: (message: string) => void }) {
  const t = useT();
  const { active, pending, stop } = useScheduledStop(onError);
  if (!active) return null;
  const time = new Date(active.deadline).toLocaleTimeString(locale(), { hour: "2-digit", minute: "2-digit" });
  const title = t("ui.calendar.until", { time }) + " · " + t("ui.meet.stop_recording");
  return (
    <button type="button" className="btn btn-ghost scheduled-stop" title={title} aria-label={title} disabled={pending} onClick={stop}>
      <Square size={12} />
      {time}
    </button>
  );
}
