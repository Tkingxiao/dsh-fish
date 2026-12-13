import test from 'node:test'
import assert from 'node:assert/strict'

import { pickReckon, RECKON_COOLDOWN_DAYS, RECKON_STALE_DAYS } from '../lib/reckon.js'

const DAY = 86_400_000
const NOW = Date.parse('2026-12-13T12:00:00+08:00')
const iso = (ms) => new Date(ms).toISOString()

const OLD = 'ev_OLDOLDOLDOLDOLDOLDOLDOLD'
const NEW = 'ev_NEWNEWNEWNEWNEWNEWNEWNEWNEW'

const oldEvent = (text = '他答应过周末陪我去河边。', days = 100, type = 'utterance') => ({
  id: OLD,
  type,
  text,
  ts: iso(NOW - days * DAY),
})

const belief = (over = {}) => ({
  id: NEW,
  text: '他那天没来，我不该把一句顺口的话当成约定。',
  status: 'active',
  since: iso(NOW - 30 * DAY),
  lastMentionAt: NOW - 30 * DAY,
  verdict: 'refuted',
  refs: [OLD],
  ...over,
})

test('改过口的判断：带出新旧两句原话，说明是推翻还是修正', () => {
  const r = pickReckon({ events: [oldEvent()], model: { beliefs: [belief()] }, now: NOW })
  assert.ok(r)
  assert.equal(r.kind, 'change')
  assert.match(r.text, /「他那天没来/)
  assert.match(r.text, /他答应过周末陪我去河边/)
  assert.match(r.text, /推翻/)
  assert.match(r.text, /100 天前/)
  assert.match(r.text, new RegExp(NEW))
})

test('很久没提的判断：只说写下多久、之后没再提起', () => {
  const b = belief({
    verdict: '',
    refs: [],
    since: iso(NOW - (RECKON_STALE_DAYS + 30) * DAY),
    lastMentionAt: NOW - (RECKON_STALE_DAYS + 10) * DAY,
  })
  const r = pickReckon({ events: [], model: { beliefs: [b] }, now: NOW })
  assert.ok(r)
  assert.equal(r.kind, 'stale')
  assert.match(r.text, /之后没再提起/)
})

test('刚改完不到二十一天：先不摆，免得变成催她复盘', () => {
  const r = pickReckon({
    events: [oldEvent()],
    model: { beliefs: [belief({ since: iso(NOW - 5 * DAY), lastMentionAt: NOW - 5 * DAY })] },
    now: NOW,
  })
  assert.equal(r, null)
})

test('七天内摆过同一条：不再摆', () => {
  const meta = { type: 'meta', text: `reckon:${NEW}:${iso(NOW - 2 * DAY)}`, ts: iso(NOW - 2 * DAY) }
  const r = pickReckon({ events: [oldEvent(), meta], model: { beliefs: [belief()] }, now: NOW })
  assert.equal(r, null)
  assert.equal(RECKON_COOLDOWN_DAYS, 7)
})

test('旧话只指向梦：不摆——梦是画面，不是发生过的事', () => {
  const r = pickReckon({
    events: [oldEvent('我梦见他在河边等我。', 100, 'dream')],
    model: { beliefs: [belief()] },
    now: NOW,
  })
  assert.equal(r, null)
})

test('没有判断：返回 null', () => {
  assert.equal(pickReckon({ events: [], model: { beliefs: [] }, now: NOW }), null)
  assert.equal(pickReckon({ events: [], model: null, now: NOW }), null)
})
