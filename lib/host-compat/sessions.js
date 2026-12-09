// @ts-check
import { safeGet } from './services.js'

/**
 * Resolve an existing identity without creating another Session. A resolver's
 * rejection is authoritative: do not bypass writer/archive/ownership policy.
 * @param {any} controller
 * @param {string} sessionId
 * @param {import('../types.js').HostContext | null} [ctx]
 * @returns {Promise<any>}
 */
export async function resolveHostAgent(controller, sessionId, ctx = null) {
  const lookup = safeGet(ctx, 'typert')?.lookups?.get?.('agent')
  if (typeof lookup?.resolve === 'function') {
    const agent = await lookup.resolve(sessionId)
    if (!agent || String(agent.id ?? agent.session?.header?.id) !== String(sessionId)) {
      throw new Error('宿主没有返回请求的会话 agent')
    }
    return agent
  }
  let got
  if (typeof controller?.resolveAgent === 'function') {
    got = await controller.resolveAgent(sessionId)
  } else {
    const live = safeGet(ctx, 'agents')?.get?.(sessionId)
    if (live) return live
    // Older releases exposed only this internal controller. Keep that debt in
    // one adapter; current releases always select the public Typert lookup.
    if (typeof controller?.agents?.resolveAgent === 'function') got = await controller.agents.resolveAgent(sessionId)
    else throw new Error('宿主没有会话恢复接口（typert.lookup.agent / sessionController.resolveAgent）')
  }
  if (got?.error) throw got.error
  if (!got?.agent) throw new Error('宿主说恢复好了，但没把 agent 交出来')
  return got.agent
}
