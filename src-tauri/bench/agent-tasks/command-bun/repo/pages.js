export function pageCount(items, size) {
  return Math.max(1, Math.ceil(items / size))
}
