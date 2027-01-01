import { ErrorNote } from "../../ui/ErrorNote";
import type { useMailSettings } from "../../../hooks/pages/useMailSettings";
import type { Period, ReadMode } from "../../../lib/pages/mail";
import { useT } from "../../../lib/ui/i18n";
import { Dropdown } from "../../ui/Dropdown";
import { Switch } from "../../ui/Switch";
import { InfoTip } from "../../ui/InfoTip";
import { PageSheet } from "../../ui/Page";
import { Settings2 } from "../../icons";
import "./MailSettingsSheet.css";

export function MailSettingsSheet({ settings, periods }: {
  settings: ReturnType<typeof useMailSettings>;
  periods: { value: string; label: string }[];
}) {
  const t = useT();
  const { draft, edit, saving, close } = settings;
  if (!draft) return null;
  const modes = (["manual", "immediate", "delayed"] as const).map((value) => ({
    value, label: t(`ui.mail.${value}`),
  }));
  const title = t("ui.mail.settings");
  return <PageSheet icon={Settings2} title={title} label={title} onClose={close}>
    <div className="mail-settings">
      <h3>{t("ui.mail.readingGroup")}</h3>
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
      <h3>{t("ui.mail.syncGroup")}</h3>
      <div className="mail-setting">
        <span>{t("ui.mail.background")} <InfoTip text={t("ui.mail.backgroundHint")} below /></span>
        <Switch label={t("ui.mail.background")} on={draft.background} disabled={saving}
          onChange={(on) => edit({ ...draft, background: on, notifications: on && draft.notifications })} />
      </div>
      <div className="mail-setting">
        <span>{t("ui.mail.notifications")}</span>
        <Switch label={t("ui.mail.notifications")} on={draft.background && draft.notifications} disabled={saving || !draft.background}
          onChange={(on) => edit({ ...draft, notifications: on })} />
      </div>
      <div className="mail-setting">
        <span>{t("ui.mail.offline")} <InfoTip text={t("ui.mail.offlineHint")} below /></span>
        <Switch label={t("ui.mail.offline")} on={draft.offline} disabled={saving}
          onChange={(offline) => edit({ ...draft, offline })} />
      </div>
      <h3>{t("ui.mail.modelGroup")}</h3>
      <div className="mail-setting">
        <span>{t("ui.mail.modelAccess")} <InfoTip text={t("ui.mail.modelHint")} /></span>
        <Switch label={t("ui.mail.modelAccess")} on={draft.modelAccess} disabled={saving}
          onChange={settings.setModelAccess} />
      </div>
      <div className="mail-setting">
        <span>{t("ui.mail.modelAllFolders")} <InfoTip text={t("ui.mail.modelAllFoldersHint")} /></span>
        <Switch label={t("ui.mail.modelAllFolders")} on={draft.modelAccess && draft.modelAllFolders}
          disabled={saving || !draft.modelAccess} onChange={(modelAllFolders) => edit({ ...draft, modelAllFolders })} />
      </div>
      <h3><label htmlFor="mail-signature">{t("ui.mail.signature")}</label> <InfoTip text={t("ui.mail.signatureHint")} /></h3>
      <textarea id="mail-signature" disabled={saving} value={draft.signature} rows={3} maxLength={2000}
        placeholder={t("ui.mail.signaturePlaceholder")} onChange={(e) => edit({ ...draft, signature: e.target.value })} />
    </div>
    <div className="mail-sheet-actions">
      {settings.error && <ErrorNote message={settings.error} />}
      <button type="button" className="btn btn-ghost" disabled={saving} onClick={close}>{t("ui.common.cancel")}</button>
      <button type="button" className="btn btn-primary" disabled={saving} onClick={settings.save}>{t("ui.mail.saveSettings")}</button>
    </div>
  </PageSheet>;
}
