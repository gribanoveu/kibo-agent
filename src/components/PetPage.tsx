import { Lock } from "lucide-react";
import { usePetDays } from "../hooks/usePetDays";
import { t, useT, type MessageKey, type PluralBase } from "../lib/i18n";
import { openDay, setPet, unlockedAt, usePet, type Piece } from "../lib/pet";
import { ACCESSORIES, EYES, ORIGINAL, PALETTES, type AccessoryId, type EyeId, type PaletteId, type PetLook } from "../lib/petConfig";
import { KiboPuff } from "./KiboPuff";
import { Page } from "./Page";
import { Switch } from "./Switch";
import { PALETTE_STOPS } from "./pet/artwork";
import "./PetPage.css";

/**
 * The pet's page (`docs/81-pet-poof.md`): whether Puff lives on the new chat
 * screen and what it wears. A piece the days have not opened yet is still
 * shown, dimmed, with the day it opens — the page never hides what there is
 * to earn, and a click on it changes nothing.
 */
export function PetPage() {
  useT();
  const pet = usePet();
  const days = usePetDays();
  const unlocked = unlockedAt(days ?? 0);
  const open = (piece: Piece) =>
    piece.kind === "palette"
      ? unlocked.palettes.has(piece.id as PaletteId)
      : piece.kind === "eye"
        ? unlocked.eyes.has(piece.id as EyeId)
        : unlocked.accessories.has(piece.id as AccessoryId);
  const wear = (look: PetLook) => setPet({ ...pet, look });
  const original = pet.look.palette === ORIGINAL.palette && pet.look.eyes === ORIGINAL.eyes && pet.look.accessories.length === 0;

  const chip = (piece: Piece, pressed: boolean, onPick: () => void, swatch?: string) => {
    const key = `${piece.kind}.${piece.id}`;
    const opened = open(piece);
    return (
      <button
        key={key}
        type="button"
        className={`pet-chip${pressed ? " on" : ""}`}
        aria-pressed={pressed}
        disabled={!opened}
        title={opened ? undefined : t("ui.pet.locked", { day: openDay(piece) })}
        onClick={onPick}
      >
        {swatch && <i className="pet-swatch" style={{ background: swatch }} aria-hidden="true" />}
        {!opened && <Lock size={11} aria-hidden="true" />}
        <span>{t(`ui.pet.${piece.kind}.${piece.id}` as MessageKey)}</span>
      </button>
    );
  };

  return (
    <Page title={t("ui.pet.title")}>
      <div className="pet-page">
        <section className="pet-hero">
          <KiboPuff size={168} look={pet.look} className="pet-portrait" />
          <div className="pet-hero-side">
            <h2>{t("ui.pet.heading")}</h2>
            <p className="pet-days">{t("ui.pet.days" as PluralBase, { count: days ?? 0 })}</p>
            <label className="pet-toggle">
              <span>{t("ui.pet.enable")}</span>
              <Switch label={t("ui.pet.enable")} on={pet.on} onChange={(on) => setPet({ ...pet, on })} />
            </label>
          </div>
        </section>

        <section className="pet-group">
          <h3>{t("ui.pet.section.outfit")}</h3>
          <div className="pet-chips">
            <button type="button" className={`pet-chip${original ? " on" : ""}`} aria-pressed={original} onClick={() => wear(ORIGINAL)}>
              <span>{t("ui.pet.original")}</span>
            </button>
          </div>
        </section>

        <section className="pet-group">
          <h3>{t("ui.pet.section.palettes")}</h3>
          <div className="pet-chips">
            {PALETTES.map((id) => {
              const [top, middle, bottom] = PALETTE_STOPS[id];
              return chip({ kind: "palette", id }, pet.look.palette === id, () => wear({ ...pet.look, palette: id }), `linear-gradient(135deg, ${top}, ${middle} 55%, ${bottom})`);
            })}
          </div>
        </section>

        <section className="pet-group">
          <h3>{t("ui.pet.section.eyes")}</h3>
          <div className="pet-chips">
            {EYES.map((id) => chip({ kind: "eye", id }, pet.look.eyes === id, () => wear({ ...pet.look, eyes: id })))}
          </div>
        </section>

        <section className="pet-group">
          <h3>{t("ui.pet.section.accessories")}</h3>
          <div className="pet-chips">
            {ACCESSORIES.map((id) => {
              const on = pet.look.accessories.includes(id);
              const accessories = on ? pet.look.accessories.filter((one) => one !== id) : [...pet.look.accessories, id];
              return chip({ kind: "accessory", id }, on, () => wear({ ...pet.look, accessories }));
            })}
          </div>
        </section>
      </div>
    </Page>
  );
}
