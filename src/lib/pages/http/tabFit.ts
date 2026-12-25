/**
 * How many of a row's items the room can keep — the widths in the order they are
 * drawn, the gap between them, the width of the menu that would stand at the end,
 * and the room the row has.
 *
 * The ones kept are always a prefix: what does not fit goes into the menu, and a
 * menu with nothing behind it is not drawn — so the room is only given up for it
 * while something else is left out. That is why the last item may fit where the
 * one before it did not.
 */
export function tabsThatFit(widths: number[], gap: number, menu: number, room: number): number {
  let fits = 0;
  let used = 0;
  widths.forEach((width, i) => {
    used += (i > 0 ? gap : 0) + width;
    const reserve = i < widths.length - 1 ? gap + menu : 0;
    if (used + reserve <= room) fits = i + 1;
  });
  return fits;
}
