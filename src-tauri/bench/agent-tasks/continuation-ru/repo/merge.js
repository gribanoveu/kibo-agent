export function mergeTasks(left, right) {
  const seen = new Set()
  return [...left, ...right].filter(task => {
    if (seen.has(task.title)) return false
    seen.add(task.title)
    return true
  })
}
