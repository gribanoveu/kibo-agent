import { useRef, type CSSProperties } from "react";
import { Brain } from "lucide-react";
import { EFFORTS } from "../../../lib/settings/providerForm";
import { t } from "../../../lib/ui/i18n";
import { ThinkingField } from "./ThinkingField";
import "./ThinkingSlider.css";

/**
 * The thinking level as a scale rather than a list.
 *
 * The levels are ordinal — the model's own default, then the three every
 * reasoning API takes — so a scale says more than four words in a menu: where
 * the turn sits between what it costs fastest and what it thinks longest is
 * read at a glance. The knob snaps, because a level is not a number to be
 * guessed at, and the level in force is said on the row above the scale — no
 * words under it: the stops are the scale, and four names in a 300px panel are
 * read one at a time anyway.
 *
 * A level typed by hand in Settings ("max", a token budget) is still the one in
 * force, so it stands as a stop of its own at the end — where a scale has room
 * for it and a menu of fixed levels did not.
 */
export function ThinkingSlider({ value, onPick }: { value: string; onPick: (level: string) => void }) {
  const stops = EFFORTS.some((level) => level.value === value)
    ? EFFORTS.map((level) => ({ value: level.value, label: t(level.label) }))
    : [...EFFORTS.map((level) => ({ value: level.value, label: t(level.label) })), { value, label: value }];
  const at = Math.max(
    0,
    stops.findIndex((stop) => stop.value === value),
  );
  const share = stops.length > 1 ? (at / (stops.length - 1)) * 100 : 0;
  const track = useRef<HTMLDivElement>(null);

  const pick = (index: number) => {
    const stop = stops[Math.max(0, Math.min(stops.length - 1, index))];
    if (stop && stop.value !== value) onPick(stop.value);
  };
  /** The stop under the pointer: a scale is picked by where it is pressed. */
  const pickAt = (clientX: number) => {
    const box = track.current?.getBoundingClientRect();
    if (!box || box.width === 0) return;
    pick(Math.round(((clientX - box.left) / box.width) * (stops.length - 1)));
  };

  return (
    <div className="thinking-slider">
      <div className="thinking-row">
        <Brain size={14} />
        <span className="thinking-name">{t("ui.composer.panel.thinking")}</span>
        <span className="thinking-level" key={stops[at].value || "default"}>
          {stops[at].label}
        </span>
      </div>
      <div
        ref={track}
        className="thinking-track"
        role="slider"
        tabIndex={0}
        aria-label={t("ui.composer.panel.thinking_title")}
        aria-valuemin={0}
        aria-valuemax={stops.length - 1}
        aria-valuenow={at}
        aria-valuetext={stops[at].label}
        onPointerDown={(e) => {
          e.currentTarget.setPointerCapture(e.pointerId);
          pickAt(e.clientX);
        }}
        onPointerMove={(e) => {
          if (e.buttons) pickAt(e.clientX);
        }}
        // The arrows move one stop: a slider's own keys, as a screen reader
        // expects them — not a shortcut of the window's (architecture.test.ts
        // keeps the arrows of roleNext free for the role chips).
        onKeyDown={(e) => {
          const step = e.key === "ArrowRight" || e.key === "ArrowUp" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowDown" ? -1 : 0;
          if (!step) return;
          e.preventDefault();
          pick(at + step);
        }}
      >
        {/* The band (fill + dot field) lives in its own rounded clipper so the
            spring's overshoot never spills; the knob and its light sit outside
            that clip, so the glow spills soft and round instead of being cut
            square at the track's edge. */}
        <span className="thinking-clip">
          <span className="thinking-fill" style={{ "--share": share / 100 } as CSSProperties}>
            <ThinkingField />
          </span>
        </span>
        {/* Inset by the knob's own radius, so neither end of the scale hangs
            outside the track it belongs to. */}
        <span className="thinking-scale">
          {/* A soft ring of light spilling out of the knob now and then: the motion
              belongs to the level that is set, not to a direction across the track. */}
          <span className="thinking-pulse" style={{ left: `${share}%` }} aria-hidden />
          {stops.map((stop, index) => (
            <span
              key={stop.value || "default"}
              className={`thinking-stop${index === at ? " on" : index < at ? " passed" : ""}`}
              style={{ left: `${stops.length > 1 ? (index / (stops.length - 1)) * 100 : 0}%` } as CSSProperties}
            />
          ))}
          <span className="thinking-knob" style={{ left: `${share}%` }} />
        </span>
      </div>
    </div>
  );
}
