import { useEffect, useState, type ComponentType, type ReactNode } from "react";
import { Cat, Check, CircleDot, Feather, Glasses as GlassesIcon, Lock, RotateCcw } from "lucide-react";
import { usePetDays } from "../hooks/usePetDays";
import { t, useT, type MessageKey, type PluralBase } from "../lib/i18n";
import { allowedAt, nextUnlock, openDay, setPet, unlockProgress, unlockedAt, usePet, type Piece } from "../lib/pet";
import { ACCESSORIES, EYES, ORIGINAL, PALETTES, type AccessoryId, type EyeId, type PaletteId, type PetLook } from "../lib/petConfig";
import { KiboPuff } from "./KiboPuff";
import { Page } from "./Page";
import { Switch } from "./Switch";
import { Eyes, PALETTE_STOPS } from "./pet/artwork";
import "./PetPage.css";

/** What an accessory's tile draws: the piece of the wardrobe in a glyph of its own. */
const ACCESSORY_ICONS: Record<AccessoryId, ComponentType<{ size?: number }>> = {
  ears: Cat,
  wings: Feather,
  halo: CircleDot,
  glasses: GlassesIcon,
};

/** The wardrobe's drawers, as a game's wardrobe row keeps them. */
type Drawer = "palettes" | "eyes" | "accessories";
const DRAWERS: { id: Drawer; label: MessageKey }[] = [
  { id: "palettes", label: "ui.pet.section.palettes" },
  { id: "eyes", label: "ui.pet.section.eyes" },
  { id: "accessories", label: "ui.pet.section.accessories" },
];

/** The pieces a drawer holds, in its own order. */
const inDrawer = (drawer: Drawer): Piece[] =>
  drawer === "palettes"
    ? PALETTES.map((id) => ({ kind: "palette" as const, id }))
    : drawer === "eyes"
      ? EYES.map((id) => ({ kind: "eye" as const, id }))
      : ACCESSORIES.map((id) => ({ kind: "accessory" as const, id }));

/**
 * The pet's page (`docs/81-pet-poof.md`), in the spirit of a mobile game's
 * wardrobe: the stage on top with Puff in its glow, the days, the Original and
 * the switch, and under it a drawer row of the wardrobe — one drawer open at a
 * time as tiles, each a tap that picks it or a lock with the day it opens —
 * and the bar toward the next thing the days unlock. A piece the days have not
 * opened is still shown, dimmed, and a click on it changes nothing.
 */
export function PetPage() {
  useT();
  const pet = usePet();
  const days = usePetDays();
  const [drawer, setDrawer] = useState<Drawer>("palettes");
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
  /** The face's own light for the eye tiles: the palette Puff wears right now. */
  const [top, middle, bottom] = PALETTE_STOPS[pet.look.palette];
  const next = nextUnlock(days ?? 0);
  const progress = unlockProgress(days ?? 0);

  const tile = (piece: Piece, pressed: boolean, onPick: () => void, art: ReactNode) => {
    const key = `${piece.kind}.${piece.id}`;
    const label = t(`ui.pet.${piece.kind}.${piece.id}` as MessageKey);
    const opened = open(piece);
    // Worn only while open: a piece the days no longer open is not pressed under a locked tile.
    const worn = pressed && opened;
    return (
      <button
        key={key}
        type="button"
        className={`pet-tile${worn ? " on" : ""}${opened ? "" : " locked"}`}
        aria-label={label}
        aria-pressed={worn}
        disabled={!opened}
        title={opened ? undefined : `${t("ui.pet.locked", { day: openDay(piece) })} · ${t("ui.pet.days" as PluralBase, { count: days ?? 0 })}`}
        onClick={onPick}
      >
        <span className="pet-tile-art" aria-hidden="true">
          {art}
        </span>
        <span className="pet-tile-name" aria-hidden="true">
          {label}
        </span>
        {opened ? (
          worn && (
            <span className="pet-tile-mark pet-tile-check" aria-hidden="true">
              <Check size={11} />
            </span>
          )
        ) : (
          <span className="pet-tile-mark pet-tile-lock" aria-hidden="true">
            <Lock size={10} />
            {openDay(piece)}
          </span>
        )}
      </button>
    );
  };

  return (
    <Page title={t("ui.pet.title")}>
      <div className="pet-page">
        <h2 className="pet-heading">{t("ui.pet.heading")}</h2>

        <section className="pet-stage">
          <div className="pet-stage-bar">
            <span className="pet-days-badge">{t("ui.pet.days" as PluralBase, { count: days ?? 0 })}</span>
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
          <KiboPuff size={210} look={pet.look} className="pet-portrait" />
          <label className="pet-toggle">
            {t("ui.pet.enable")}
            <Switch label={t("ui.pet.enable")} on={pet.on} onChange={(on) => setPet({ ...pet, on })} />
          </label>
          {next && (
            <div className="pet-next">
              <div className="pet-next-track" aria-hidden="true">
                <span style={{ width: `${Math.round(progress * 100)}%` }} />
              </div>
              <p className="pet-next-text">
                {t("ui.pet.next", {
                  day: next.day,
                  name: next.pieces.map((piece) => t(`ui.pet.${piece.kind}.${piece.id}` as MessageKey)).join(", "),
                })}
              </p>
            </div>
          )}
        </section>

        <div className="pet-tabs" role="tablist" aria-label={t("ui.pet.section.outfit")}>
          {DRAWERS.map((one) => {
            const pieces = inDrawer(one.id);
            const label = t(one.label);
            const on = drawer === one.id;
            return (
              <button
                key={one.id}
                type="button"
                role="tab"
                aria-selected={on}
                aria-label={label}
                className={`pet-tab${on ? " on" : ""}`}
                onClick={() => setDrawer(one.id)}
              >
                {label}
                <span className="pet-tab-count" aria-hidden="true">
                  {pieces.filter(open).length}/{pieces.length}
                </span>
              </button>
            );
          })}
        </div>

        <div className="pet-tiles">
          {drawer === "palettes" &&
            PALETTES.map((id) => {
              const [sky, mid, deep] = PALETTE_STOPS[id];
              const swatch = <i className="pet-swatch" style={{ background: `linear-gradient(135deg, ${sky}, ${mid} 55%, ${deep})` }} />;
              return tile({ kind: "palette", id }, pet.look.palette === id, () => wear({ ...pet.look, palette: id }), swatch);
            })}
          {drawer === "eyes" &&
            EYES.map((id) => {
              const face = (
                <span className="pet-tile-face" style={{ background: `radial-gradient(circle at 50% 32%, ${top}, ${middle} 55%, ${bottom})` }}>
                  <svg viewBox="-10 -6 20 12">
                    <Eyes style={id} glasses={false} />
                  </svg>
                </span>
              );
              return tile({ kind: "eye", id }, pet.look.eyes === id, () => wear({ ...pet.look, eyes: id }), face);
            })}
          {drawer === "accessories" &&
            ACCESSORIES.map((id) => {
              const on = pet.look.accessories.includes(id);
              const accessories = on ? pet.look.accessories.filter((one) => one !== id) : [...pet.look.accessories, id];
              const Icon = ACCESSORY_ICONS[id];
              return tile({ kind: "accessory", id }, on, () => wear({ ...pet.look, accessories }), <Icon size={22} />);
            })}
        </div>
      </div>
    </Page>
  );
}
