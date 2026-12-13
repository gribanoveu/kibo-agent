import "./StartBackdrop.css";

/**
 * The start screen's light: two soft bodies of it drifting and breathing behind
 * the greeting, over the field of dots that is the column's own background — a
 * new chat's screen is a place rather than a list that is empty, and the place
 * is calm.
 *
 * Nothing here answers the pointer and nothing is drawn by script: the field is
 * two CSS tiles and the lights are radial gradients the compositor moves and
 * fades on long, unsynchronised loops. A still screen costs nothing at all; a
 * drifting one costs the compositor a little and no work in the window's own
 * thread. Under `prefers-reduced-motion` the lights hold still.
 *
 * It is the column's layer, not the greeting's: `StartBackdrop.css` puts it
 * behind everything in `.main` and out of reach of the pointer, so a press goes
 * where it was meant to.
 */
export function StartBackdrop() {
  return (
    <div className="start-backdrop" aria-hidden>
      <span className="glow a" />
      <span className="glow b" />
    </div>
  );
}
