import { useEffect, type ComponentType, type CSSProperties, type ReactNode } from "react";
import { Cat, Check, CircleDot, Feather, Flower2, Glasses as GlassesIcon, Lock, RadioTower, Ribbon, RotateCcw } from "lucide-react";
import { usePetDays } from "../hooks/usePetDays";
import { t, useT, type MessageKey, type PluralBase } from "../lib/i18n";
import { allowedAt, openDay, setPet, unlockedAt, usePet, type Piece } from "../lib/pet";
import { ACCESSORIES, EYES, ORIGINAL, PALETTES, type AccessoryId, type EyeId, type PaletteId, type PetLook } from "../lib/petConfig";
import { KiboPuff } from "./KiboPuff";
import { Page } from "./Page";
import { Switch } from "./Switch";
import { Eyes, PALETTE_STOPS } from "./pet/artwork";
import "./PetPage.css";

/** What an accessory's row draws: the piece of the wardrobe in a glyph of its own. */
const ACCESSORY_ICONS: Record<AccessoryId, ComponentType<{ size?: number }>> = {
  ears: Cat,
  wings: Feather,
  halo: CircleDot,
  glasses: GlassesIcon,
  bow: Ribbon,
  antenna: RadioTower,
  flower: Flower2,
};

/**
 * The pet's page (`docs/81-pet-poof.md`), in the spirit of a mobile game's
 * wardrobe: Puff on top with the Original beside the switch, and under it the
 * wardrobe in three sections — palettes as round swatches, eyes as cards with a
 * little face, accessories as cards with their glyph — each under its heading,
 * no drawers. A piece the days have not opened yet carries a ring filled by how
 * near its day is, the lock inside it and the day under it; open pieces carry a
 * check when worn. A click on a locked piece changes nothing.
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
  // A piece the days no longer open — a look kept from before, a reset metrics file, another
  // app dir — comes off: what is worn is what the days allow.
  useEffect(() => {
    if (days === null) return;
    const allowed = allowedAt(pet.look, days);
    if (allowed.palette !== pet.look.palette || allowed.eyes !== pet.look.eyes || allowed.accessories.length !== pet.look.accessories.length) {
      setPet({ ...pet, look: allowed });
    }
  }, [days, pet]);
  /** The face's own light for the eye cards: the palette Puff wears right now. */
  const [top, middle, bottom] = PALETTE_STOPS[pet.look.palette];

  /** How near the days stand to the piece, in whole percent: full once it is open. */
  const progressOf = (opened: boolean, day: number) =>
    opened || day === 0 ? 100 : Math.round(Math.max(0, Math.min(1, (days ?? 0) / day)) * 100);
  const hint = (opened: boolean, day: number) =>
    opened ? undefined : `${t("ui.pet.locked", { day })} · ${t("ui.pet.days" as PluralBase, { count: days ?? 0 })}`;
  /** The ring that says how near a locked piece is: the arc is the days, the lock sits inside. */
  const ring = (percent: number) => (
    <span className="pet-ring" style={{ "--pet-progress": `${percent}%` } as CSSProperties} data-progress={percent} aria-hidden="true">
      <Lock size={9} />
    </span>
  );
  const check = (
    <span className="pet-check" aria-hidden="true">
      <Check size={12} />
    </span>
  );

  const pick = (piece: Piece, pressed: boolean, onPick: () => void, art: ReactNode) => {
    const label = t(`ui.pet.${piece.kind}.${piece.id}` as MessageKey);
    const opened = open(piece);
    // Worn only while open: a piece the days no longer open is not pressed under a locked card.
    const worn = pressed && opened;
    const day = openDay(piece);
    return (
      <button
        key={piece.id}
        type="button"
        className={`pet-pick${worn ? " on" : ""}`}
        aria-label={label}
        aria-pressed={worn}
        disabled={!opened}
        title={hint(opened, day)}
        onClick={onPick}
      >
        <span className="pet-pick-art" aria-hidden="true">
          {art}
          {!opened && ring(progressOf(opened, day))}
          {worn && check}
        </span>
        <span className="pet-pick-name" aria-hidden="true">
          {label}
        </span>
        {!opened && (
          <span className="pet-pick-day" aria-hidden="true">
            {day}
          </span>
        )}
      </button>
    );
  };

  return (
    <Page title={t("ui.pet.title")}>
      <div className="pet-page">
        <section className="pet-stage">
          <KiboPuff size={210} look={pet.look} className="pet-portrait" />
          <div className="pet-stage-controls">
            <label className="pet-toggle">
              {t("ui.pet.enable")}
              <Switch label={t("ui.pet.enable")} on={pet.on} onChange={(on) => setPet({ ...pet, on })} />
            </label>
            <button
              type="button"
              className={`pet-reset${original ? " on" : ""}`}
              aria-label={t("ui.pet.original")}
              aria-pressed={original}
              onClick={() => wear(ORIGINAL)}
            >
              <RotateCcw size={13} aria-hidden="true" />
              {t("ui.pet.original")}
            </button>
          </div>
        </section>

        <section className="pet-group">
          <h3>{t("ui.pet.section.palettes")}</h3>
          <div className="pet-picks">
            {PALETTES.map((id) => {
              const [sky, mid, deep] = PALETTE_STOPS[id];
              const swatch = <i className="pet-swatch" style={{ background: `linear-gradient(135deg, ${sky}, ${mid} 55%, ${deep})` }} />;
              return pick({ kind: "palette", id }, pet.look.palette === id, () => wear({ ...pet.look, palette: id }), swatch);
            })}
          </div>
        </section>

        <section className="pet-group">
          <h3>{t("ui.pet.section.eyes")}</h3>
          <div className="pet-picks">
            {EYES.map((id) => {
              const face = (
                <span className="pet-face" style={{ background: `radial-gradient(circle at 50% 32%, ${top}, ${middle} 55%, ${bottom})` }}>
                  <svg viewBox="-10 -6 20 12">
                    <Eyes style={id} glasses={false} />
                  </svg>
                </span>
              );
              return pick({ kind: "eye", id }, pet.look.eyes === id, () => wear({ ...pet.look, eyes: id }), face);
            })}
          </div>
        </section>

        <section className="pet-group">
          <h3>{t("ui.pet.section.accessories")}</h3>
          <div className="pet-picks">
            {ACCESSORIES.map((id) => {
              const on = pet.look.accessories.includes(id);
              const accessories = on ? pet.look.accessories.filter((one) => one !== id) : [...pet.look.accessories, id];
              const Icon = ACCESSORY_ICONS[id];
              const art = (
                <span className="pet-badge">
                  <Icon size={18} />
                </span>
              );
              return pick({ kind: "accessory", id }, on, () => wear({ ...pet.look, accessories }), art);
            })}
          </div>
        </section>
      </div>
    </Page>
  );
}
