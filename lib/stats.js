// @ts-check
/**
 * stats.js —— 内部观测用的几个数（2026-12-13，WASP 报告）
 *
 * 只回答「这阵子她醒了多少次、醒完有没有真的动、判断换了几次」，
 * 不评分、不排序、不进提示词。数都从事件流现算，不另建存储。
 *
 * 口径：
 *   · 醒：`meta wake:<日期> <模板|table|think>`，一条算一次；
 *     其中模板是 `table` / `think` 的算「空醒」（这一轮没派任务）。
 *   · 落地：一次醒之后 24 小时内有 her utterance，或 `did:` / `doing:` / `use:` 记账。
 *   · 判断：新增 = 她的 utterance（不含 selfmod/uncommitted）；改口 = revise；
 *     其中 verdict=refuted 算推翻，其余算修正。
 *   · 兴趣门：`meta interest-turn:`；之后 24 小时内有动作算「门后落地」。
 */

import { tsMs } from './schema.js'

const DAY = 86_400_000
const LAND_MS = DAY

function within(ev, from, to) {
  const t = tsMs(ev)
  return Number.isFinite(t) && t >= from && t <= to
}

function isWake(ev) {
  return ev?.type === 'meta' && String(ev?.text ?? '').startsWith('wake:')
}

function wakeKind(ev) {
  const head = String(ev?.text ?? '').slice('wake:'.length).trim()
  const parts = head.split(/\s+/)
  return parts[1] ?? ''
}

function isLanding(ev) {
  if (!ev) return false
  if (ev.type === 'utterance') {
    const flags = Array.isArray(ev.flags) ? ev.flags : []
    return !flags.includes('selfmod') && !flags.includes('uncommitted')
  }
  if (ev.type !== 'meta') return false
  return /^(did|doing|use):/.test(String(ev.text ?? ''))
}

/**
 * @param {object[]} events
 * @param {{now?:number, days?:number}} [opts]
 */
export function statsOf(events = [], { now = Date.now(), days = 7 } = {}) {
  const at0 = Number(now)
  const span = Math.max(1, Number(days) || 7)
  const from = at0 - span * DAY
  const list = (events ?? []).filter((e) => within(e, from, at0)).sort((a, b) => tsMs(a) - tsMs(b))

  const wakes = list.filter(isWake)
  const freeWakes = wakes.filter((e) => ['table', 'think'].includes(wakeKind(e)))
  let landed = 0
  for (const w of wakes) {
    const t = tsMs(w)
    if (list.some((e) => tsMs(e) > t && tsMs(e) <= t + LAND_MS && isLanding(e))) landed++
  }

  const newJudgments = list.filter((e) => e?.type === 'utterance' && isLanding(e)).length
  const revisions = list.filter((e) => e?.type === 'revise')
  const refuted = revisions.filter((e) => e?.verdict === 'refuted').length
  const refined = revisions.length - refuted

  const interestTurns = list.filter((e) => e?.type === 'meta' && String(e.text ?? '').startsWith('interest-turn:'))
  let interestLanded = 0
  for (const it of interestTurns) {
    const t = tsMs(it)
    if (list.some((e) => tsMs(e) > t && tsMs(e) <= t + LAND_MS && isLanding(e))) interestLanded++
  }

  const pct = (n, d) => (d > 0 ? Math.round((n / d) * 1000) / 10 : 0)
  return {
    days: span,
    wakes: wakes.length,
    freeWakes: freeWakes.length,
    emptyRate: pct(freeWakes.length, wakes.length),
    landed,
    landingRate: pct(landed, wakes.length),
    freeLanded: freeWakes.length
      ? freeWakes.filter((w) => {
          const t = tsMs(w)
          return list.some((e) => tsMs(e) > t && tsMs(e) <= t + LAND_MS && isLanding(e))
        }).length
      : 0,
    judgments: { added: newJudgments, revised: revisions.length, refined, refuted },
    interestTurns: interestTurns.length,
    interestLanded,
  }
}
