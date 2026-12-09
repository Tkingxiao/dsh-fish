/**
 * trillion-context 只读原文检索的契约层。
 *
 * 为什么单独一层：v1 的字段（occurredAt / seenAt / roles / indexVersion）和
 * 本地档案不是一套，混进 archive.js 会把“本地能按人筛”和“远端只分她/不是她”
 * 混成同一种回执。这里只做 DSH 参数 → API 请求、API 响应 → 本地渲染行的转换，
 * 不碰文件、不发网络请求；这样契约变了只改这一层，测试也不用起代理。
 *
 * 边界：只读；不写 archive、不写 events、不碰本地 index。远端没有 scene，
 * 也没有逐条 speaker，所以按名字/身份/场合筛只能明确拒绝或降级说明。
 */
// @ts-check

export const TRILLION_SEARCH_PATH = '/__trillion/v1/history/search'
export const TRILLION_EXPAND_PATH = '/__trillion/v1/history/expand'
export const TRILLION_HEALTH_PATH = '/__trillion/v1/history/health'
export const TRILLION_MAX_CONVERSATIONS = 8
export const TRILLION_API_LIMIT_MAX = 20
export const TRILLION_OFFSET_MAX = 200

function intInRange(value, fallback, min, max) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.trunc(n)))
}

function dayKeyOf(ms) {
  const d = new Date(Number(ms) || 0)
  if (!Number.isFinite(d.getTime())) return ''
  const p = (n) => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`
}

/**
 * 远端只认 user / assistant / tool；DSH 的 owner/her/other 要显式翻译。
 * 这里只翻译到“能不能按角色筛”这一层，不假装能按名字筛。
 * @param {{speaker?:string, identity?:string, scene?:string}} args
 */
export function remoteRolePlan(args = {}) {
  const speaker = String(args.speaker || '').trim()
  const identity = String(args.identity || '').trim()
  const scene = String(args.scene || '').trim()
  if (scene) {
    return {
      ok: false,
      error: `trillion 不记录场合，不能按「${scene}」筛；这条只能在本地档案查。`,
    }
  }
  const bySpeaker = speaker === '她' ? 'her' : speaker === '你' ? 'owner' : ''
  if (speaker && !bySpeaker) {
    return {
      ok: false,
      error: `trillion 只分「她」和「不是她」，不能按「${speaker}」筛；这不是档案里没有，是这条通路不分人。要按名字筛，切回本地档案。`,
    }
  }
  if (identity && !['her', 'owner', 'other', 'unknown'].includes(identity)) {
    return { ok: false, error: '身份只能是 owner / her / other / unknown。' }
  }
  if (identity === 'other' || identity === 'unknown') {
    return {
      ok: false,
      error: `trillion 只分「她」和「不是她」，不能按「${identity === 'other' ? '别人' : '不明身份'}」筛；这不是档案里没有，是这条通路不分人。要按身份筛，切回本地档案。`,
    }
  }
  if (bySpeaker && identity && bySpeaker !== identity) {
    return { ok: false, error: '说话人和身份对不上：她/你 与 her/owner 要一致。' }
  }
  const role = bySpeaker || identity
  if (role === 'her') return { ok: true, roles: ['assistant'], note: '' }
  if (role === 'owner') {
    return {
      ok: true,
      roles: ['user'],
      note: 'trillion 把主人和群友都算 user，这次按「不是她」筛，可能混进别人。',
    }
  }
  return { ok: true, roles: [], note: '' }
}

/**
 * DSH 的 days/from/to → API 的 since/until。
 * 同时给 days 和 from 时取更晚的起点（交集），和本地档案的语义一致。
 */
export function buildSearchRequest({
  query = '',
  conversationIds = [],
  days = 0,
  fromMs = 0,
  toMs = 0,
  limit = 3,
  offset = 0,
  includeUndated = false,
  roles = [],
  now = Date.now(),
} = {}) {
  const ids = [...new Set((Array.isArray(conversationIds) ? conversationIds : [])
    .map((id) => String(id || '').trim())
    .filter(Boolean))]
  if (!ids.length) throw new RangeError('trillion 检索至少要有 1 个会话 id。')
  if (ids.length > TRILLION_MAX_CONVERSATIONS) {
    throw new RangeError(`trillion 一次最多查 ${TRILLION_MAX_CONVERSATIONS} 个会话。`)
  }
  const off = intInRange(offset, 0, 0, TRILLION_OFFSET_MAX)
  if (Number(offset) > TRILLION_OFFSET_MAX) {
    throw new RangeError(`offset 最大 ${TRILLION_OFFSET_MAX}。`)
  }
  const lim = intInRange(limit, 3, 1, TRILLION_API_LIMIT_MAX)
  const sinceDays = Number(days) > 0 ? Number(now) - Number(days) * 86400000 : 0
  const sinceFrom = Number(fromMs) > 0 ? Number(fromMs) : 0
  const since = Math.max(sinceDays, sinceFrom)
  const body = {
    query: String(query ?? ''),
    conversationIds: ids,
    audience: 'owner',
    limit: lim,
    offset: off,
  }
  if (since > 0) body.since = new Date(since).toISOString()
  if (Number(toMs) > 0) body.until = new Date(Number(toMs)).toISOString()
  if (includeUndated === true) body.includeUndated = true
  const roleList = [...new Set((Array.isArray(roles) ? roles : [])
    .map((r) => String(r || '').trim())
    .filter((r) => r === 'user' || r === 'assistant'))]
  if (roleList.length) body.roles = roleList
  return body
}

function refOf(ref) {
  // 契约里 ref 可以是「m00001」这种字符串，也可以是 {start,end} 区间。
  // 字符串区间只有一个点，展开时也按单点发，服务端才认。
  if (typeof ref === 'string') {
    const one = ref.trim()
    return /^m\d{5,}$/.test(one) ? { start: one, end: one } : null
  }
  const start = typeof ref?.start === 'string' ? ref.start : ''
  const end = typeof ref?.end === 'string' ? ref.end : ''
  return start && end ? { start, end } : null
}

function tsOf(item) {
  const occ = item?.occurredAt
  if (occ && Number.isFinite(Number(occ.at))) return Number(occ.at)
  if (occ && Number.isFinite(Number(occ.hi))) return Number(occ.hi)
  if (occ && Number.isFinite(Number(occ.lo))) return Number(occ.lo)
  const seen = item?.seenAt
  if (seen && Number.isFinite(Number(seen.end))) return Number(seen.end)
  if (seen && Number.isFinite(Number(seen.start))) return Number(seen.start)
  return 0
}

/**
 * 把 v1 响应变成 renderArchive 能吃的行。
 * 同一个块被更高层折叠盖住时可能重复出现，按 conversationId + ref 区间去重；
 * 分数高的一条留下。这不是“猜”，是 v1 明确说的。
 */
export function normalizeSearchResponse(json, { offset = 0 } = {}) {
  if (!json || json.v !== 1) throw new Error('trillion 返回的不是 v1 响应。')
  const perConversation = Array.isArray(json.perConversation) ? json.perConversation : []
  const seen = new Set()
  const rows = []
  for (const item of Array.isArray(json.results) ? json.results : []) {
    const ref = refOf(item?.ref)
    const conversationId = String(item?.conversationId || item?.sessionId || '')
    if (!ref || !conversationId) continue
    const key = `${conversationId}\u0000${ref.start}\u0000${ref.end}`
    if (seen.has(key)) {
      const prev = rows.find((r) => r._key === key)
      if (prev && Number(item?.score) > Number(prev.score)) {
        prev.score = Number(item.score)
        prev.excerpt = String(item?.summary || '')
      }
      continue
    }
    seen.add(key)
    const ts = tsOf(item)
    rows.push({
      _key: key,
      id: String(item?.blockId || `${conversationId}:${ref.start}-${ref.end}`),
      blockId: String(item?.blockId || ''),
      sessionId: conversationId,
      ref,
      occurredAt: item?.occurredAt ?? null,
      seenAt: item?.seenAt ?? null,
      roles: Array.isArray(item?.roles) ? item.roles : [],
      score: Number.isFinite(Number(item?.score)) ? Number(item.score) : null,
      excerpt: String(item?.summary || ''),
      text: '',
      ts,
      day: dayKeyOf(ts),
      expandable: item?.expandable === true,
    })
  }
  const hasMore = json.hasMore === true
  const undated = perConversation.reduce((n, p) => n + (Number(p?.undated) || 0), 0)
  const states = Object.fromEntries(perConversation.map((p) => [String(p?.conversationId || ''), String(p?.state || '')]))
  return {
    rows,
    perConversation,
    states,
    hasMore,
    nextOffset: Number.isFinite(Number(json.nextOffset)) ? Number(json.nextOffset) : null,
    indexVersion: String(json.indexVersion || ''),
    indexState: String(json.indexState || ''),
    truncated: json.truncated === true,
    total: Number(offset) + rows.length + (hasMore ? 1 : 0),
    totalKnown: false,
    undated,
    remote: true,
  }
}

export function formatExpandedMessages(messages, missing = [], { ownerLabel = '对方' } = {}) {
  const lines = []
  // trillion 的 expand 文本可能已经带「说话人：」前缀（mock 和真代理都是读原文
  // 时拼的），再按 role 加一次会出现「你：她：…」。只在自己没有前缀时补。
  const known = new Set(['你', '他', '她', '工具', '旁白', ownerLabel].map((x) => String(x)))
  for (const m of Array.isArray(messages) ? messages : []) {
    // 角色标签：assistant 是她；user 是 ownerLabel（trillion 里 user 还混着群友，
    // 开了群聊原文时调用方会传「不是她」，不能一律写成「你」）。（2026-12-09，真 mock 烟测）
    const who = m?.role === 'assistant' ? '她' : m?.role === 'tool' ? '工具' : ownerLabel
    const ref = typeof m?.ref === 'string' ? m.ref : ''
    const raw = String(m?.text || '')
    const prefix = /^([^：\n]{1,20})：/.exec(raw)
    const text = prefix && known.has(prefix[1]) ? raw : `${who}：${raw}`
    lines.push(`${ref ? `[${ref}] ` : ''}${text}`)
  }
  const gaps = (Array.isArray(missing) ? missing : [])
    .map((x) => (x?.start && x?.end ? `${x.start}–${x.end}（${x.reason || '缺'}）` : ''))
    .filter(Boolean)
  if (gaps.length) lines.push(`缺：${gaps.join('、')}`)
  return lines.join('\n')
}
