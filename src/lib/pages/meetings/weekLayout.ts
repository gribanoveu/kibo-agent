import type { CalendarEvent } from "./calendar";

type Block = { event: CalendarEvent; start: number; end: number; column: number; columns: number };

/** Coordinates are local wall-clock minutes, including days when the UTC offset changes.
 * Give short events a clickable minimum and split only overlapping clusters into lanes. */
export function weekBlocks(day: Date, events: CalendarEvent[]) {
  const midnight = new Date(day).setHours(0, 0, 0, 0);
  const tomorrow = new Date(day).setHours(24, 0, 0, 0);
  const minute = (stamp: number) => {
    const time = new Date(stamp);
    return time.getHours() * 60 + time.getMinutes();
  };
  const blocks: Block[] = [];
  for (const event of events) {
    if (event.allDay || event.start >= tomorrow || event.end < midnight ||
        (event.end === midnight && event.start < midnight)) continue;
    const start = event.start < midnight ? 0 : Math.min(1420, minute(event.start));
    const end = event.end >= tomorrow ? 1440 : Math.max(start + 20, minute(event.end));
    blocks.push({ event, start, end, column: 0, columns: 1 });
  }
  blocks.sort((a, b) => a.start - b.start || b.end - a.end);
  let first = 0, until = 0;
  const lanes: number[] = [];
  function finish(last: number) {
    for (let i = first; i < last; i++) blocks[i].columns = lanes.length;
    first = last;
    lanes.length = 0;
  }
  blocks.forEach((block, index) => {
    if (block.start >= until) finish(index);
    const free = lanes.findIndex((end) => end <= block.start);
    block.column = free < 0 ? lanes.length : free;
    lanes[block.column] = block.end;
    until = Math.max(until, block.end);
  });
  finish(blocks.length);
  return blocks;
}

// Timed appointments block the actual interval, not the minimum visual height.
// The all-day ribbon stays independent of the clock grid.
export function freeSlots(day: Date, events: CalendarEvent[], now: number) {
  const slots: { minute: number; at: number }[] = [];
  for (let minute = 0; minute < 1440; minute += 30) {
    const local = new Date(day);
    const at = local.setHours(Math.floor(minute / 60), minute % 60, 0, 0);
    if (at <= now || local.getHours() * 60 + local.getMinutes() !== minute) continue;
    if (events.some((e) => !e.allDay && e.end > at && e.start < at + 1_800_000)) continue;
    slots.push({ minute, at });
  }
  return slots;
}
