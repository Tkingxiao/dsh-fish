// @ts-check
import { safeGet } from './services.js'

/** @param {any} rejection */
function denied(rejection) {
  const raw = typeof rejection === 'number' ? rejection : Number(rejection?.status)
  const status = Number.isInteger(raw) && raw >= 400 && raw <= 599 ? raw : 403
  const message = String(rejection?.message ?? '').trim() || (status === 401
    ? 'unauthenticated（登录已失效或缺少凭据，请从当前 DSH 的入口重新打开；外部进程使用本机桥接口）'
    : status === 403 ? 'forbidden（这个 Host 或来源不被宿主接受）' : 'host authentication unavailable')
  return { status, message, code: status === 401 ? 'host/unauthenticated' : status === 403 ? 'host/forbidden' : 'host/auth-unavailable' }
}

/**
 * Authentication belongs to the Host. Never read its signing key or accept a
 * bridge token as a browser credential. The WebServer supplies admittedPeer.
 * @param {import('../types.js').HostContext} ctx
 * @param {import('../types.js').HttpRequest} req
 * @param {any} [admittedPeer]
 */
/**
 * 0.2.3 起 WebServer 的 auth:'required' 只证明「已认证」，不保证是主人；
 * 旧版 browserPeer 固定 { kind: 'owner' }。观察台读的是整份账本，所以
 * 新宿主这条分支要自己再看一眼 principal（2026-12-10，晴猫 PR #224 点评）。
 * principal 缺失时不拦：过渡期宿主可能传的不是 Peer，不能因此锁死入口。
 * @param {any} peer
 */
function ownerPeer(peer) {
  const kind = peer?.principal?.kind
  return kind === undefined || kind === null || kind === 'owner'
}

export function checkHttpAccess(ctx, req, admittedPeer) {
  const connection = safeGet(ctx, 'connection')
  if (!connection) return denied({ status: 503, message: 'connection service unavailable' })
  if (admittedPeer !== undefined) {
    if (admittedPeer?.signal?.aborted === true) return denied(401)
    if (!ownerPeer(admittedPeer)) return denied({ status: 403, message: 'forbidden（这个连接不是主人，观察台只对主人开放）' })
    return admittedPeer?.signal?.aborted === false ? null : denied(503)
  }
  if (typeof connection.admit === 'function') {
    const admission = connection.admit(req)
    if (admission && 'rejection' in admission) return denied(admission.rejection)
    if (!ownerPeer(admission?.peer)) return denied({ status: 403, message: 'forbidden（这个连接不是主人，观察台只对主人开放）' })
    // 路由要判断 principal 时能拿到宿主核实过的 peer；只透传，不改原有准入。
    if (admission?.peer) req.admittedPeer = admission.peer
    if (admission?.peer?.signal?.aborted === true) return denied(401)
    return admission?.peer?.signal?.aborted === false ? null : denied(503)
  }
  if ('admit' in connection) return denied(503)
  if (typeof connection.requestRejection === 'function') {
    const rejection = connection.requestRejection(req)
    if (rejection) return denied(rejection)
    // 0.2.2 没有 Peer：requestRejection 通过就说明宿主已经认可这个浏览器，
    // 旧版 browserPeer 固定是 owner。记来源，别让 ownerDenied 把它当成「没身份」。
    if (req && typeof req === 'object') req.hostAdmission = 'host-verified'
    return null
  }
  if ('requestRejection' in connection) return denied(503)
  // Transitional WebServer releases authorize auth:'required' before dispatch
  // but expose neither admission method. Only registered routes use this path.
  if (req && typeof req === 'object') req.hostAdmission = 'host-verified'
  return null
}
