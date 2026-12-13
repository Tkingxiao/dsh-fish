import test from 'node:test'
import assert from 'node:assert/strict'

import { statsOf } from '../lib/stats.js'

const DAY = 86_400_000
const NOW = Date.parse('2026-12-13T12:00:00+08:00')
const iso = (ms) => new Date(ms).toISOString()
const ev = (type, text, at) => ({ type, text, ts: iso(at) })

test('观测口径：空醒、醒后落地、判断与兴趣门', () => {
  const events = [
    ev('meta', 'wake:2026-12-13 table', NOW - 10 * 3600_000),
    ev('utterance', '我去把窗台擦一下。', NOW - 9 * 3600_000),
    ev('meta', 'wake:2026-12-13 dream_note', NOW - 5 * 3600_000),
    ev('revise', '我改主意了：那不算约定。', NOW - 2 * DAY),
    ev('meta', 'interest-turn:2026-12-10:1', NOW - 3 * DAY),
    ev('meta', 'did:produce:clean:ok:窗台', NOW - 3 * DAY + 3600_000),
  ]
  events[3].verdict = 'refuted'
  const s = statsOf(events, { now: NOW, days: 7 })
  assert.equal(s.wakes, 2)
  assert.equal(s.freeWakes, 1)
  assert.equal(s.emptyRate, 50)
  assert.equal(s.landed, 1)
  assert.equal(s.landingRate, 50)
  assert.equal(s.freeLanded, 1)
  assert.equal(s.judgments.added, 1)
  assert.equal(s.judgments.revised, 1)
  assert.equal(s.judgments.refuted, 1)
  assert.equal(s.interestTurns, 1)
  assert.equal(s.interestLanded, 1)
})

test('窗口外的醒不算；没有醒时不除零', () => {
  const events = [ev('meta', 'wake:2026-12-01 table', NOW - 30 * DAY)]
  const s = statsOf(events, { now: NOW, days: 7 })
  assert.equal(s.wakes, 0)
  assert.equal(s.emptyRate, 0)
  assert.equal(s.landingRate, 0)
})
