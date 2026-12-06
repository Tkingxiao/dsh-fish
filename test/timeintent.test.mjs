/**
 * 时间意图的最小回归（2026-12-01，用户 m01680）。
 *
 * 只测两件事：
 *   1. 时间词能不能被认成窗口/方向，并从查询里摘掉；
 *   2. `searchEvents` 拿到窗口/方向后，是否真的先按时间、且不把只中单字的弱候选排第一。
 *
 * 不测「今天上午」在某个固定时区下的绝对时间戳——CI 可能跑在 UTC。
 * 统一用本机本地钟构造事件，断言本地小时/日偏移。
 */

import test from 'node:test'
import assert from 'node:assert/strict'

import { timeIntentOf, cnNumber, DAY_MS } from '../lib/timeintent.js'
import { renderRecall, searchEvents } from '../lib/recall.js'

const NOW = Date.parse('2026-12-01T15:00:00+08:00')

function at(dayOffset, hour) {
  const d = new Date(NOW)
  d.setHours(0, 0, 0, 0)
  d.setDate(d.getDate() + dayOffset)
  d.setHours(hour, 0, 0, 0)
  return d.getTime()
}

function ev(id, ts, text, extra = {}) {
  return { id, ts: new Date(ts).toISOString(), type: 'utterance', text, ...extra }
}

test('今天上午 / 今天下午 是严格窗口，查询词摘干净', () => {
  const morning = timeIntentOf('今天上午', { now: NOW })
  assert.equal(morning.mode, 'window')
  assert.equal(morning.strict, true)
  assert.equal(morning.text, '')
  assert.equal(new Date(morning.from).getHours(), 6)
  assert.equal(new Date(morning.to).getHours(), 12)

  const afternoon = timeIntentOf('今天下午胸口疼', { now: NOW })
  assert.equal(afternoon.text, '胸口疼')
  assert.equal(new Date(afternoon.from).getHours(), 12)
  assert.equal(new Date(afternoon.to).getHours(), 18)
})

test('昨天下午 / 昨晚 按本机日期回拨', () => {
  const y = timeIntentOf('昨天下午', { now: NOW })
  assert.equal(new Date(y.from).getHours(), 12)
  assert.equal(new Date(y.to).getHours(), 18)
  assert.equal(new Date(y.from).getDate(), new Date(at(-1, 12)).getDate())

  const night = timeIntentOf('昨晚', { now: NOW })
  assert.equal(new Date(night.from).getHours(), 18)
  assert.equal(new Date(night.to).getHours(), 0)
  assert.equal(new Date(night.to).getDate(), new Date(at(0, 0)).getDate())
})

test('今早 / 上午 / 下午 单说时段默认今天', () => {
  const early = timeIntentOf('今早', { now: NOW })
  assert.equal(new Date(early.from).getHours(), 5)
  assert.equal(new Date(early.to).getHours(), 9)

  const noon = timeIntentOf('中午', { now: NOW })
  assert.equal(new Date(noon.from).getHours(), 11)
  assert.equal(new Date(noon.to).getHours(), 13)
})

test('上次 / 最近一次 / 最早 只改方向，不丢查询词', () => {
  const last = timeIntentOf('上次说不想熬夜', { now: NOW })
  assert.equal(last.order, 'desc')
  assert.equal(last.text, '说不想熬夜')

  const recentOnce = timeIntentOf('最近一次', { now: NOW })
  assert.equal(recentOnce.order, 'desc')
  assert.equal(recentOnce.text, '')

  const oldest = timeIntentOf('最早说胸口疼', { now: NOW })
  assert.equal(oldest.order, 'asc')
  assert.equal(oldest.text, '说胸口疼')
})

test('几天前 / 三天前 是模糊窗口', () => {
  const few = timeIntentOf('几天前', { now: NOW })
  assert.equal(few.soft, true)
  assert.equal(few.from, NOW - 14 * DAY_MS)
  assert.equal(few.to, NOW - 2 * DAY_MS)

  const three = timeIntentOf('三天前', { now: NOW })
  assert.equal(three.soft, true)
  assert.equal(three.to - three.from, DAY_MS)
  assert.equal(new Date(three.from).getHours(), 0)

  assert.equal(cnNumber('二十三'), 23)
  assert.equal(cnNumber('十二'), 12)
  assert.equal(cnNumber('两'), 2)
})

test('没有时间词就原样返回 null', () => {
  assert.equal(timeIntentOf('胸口疼', { now: NOW }), null)
})

test('最近胸口疼：时间优先于 solid +3', () => {
  const rows = searchEvents([
    ev('old', at(-11, 9), '胸口疼那回，是加班到两点之后。'),
    ev('new', at(-1, 23), '昨天半夜胸口疼，坐起来缓了半小时。'),
  ], '最近胸口疼', { now: NOW, solidIds: ['old'] }).rows
  assert.equal(rows[0].id, 'new')
})

test('上次说不想熬夜：最近那条排第一，不是十月十号那条', () => {
  const rows = searchEvents([
    ev('oct', at(-21, 9), '上次说不想熬夜，是十月十号。'),
    ev('nov', at(-3, 22), '我说过不想再熬夜，但昨晚还是到一点。'),
  ], '上次说不想熬夜', { now: NOW }).rows
  assert.equal(rows[0].id, 'nov')
})

test('最早说胸口疼：弱候选（只中「说」）不能靠更旧抢第一', () => {
  const rows = searchEvents([
    ev('weak', at(-31, 9), '上次说不想熬夜，是十月十号。'),
    ev('old', at(-11, 9), '胸口疼那回，是加班到两点之后。'),
    ev('new', at(-1, 23), '昨天半夜胸口疼，坐起来缓了半小时。'),
  ], '最早说胸口疼', { now: NOW }).rows
  assert.equal(rows[0].id, 'old')
})

test('几天前说的胸口疼：窗口内只剩旧的那条', () => {
  const rows = searchEvents([
    ev('old', at(-11, 9), '胸口疼那回，是加班到两点之后。'),
    ev('new', at(-1, 23), '昨天半夜胸口疼，坐起来缓了半小时。'),
  ], '几天前说的胸口疼', { now: NOW }).rows
  assert.deepEqual(rows.map((r) => r.id), ['old'])
})

test('今天上午胸口疼：窗口外的一条都不给', () => {
  const rows = searchEvents([
    ev('yesterday', at(-1, 10), '昨天上午胸口疼，忍过去了。'),
    ev('today-morning', at(0, 10), '今天上午胸口疼，坐了一会儿。'),
    ev('today-afternoon', at(0, 16), '今天下午胸口疼，喝了热水。'),
  ], '今天上午胸口疼', { now: NOW }).rows
  assert.deepEqual(rows.map((r) => r.id), ['today-morning'])
})

test('今天上午没有就返回空，不拿昨天的充数', () => {
  const rows = searchEvents([
    ev('yesterday', at(-1, 10), '昨天上午胸口疼，忍过去了。'),
  ], '今天上午', { now: NOW }).rows
  assert.equal(rows.length, 0)
})

test('今天下午能单独覆盖下午', () => {
  const rows = searchEvents([
    ev('morning', at(0, 10), '今天上午胸口疼。'),
    ev('afternoon', at(0, 16), '今天下午胸口疼。'),
  ], '今天下午胸口疼', { now: NOW }).rows
  assert.deepEqual(rows.map((r) => r.id), ['afternoon'])
})


test('「前天 吵架」先看那一天，那天没有就退回全账本并说清是哪天的（2026-12-06，用户 m01762）', () => {
  const it = timeIntentOf('前天 吵架', { now: NOW })
  assert.equal(it.mode, 'window', '日子 + 内容词要当窗口，不再退成普通的倒序查询')
  assert.equal(it.soft, true, '那天没有时要允许退回全账本')
  assert.equal(it.text, '吵架', '查询词只剩内容词')
  assert.equal(new Date(it.from).getDate(), 29, '前天是 11-29')

  // 账上「吵架」只有三天前（11-28）说过，前天没有
  const events = [
    ev('a', at(-3, 10), '昨天吵架了，后来和好了'),
    ev('b', at(-1, 9), '今天天气不错'),
  ]
  const r = searchEvents(events, '前天 吵架', { now: NOW })
  assert.ok(r.rows.length > 0, '那天没有，要退回全账本再找一次')
  assert.ok(r.windowMissed, '要记下「那天没命中」这件事')
  assert.equal(r.windowMissed.label, '前天')

  const text = renderRecall(r.rows, { windowMissed: r.windowMissed })
  assert.match(text, /「前天」那天没有/)
  assert.match(text, /11-28/, '回执要写清这些是哪天的')
})
