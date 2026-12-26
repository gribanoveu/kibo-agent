import { t, type MessageKey } from "../../ui/i18n";
import { invoke } from "@tauri-apps/api/core";
import { listen, type UnlistenFn } from "@tauri-apps/api/event";
import { inTauri } from "../../ui/backend";
import { forgetHistory } from "../mongo/mongo";

/** A feature built into the app that the user turns on from the Catalog
    (`domain::ui::features`, docs/33-features.md). Its id is what a page's `feature` names. */
export type FeatureView = {
  id: string;
  name: string;
  description: string;
  /** One line for the card and the top of the sheet; `description` is the long text. */
  summary: string;
  on: boolean;
  /** What the build says it should be until the user chooses (`enabled_by_default`). */
  defaultOn: boolean;
  /** On for everyone, whatever the settings say — no card in the Catalog: there is nothing to choose. */
  alwaysOn: boolean;
  /** What the model is given, as it is told. */
  tools: { name: string; description: string }[];
  /** Whether the model gets them while the feature is on. */
  toolsOn: boolean;
  /** Whether Fix also selects the corrected text's dominant system keyboard layout. */
  layoutSwitchOn: boolean;
  /** macOS and Windows only. */
  layoutSwitchSupported: boolean;
  /** Where: "Assistant chat", "Agent", "Analyst". */
  places: string[];
  /** Its file, `~/.kibo/…`; null for a feature with none. */
  data: string | null;
  hasData: boolean;
  /** The feature whose panel carries this one as a switch; null for a card of its own. */
  within: string | null;
};

/**
 * A feature's own words come from the catalog by its id — the manifest's are
 * the backend's, in English, for its error messages and the DTO's fallback.
 */
export const featureText = (feature: FeatureView) => ({
  name: t(`ui.feature.${feature.id}.name` as MessageKey),
  summary: t(`ui.feature.${feature.id}.summary` as MessageKey),
  description: t(`ui.feature.${feature.id}.description` as MessageKey),
});

export const FEATURES_EVENT = "features:changed";

export async function onFeaturesChanged(handler: () => void): Promise<UnlistenFn> {
  if (!inTauri()) return () => {};
  return listen(FEATURES_EVENT, () => handler());
}

export async function featuresList(): Promise<FeatureView[]> {
  if (!inTauri()) return [];
  return invoke<FeatureView[]>("features_list");
}

const requireBackend = () => {
  if (!inTauri()) throw new Error(t("ui.desktop_only"));
};

/** From the next turn on. The list after it. */
export async function setFeature(id: string, on: boolean): Promise<FeatureView[]> {
  requireBackend();
  return invoke<FeatureView[]>("features_set", { id, on });
}

/** Whether the model gets the feature's tools, from the next turn; the feature stays as it is. The list after it. */
export async function setFeatureTools(id: string, on: boolean): Promise<FeatureView[]> {
  requireBackend();
  return invoke<FeatureView[]>("features_set_tools", { id, on });
}

/** Whether Fix also selects the corrected text's dominant system keyboard layout. */
export async function setFeatureLayoutSwitch(on: boolean): Promise<FeatureView[]> {
  requireBackend();
  return invoke<FeatureView[]>("features_set_layout_switch", { on });
}

/** Only while it is off. The list after it. */
export async function deleteFeatureData(id: string): Promise<FeatureView[]> {
  requireBackend();
  const list = await invoke<FeatureView[]>("features_delete_data", { id });
  // What the MongoDB page keeps in this window's storage goes with its connections.
  if (id === "mongodb") forgetHistory();
  return list;
}
