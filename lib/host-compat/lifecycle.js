// @ts-check
/** Normalize Host registration handles without teaching callers each shape. */
/** @param {any} handle @returns {() => any} */
export function disposerOf(handle) {
  const handles = Array.isArray(handle) ? handle.map(disposerOf) : null
  let disposed = false
  let pending
  return () => {
    if (disposed) return pending
    disposed = true
    if (handles) {
      const tasks = []
      for (const dispose of handles.reverse()) {
        try { tasks.push(dispose()) } catch { /* Continue withdrawing independent contributions. */ }
      }
      pending = Promise.allSettled(tasks)
    } else {
      const result = typeof handle === 'function' ? handle() : handle?.dispose?.()
      if (result && typeof result.then === 'function') pending = Promise.resolve(result).catch(() => {})
    }
    return pending
  }
}
