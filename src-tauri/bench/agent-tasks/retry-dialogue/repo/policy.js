// Return null when the caller should stop retrying.
export function delay(index, options = {}) {
  const limit = options.limit ?? 3
  if (index > limit) return null
  return 250
}
