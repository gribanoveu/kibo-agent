import type { useMailSettings } from "../../../hooks/pages/useMailSettings";
import type { Period, ReadMode } from "../../../lib/pages/mail";
import { useT } from "../../../lib/ui/i18n";
import { Dropdown } from "../../ui/Dropdown";
import { Switch } from "../../ui/Switch";
import { Modal } from "../../ui/Modal";
import "./MailSettingsDialog.css";

export function MailSettingsDialog({ settings, periods }: {
  settings: ReturnType<typeof useMailSettings>;
  periods: { value: string; label: string }[];
}) {
  const t = useT();
  const { draft, edit, saving, close } = settings;
  if (!draft) return null;
  const modes = (["manual", "immediate", "delayed"] as const).map((value) => ({
    value, label: t(`ui.mail.${value}`),
  }));
  return <Modal title={t("ui.mail.settings")} open onClose={close} footer={<>
    <button type="button" className="btn btn-ghost" disabled={saving} onClick={close}>{t("ui.common.cancel")}</button>
    <button type="button" className="btn btn-primary" disabled={saving} onClick={settings.save}>{t("ui.mail.saveSettings")}</button>
  </>}>
    <div className="mail-settings text-scale">
      <div className="mail-setting">
        <span>{t("ui.mail.readMode")}</span>
        <Dropdown below right locked={saving} options={modes} value={draft.readMode} title={t("ui.mail.readMode")}
          label={t(`ui.mail.${draft.readMode}`)} onPick={(value) => edit({ ...draft, readMode: value as ReadMode })} />
      </div>
      <div className="mail-setting">
        <span>{t("ui.mail.initialPeriod")}</span>
        <Dropdown below right locked={saving} options={periods} value={draft.period} title={t("ui.mail.initialPeriod")}
          label={periods.find((p) => p.value === draft.period)?.label} onPick={(value) => edit({ ...draft, period: value as Period })} />
      </div>
      <div className="mail-setting">
        <span>{t("ui.mail.background")}</span>
        <Switch label={t("ui.mail.background")} on={draft.background} disabled={saving}
          onChange={(on) => edit({ ...draft, background: on, notifications: on && draft.notifications })} />
      </div>
      <div className="mail-setting">
        <span>{t("ui.mail.notifications")}</span>
        <Switch label={t("ui.mail.notifications")} on={draft.background && draft.notifications} disabled={saving || !draft.background}
          onChange={(on) => edit({ ...draft, notifications: on })} />
      </div>
      <p>{t("ui.mail.backgroundHint")}</p>
      <div className="mail-setting">
        <span>{t("ui.mail.offline")}</span>
        <Switch label={t("ui.mail.offline")} on={draft.offline} disabled={saving}
          onChange={(offline) => edit({ ...draft, offline })} />
      </div>
      <p>{t("ui.mail.offlineHint")}</p>
      <div className="mail-setting">
        <span>{t("ui.mail.modelAccess")}</span>
        <Switch label={t("ui.mail.modelAccess")} on={draft.modelAccess} disabled={saving}
          onChange={(modelAccess) => edit({ ...draft, modelAccess })} />
      </div>
      <p>{t("ui.mail.modelHint")}</p>
      <label>{t("ui.mail.signature")}
        <textarea disabled={saving} value={draft.signature} rows={5} maxLength={2000}
          placeholder={t("ui.mail.signaturePlaceholder")} onChange={(e) => edit({ ...draft, signature: e.target.value })} />
      </label>
      <p>{t("ui.mail.signatureHint")}</p>
      {settings.error && <p role="alert">{settings.error}</p>}
    </div>
  </Modal>;
}
