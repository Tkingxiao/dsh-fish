/**
 * pin.js —— 「锚」的共用口径（1.2.1，2026-12-06，用户 m06720）
 *
 * 为什么单独一个文件：
 *   `pin` 不是新的记忆层，也不是新的工具入口；它只是给已有的判断加一个
 *   「我认下这条，并且以后要回来看」的标记。写入口仍然只有 `growth_commit`，
 *   读出口仍然只有 `her_soul mode:'anchor'`。
 *
 * 为什么上限放在数据层：
 *   锚的价值在取舍，不在数量。允许无限加，最后会变成第二套 beliefs；
 *   满了自动淘汰旧的，又等于替她做取舍。所以第 21 条直接拒绝，让她自己先撤一条。
 */

/** 锚的硬上限。满了拒绝，不自动淘汰、不折叠、不隐藏。 */
export const ANCHOR_MAX = 20

/**
 * 只接受 `YYYY-MM-DD`，而且必须是真实存在的日期。
 * 空值返回 ''（没写重看时间）；格式不对返回 null（调用方必须拒绝）。
 * @param {unknown} raw
 * @returns {string | null}
 */
export function normalizeReviewAt(raw) {
  const s = String(raw ?? '').trim()
  if (!s) return ''
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) return null
  const ms = Date.parse(`${s}T00:00:00Z`)
  if (!Number.isFinite(ms)) return null
  return new Date(ms).toISOString().slice(0, 10) === s ? s : null
}

/**
 * 当前还站着的锚（按 id 去重）。被推翻/改写成旧说法的行不算——
 * 锚是「我现在还认」的东西，不是「我曾经认过」的收据。
 * @param {any} model
 * @returns {Array<any>}
 */
export function pinnedBeliefs(model = {}) {
  const all = Array.isArray(model?.beliefsHistory) && model.beliefsHistory.length
    ? model.beliefsHistory
    : (Array.isArray(model?.beliefs) ? model.beliefs : [])
  const seen = new Set()
  const out = []
  for (const b of all) {
    const id = String(b?.id ?? '')
    if (!id || seen.has(id)) continue
    seen.add(id)
    if (b?.pin !== true) continue
    if (b?.status && b.status !== 'active') continue
    out.push(b)
  }
  return out
}

/** 当前锚数。 */
export function countAnchors(model = {}) {
  return pinnedBeliefs(model).length
}

/**
 * 一条锚的「依据」短号。锚必须有具体事件可指，所以这里只取 refs 里
 * 看起来像事件 id 的前两条；没有就返回空串（老数据/坏数据不编）。
 * @param {any} item
 */
export function anchorRefsOf(item = {}) {
  const refs = Array.isArray(item.refs) ? item.refs : Array.isArray(item.members) ? item.members : []
  return refs.filter((x) => /^ev_[0-9A-Z]{26}$/.test(String(x))).slice(0, 2)
}
