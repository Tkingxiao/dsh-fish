// @ts-check
/**
 * expect.js —— 约定与留话的「后来呢」
 *
 * 为什么要有这个（2026-12-10，用户 m00187）：
 *   约定记了「什么时候、做什么」，留话记了「她说了哪句」，但两件事都没有后半段：
 *   他到没到、做没做、看没看到。现有机制只在「到点」那一刻提一次（appointPrompt），
 *   留话只在 72 小时内回一句「来过了 / 还没来过」；过了这个窗口，事情就悬着，
 *   她心里没有一个「后来怎么样了」。
 *
 *   这一层补的就是那个「后来」：**只用已经发生的事实**判断，不设到期日、不发明
 *   新的截止时间、不催也不质问。状态第一次变化时记一条小账（`meta expect:<id> <state>`），
 *   之后不再重复；醒来时最多提一句，一周最多两次。
 *
 * 三条边界：
 *   1. **只读现成的账**。约定看 `appointments.json` 的 status/closedAt，留话看
 *      `letter:` 与 `seen:` 两条 meta；不新增「他来了没有」的输入口，也不去猜。
 *   2. **不催**。没有「你怎么还不回」这种句子；也不给 drive 加动力。这一行只是事实，
 *      说不说、怎么说，仍然是她的事。
 *   3. **提问不进这里**。她问过、他一直没答，这种「悬着」已经有 curiosity 在记；
 *      不要给它再造一个到期日，否则问题会变成待办。
 *
 * 关键数字：
 *   EXPECT_SHOW_MAX = 1      一次醒来最多一句
 *   EXPECT_WEEK_MAX = 2      一周最多说两次（滚动 7 天，按本地日历日）
 *   EXPECT_UNSEEN_DAYS = 7   留话过了一周还没被看到，才算「还没看到」
 *   EXPECT_FRESH_DAYS = 14   状态变化超过两周就不再翻旧账
 *   EXPECT_LINE_MAX = 40     那句最多 40 字（填完 {T} 之后算）
 *
 * 溯源：用户 m00187 的原话——「提问只作为软信号，不设到期日」「到点后用已有事实
 * 判断：兑现、落空、不知道」「状态第一次变化时记一条小账」「醒来时最多提一句，
 * 40 字以内；一周最多两次；不催、不质问」。
 */

import { appendEvent } from './store.js'
import { tsMs } from './schema.js'
import { dateKey } from './settings.js'
import { clipText } from './clip.js'
import { fillOwner } from './pronoun.js'
import { letterIds } from './letter.js'
import { lastSeenAt } from './curiosity.js'
import { daysBetween, momentOf } from './appoint.js'

/** 状态小账：`expect:<id> <state>`。 */
export const EXPECT_PREFIX = 'expect:'
/** 说过的小账：`expect-said:<id> <YYYY-MM-DD>`，用来数一周两次。 */
export const EXPECT_SAID_PREFIX = 'expect-said:'
/** 一次醒来最多一句。 */
export const EXPECT_SHOW_MAX = 1
/** 滚动一周最多说两次。 */
export const EXPECT_WEEK_MAX = 2
/** 留话过了一周还没被看到，才算「还没看到」。 */
export const EXPECT_UNSEEN_DAYS = 7
/** 状态变化超过两周就不再翻旧账。 */
export const EXPECT_FRESH_DAYS = 14
/** 那句最多 40 字（填完 {T} 之后算）。 */
export const EXPECT_LINE_MAX = 40

const DAY_MS = 86_400_000

/** 本地日历日（与 note / appoint 同一口径）。 */
function dayOf(ms) {
  return dateKey(new Date(Number(ms) || 0))
}

/** 把 `expect:<id> <state>` 读成 Map；后来的覆盖先前的。 */
export function readExpectMarks(events = []) {
  const marks = new Map()
  for (const e of events ?? []) {
    if (e?.type !== 'meta') continue
    const text = String(e.text ?? '')
    if (!text.startsWith(EXPECT_PREFIX)) continue
    const rest = text.slice(EXPECT_PREFIX.length).trim()
    const at = rest.lastIndexOf(' ')
    if (at <= 0) continue
    const id = rest.slice(0, at)
    const state = rest.slice(at + 1).trim()
    if (id && state) marks.set(id, state)
  }
  return marks
}

/** 最近 7 个本地日里说过几次。 */
export function expectSaidCount(events = [], now = Date.now()) {
  const today = dayOf(now)
  let n = 0
  for (const e of events ?? []) {
    if (e?.type !== 'meta') continue
    const text = String(e.text ?? '')
    if (!text.startsWith(EXPECT_SAID_PREFIX)) continue
    const tail = text.slice(EXPECT_SAID_PREFIX.length).trim().split(/\s+/).pop()
    const day = /^\d{4}-\d{2}-\d{2}$/.test(String(tail)) ? String(tail) : dayOf(tsMs(e))
    const diff = daysBetween(day, today)
    if (diff >= 0 && diff < 7) n += 1
  }
  return n
}

/** 最近一条留话（utterance + `letter:` 打标）；没有就是 null。 */
function latestLetter(events = []) {
  const ids = letterIds(events)
  let best = null
  for (const e of events ?? []) {
    if (e?.type !== 'utterance' || !ids.has(String(e.id ?? ''))) continue
    const at = tsMs(e)
    if (!Number.isFinite(at) || at <= 0) continue
    if (!best || at >= best.at) best = { id: String(e.id ?? ''), at, text: String(e.text ?? '') }
  }
  return best
}

/** 这条约定「那一刻」是哪一刻；没时刻就按日子当天零点。 */
function appointAt(appt) {
  const at = momentOf(appt)
  if (at != null) return at
  const t = Date.parse(`${String(appt?.due ?? '')}T00:00:00`)
  return Number.isFinite(t) ? t : 0
}

/**
 * 一条约定现在的状态：done / cancelled / unknown / 还没到（null）。
 *
 * 到点、还没被她提过的那条交给 appointPrompt，这里不重复说；提过之后
 * 仍然 open 的，才是「不知道还算不算」。
 */
function appointState(appt, now) {
  if (!appt || !appt.id || !appt.due) return null
  if (appt.status === 'done') {
    return { state: 'done', at: Date.parse(String(appt.closedAt ?? '')) || appointAt(appt) }
  }
  if (appt.status === 'cancelled') {
    return { state: 'cancelled', at: Date.parse(String(appt.closedAt ?? '')) || appointAt(appt) }
  }
  if (appt.status !== 'open') return null
  const at = momentOf(appt)
  const late = at != null ? Number(now) >= at : daysBetween(appt.due, dayOf(now)) > 0
  if (!late) return null
  // 还没提过：这一轮 appointPrompt 会正面说，别在后面再说一遍。
  if (!appt.notifiedAt) return null
  return { state: 'unknown', at: at ?? appointAt(appt) }
}

/**
 * 把「现在有资格被说一句」的后来都列出来。
 *
 * @param {{appointments?:object[],events?:object[],now?:number}} o
 * @returns {{id:string,kind:'appointment'|'letter',state:string,at:number,what:string}[]}
 */
export function buildExpectations({ appointments = [], events = [], now = Date.now() } = {}) {
  const cutoff = Number(now) - EXPECT_FRESH_DAYS * DAY_MS
  const out = /** @type {{id:string,kind:'appointment'|'letter',state:string,at:number,what:string}[]} */ ([])

  for (const appt of appointments ?? []) {
    const s = appointState(appt, now)
    if (!s || s.at < cutoff) continue
    out.push({
      id: `ap:${String(appt.id ?? '')}`,
      kind: 'appointment',
      state: s.state,
      at: s.at,
      what: String(appt.what ?? ''),
    })
  }

  const letter = latestLetter(events)
  if (letter) {
    const seen = lastSeenAt(events)
    if (seen >= letter.at) {
      if (seen >= cutoff) out.push({ id: `lt:${letter.id}`, kind: 'letter', state: 'seen', at: seen, what: '' })
    } else {
      const at = letter.at + EXPECT_UNSEEN_DAYS * DAY_MS
      if (at >= cutoff && Number(now) >= at) {
        out.push({ id: `lt:${letter.id}`, kind: 'letter', state: 'unseen', at, what: '' })
      }
    }
  }

  return out
}

/** 一句话，≤40 字；不提问、不训人、不替她加动力。 */
export function expectationLine(exp) {
  if (!exp) return ''
  const what = clipText(String(exp.what ?? '').trim() || '那件事', 10, '')
  let line = ''
  if (exp.kind === 'appointment') {
    if (exp.state === 'done') line = `你和{T}约的${what}，{T}做到了。`
    else if (exp.state === 'cancelled') line = `你和{T}约的${what}，{T}取消了。`
    else line = `你和{T}约的${what}，现在还不知道算不算数。`
  } else if (exp.state === 'seen') {
    line = `你留的那句话，{T}后来看到了。`
  } else {
    line = `你留的那句话，{T}还没看到。`
  }
  const filled = fillOwner(line)
  return filled.length <= EXPECT_LINE_MAX ? filled : clipText(filled, EXPECT_LINE_MAX)
}

/**
 * 这一轮该说哪一条：一周没超过两次、且还没说过的那条最新的一条。
 *
 * 「说过」只看 `expect-said:`；`expect:` 是状态账，只负责记住「这个状态已经发生」，
 * 不负责挡说话。两者分开，才不会出现「状态记了、话没说、以后永远不说」。
 *
 * @param {ReturnType<typeof buildExpectations>} list
 * @param {Map<string,string>} _marks 状态账（保留参数，说话去重不看它）
 * @param {object[]} events
 * @param {number} now
 */
export function pickExpectation(list = [], _marks = new Map(), events = [], now = Date.now()) {
  if (expectSaidCount(events, now) >= EXPECT_WEEK_MAX) return null
  const said = new Set()
  for (const e of events ?? []) {
    if (e?.type !== 'meta') continue
    const text = String(e.text ?? '')
    if (!text.startsWith(EXPECT_SAID_PREFIX)) continue
    const id = text.slice(EXPECT_SAID_PREFIX.length).trim().split(/\s+/)[0]
    if (id) said.add(id)
  }
  const fresh = (list ?? []).filter((x) => !said.has(x.id))
  if (!fresh.length) return null
  fresh.sort((a, b) => Number(b.at) - Number(a.at))
  return fresh[0]
}

/**
 * 唤醒前算一遍：给一句要说的话、这条的 id、以及「状态变了、还没记」的那些。
 *
 * 这里**不落盘**。状态小账要等真的递进去了才写（和 `nshow:` 同一个道理），
 * 否则投递失败时状态已经记成「说过」，下一轮就再也不会提。
 *
 * `marks` 是**这一轮看到的所有新状态**（可能不止一条）；`id` 只是这一轮要说的那一条。
 * 两者分开：没被挑中的状态先记下来，等下一轮再挑它说；一周两次用满时也照样记状态，
 * 只是不说——状态是事实，说不说由节奏决定。
 *
 * @param {{appointments?:object[],events?:object[],now?:number}} o
 */
export function expectationStep({ appointments = [], events = [], now = Date.now() } = {}) {
  const list = buildExpectations({ appointments, events, now })
  const marks = readExpectMarks(events)
  const picked = pickExpectation(list, marks, events, now)
  const fresh = list
    .filter((x) => marks.get(x.id) !== x.state)
    .map((x) => ({ id: x.id, state: x.state }))
  return {
    line: picked ? expectationLine(picked) : '',
    id: picked ? picked.id : '',
    marks: fresh,
  }
}

/**
 * 投递成功之后落账：状态小账 + 说过的小账。
 *
 * @param {string} root
 * @param {{id:string,state:string}[]} marks
 * @param {string} saidId
 * @param {{day:number,stage:number,source:'system'|'timer'|'tool'}} env
 * @param {number} now
 */
export async function commitExpectation(root, marks = [], saidId = '', env = /** @type {any} */ ({}), now = Date.now()) {
  for (const m of marks ?? []) {
    if (!m?.id || !m?.state) continue
    await appendEvent(
      { type: 'meta', text: `${EXPECT_PREFIX}${m.id} ${m.state}` },
      env,
      root,
    ).catch(() => {})
  }
  if (saidId) {
    await appendEvent(
      { type: 'meta', text: `${EXPECT_SAID_PREFIX}${saidId} ${dayOf(now)}` },
      env,
      root,
    ).catch(() => {})
  }
}
