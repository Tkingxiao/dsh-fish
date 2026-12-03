/**
 * anchor.js：为工具使用记录查找同会话中的前置发言。
 * 仅从时间窗内的已有事件提取锚点，不写入事件流；无匹配时返回空串。
 */

import { HER_TYPES } from './schema.js'

/** 往前找多久：一轮里她一句话说完就动手，超过十分钟多半是别的事了。 */
export const ANCHOR_WINDOW_MS = 10 * 60 * 1000
/** 锚点只用来认路，不是复述：一句问话的开头足够。 */
export const ANCHOR_TEXT_MAX = 40

const clip = (text, n) => (text.length > n ? `${text.slice(0, n - 1).replace(/[\uD800-\uDBFF]$/, '')}…` : text)

function tsOf(ev) {
  const n = Date.parse(String(ev?.ts ?? ''))
  return Number.isFinite(n) ? n : 0
}

/**
 * 她这次动手之前，最近说过的、属于她自己的一句话。
 *
 * @param {object[]} events 全量事件
 * @param {string} sessionId 这次调用的会话；没有就不锚（宁可没有来路，也别挂错人）
 * @param {number|string|Date} before 调用发生的时刻
 * @param {{windowMs?:number, max?:number}} [o]
 * @returns {string} 已截断的一句话；找不到是空串
 */
export function anchorOf(events, sessionId, before, o = {}) {
  const sid = String(sessionId ?? '').trim()
  if (!sid) return ''
  const at = before instanceof Date
    ? before.getTime()
    : typeof before === 'number'
      ? before
      : Date.parse(String(before ?? ''))
  if (!Number.isFinite(at)) return ''
  const windowMs = Math.max(0, Number(o.windowMs ?? ANCHOR_WINDOW_MS))
  const max = Math.max(1, Number(o.max ?? ANCHOR_TEXT_MAX))
  const types = new Set(HER_TYPES)
  let best = null
  for (const ev of Array.isArray(events) ? events : []) {
    if (!ev || String(ev.sessionId ?? '') !== sid) continue
    if (!types.has(String(ev.type))) continue
    const ts = tsOf(ev)
    if (!ts || ts > at || at - ts > windowMs) continue
    const text = String(ev.text ?? '').replace(/\s+/g, ' ').trim()
    if (!text) continue
    if (!best || ts > best.ts) best = { ts, text }
  }
  return best ? clip(best.text, max) : ''
}
