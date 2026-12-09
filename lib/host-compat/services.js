// @ts-check
/** Optional Cordis services must be read through the caller's context. */
/** @param {import('../types.js').HostContext | null | undefined} ctx @param {string} key @returns {any} */
export function safeGet(ctx, key) {
  try { return ctx?.get?.(key) } catch { return null }
}

/** Capability facts only: never include credentials, Peers, or service instances. */
/** @param {import('../types.js').HostContext} ctx */
export function hostCapabilities(ctx) {
  const connection = safeGet(ctx, 'connection')
  const controller = safeGet(ctx, 'sessionController') ?? ctx?.sessionController
  const lookup = safeGet(ctx, 'typert')?.lookups?.get?.('agent')
  return {
    httpAuth: typeof connection?.admit === 'function' ? 'connection.admit'
      : typeof connection?.requestRejection === 'function' ? 'connection.requestRejection'
        : connection && !('requestRejection' in connection) && !('admit' in connection) ? 'webserver.required' : 'unavailable',
    agentResolver: typeof lookup?.resolve === 'function' ? 'typert.lookup.agent'
      : typeof controller?.resolveAgent === 'function' ? 'sessionController.resolveAgent'
        : typeof controller?.agents?.resolveAgent === 'function' ? 'legacy.controller.agents'
          : 'unavailable',
    routes: typeof safeGet(ctx, 'webServer')?.register === 'function',
    tools: typeof (safeGet(ctx, 'tools') ?? ctx?.tools)?.register === 'function',
    questions: typeof safeGet(ctx, 'userQuestions')?.ask === 'function',
  }
}
