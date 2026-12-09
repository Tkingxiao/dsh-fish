// @ts-check
/** Optional Cordis services must be read through the caller's context. */
/** @param {import('../types.js').HostContext | null | undefined} ctx @param {string} key @returns {any} */
export function safeGet(ctx, key) {
  try { return ctx?.get?.(key) } catch { return null }
}
