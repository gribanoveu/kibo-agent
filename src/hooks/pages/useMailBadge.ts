import { mailUnread, onMailChanged } from "../../lib/pages/mail";
import { t } from "../../lib/ui/i18n";
import { notifyInBackground } from "../../lib/window/attention";
import { useLiveRead } from "../ui/useLiveRead";

function listen(changed: () => void) {
  return onMailChanged((signal) => {
    changed();
    if (signal.notify) void notifyInBackground(t("ui.page.mail"), t("ui.mail.newMail"));
  });
}

export function useMailBadge(enabled: boolean) {
  const { value } = useLiveRead<number | null>(mailUnread, listen, null, enabled);
  return enabled ? value : null;
}
