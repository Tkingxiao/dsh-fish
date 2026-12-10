/**
 * expect.test.mjs —— 约定与留话的「后来」（2026-12-10，用户 m00187）
 *
 * 守六件事：
 *   1. 约定只认已有事实：做到 / 取消 / 过点后仍 open 且提过 = 说不清；
 *      过点但还没提过的那条交给 appointPrompt，这里不抢着说。
 *   2. 留话看 `seen:` 与 `letter:` 两条现成 meta：看到过说看到，
 *      过了一周还没看到才说没看到，没满一周不猜。
 *   3. 状态变化超过两周不翻旧账；一次最多一句，一周最多两次。
 *   4. 状态小账与说过的小账都在投递成功后才写；没递进去就一个字不写。
 *   5. 那句 ≤40 字，不提问、不训人、不替她加动力。
 *   6. 便条条数跟着 wakeNotesOf 一起回，用来记「这一轮摆了几样」。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  EXPECT_LINE_MAX,
  EXPECT_SHOW_MAX,
  EXPECT_WEEK_MAX,
  buildExpectations,
  commitExpectation,
  expectSaidCount,
  expectationLine,
  expectationStep,
  pickExpectation,
  readExpectMarks,
} from '../lib/expect.js'
import { wakeNotesOf, normalizeNote } from '../lib/note.js'
import { dateKey } from '../lib/settings.js'
import { paths } from '../lib/store.js'

const DAY = 86_400_000
const now = Date.UTC(2026, 11, 10, 4, 0, 0)

const iso = (offset = 0) => new Date(now + offset).toISOString()
const day = (days = 0) => dateKey(new Date(now + days * DAY))

function appt(over = {}) {
  return {
    id: 'ap1',
    due: day(-1),
    time: null,
    what: '看牙',
    created: iso(-2 * DAY),
    status: 'open',
    notifiedAt: iso(-3 * 3600_000),
    ...over,
  }
}

function letter(over = {}) {
  const at = iso(-2 * DAY)
  return {
    at,
    events: [
      { type: 'utterance', id: 'ev_letter1', ts: at, text: '留一句话' },
      { type: 'meta', text: `letter:${day(-2)}:ev_letter1`, ts: at },
    ],
    ...over,
  }
}

test('约定：做到、取消、说不清，只认已有事实', () => {
  const done = buildExpectations({
    appointments: [appt({ status: 'done', closedAt: iso(-3600_000) })],
    events: [],
    now,
  })
  assert.equal(done.length, 1)
  assert.equal(done[0].id, 'ap:ap1')
  assert.equal(done[0].state, 'done')
  const doneLine = expectationLine(done[0])
  assert.match(doneLine, /看牙/)
  assert.match(doneLine, /做到了/)

  const cancelled = buildExpectations({
    appointments: [appt({ status: 'cancelled', closedAt: iso(-3600_000) })],
    events: [],
    now,
  })
  assert.equal(cancelled[0].state, 'cancelled')
  assert.match(expectationLine(cancelled[0]), /取消了/)

  const unknown = buildExpectations({ appointments: [appt()], events: [], now })
  assert.equal(unknown[0].state, 'unknown')
  assert.match(expectationLine(unknown[0]), /还不知道算不算数/)
})

test('约定：过点但还没提过的那条，留给 appointPrompt 说', () => {
  const skipped = buildExpectations({
    appointments: [appt({ notifiedAt: null })],
    events: [],
    now,
  })
  assert.equal(skipped.length, 0)

  const future = buildExpectations({
    appointments: [appt({ due: day(1), notifiedAt: null })],
    events: [],
    now,
  })
  assert.equal(future.length, 0)
})

test('留话：看到过说看到，满一周没看到才说没看到', () => {
  const seenAt = iso(-DAY)
  const { events } = letter()
  const list = buildExpectations({
    appointments: [],
    events: [...events, { type: 'meta', text: `seen:${seenAt}`, ts: seenAt }],
    now,
  })
  assert.equal(list.length, 1)
  assert.equal(list[0].state, 'seen')
  assert.equal(list[0].id, 'lt:ev_letter1')
  assert.match(expectationLine(list[0]), /后来看到了/)

  const old = letter({ at: iso(-8 * DAY), events: [
    { type: 'utterance', id: 'ev_letter1', ts: iso(-8 * DAY), text: '留一句话' },
    { type: 'meta', text: `letter:${day(-8)}:ev_letter1`, ts: iso(-8 * DAY) },
  ] })
  const unseen = buildExpectations({ appointments: [], events: old.events, now })
  assert.equal(unseen[0].state, 'unseen')
  assert.match(expectationLine(unseen[0]), /还没看到/)

  const fresh = letter({
    at: iso(-3 * DAY),
    events: [
      { type: 'utterance', id: 'ev_letter1', ts: iso(-3 * DAY), text: '留一句话' },
      { type: 'meta', text: `letter:${day(-3)}:ev_letter1`, ts: iso(-3 * DAY) },
    ],
  })
  assert.equal(buildExpectations({ appointments: [], events: fresh.events, now }).length, 0)
})

test('旧账不翻：状态变化超过两周就不列', () => {
  const old = buildExpectations({
    appointments: [appt({ status: 'done', closedAt: iso(-15 * DAY) })],
    events: [],
    now,
  })
  assert.equal(old.length, 0)
})

test('一周最多两次；同一状态只记一次、不重复说', () => {
  const list = [{ id: 'ap:ap1', kind: 'appointment', state: 'done', at: now, what: '看牙' }]
  const saidTwice = [
    { type: 'meta', text: `expect-said:ap:ap1 ${day(0)}` },
    { type: 'meta', text: `expect-said:ap:ap1 ${day(-1)}` },
  ]
  assert.equal(expectSaidCount(saidTwice, now), EXPECT_WEEK_MAX)
  assert.equal(pickExpectation(list, new Map(), saidTwice, now), null)

  const saidOnce = saidTwice.slice(0, 1)
  assert.equal(expectSaidCount(saidOnce, now), 1)
  assert.equal(pickExpectation(list, new Map(), saidOnce, now), null, '说过的同一条不再说')
  const other = [{ ...list[0], id: 'ap:ap2' }]
  assert.equal(pickExpectation([...list, ...other], new Map(), saidOnce, now)?.id, 'ap:ap2', '没说过的那条还能说')

  // 状态账只记「这个状态发生过」，不负责挡说话；真正挡说话的是 expect-said。
  assert.equal(pickExpectation(list, new Map([['ap:ap1', 'done']]), [], now)?.id, 'ap:ap1')
  assert.equal(pickExpectation(list, new Map(), [{ type: 'meta', text: `expect-said:ap:ap1 ${day(0)}` }], now), null)
  assert.equal(EXPECT_SHOW_MAX, 1)
})

test('状态小账：后来的覆盖先前的', () => {
  const marks = readExpectMarks([
    { type: 'meta', text: 'expect:ap:ap1 done' },
    { type: 'meta', text: 'expect:ap:ap1 cancelled' },
  ])
  assert.equal(marks.get('ap:ap1'), 'cancelled')
})

test('唤醒前先算不落盘；真递进去了才写两笔小账', async () => {
  const root = await mkdtemp(join(tmpdir(), 'fish-expect-'))
  try {
    const step = expectationStep({
      appointments: [appt({ status: 'done', closedAt: iso(-3600_000) })],
      events: [],
      now,
    })
    assert.equal(step.id, 'ap:ap1')
    assert.equal(step.line.includes('做到了'), true)
    assert.deepEqual(step.marks, [{ id: 'ap:ap1', state: 'done' }])

    // 还没投递：事件流里不该有这两笔。
    await assert.rejects(readFile(paths(root).events, 'utf8'))

    await commitExpectation(root, step.marks, step.id, { day: 1, stage: 1, source: 'system' }, now)
    const raw = await readFile(paths(root).events, 'utf8')
    assert.match(raw, /expect:ap:ap1 done/)
    assert.match(raw, /expect-said:ap:ap1 \d{4}-\d{2}-\d{2}/)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('那句不超过 40 字，也不带问号或催促', () => {
  const line = expectationLine({
    kind: 'appointment',
    state: 'done',
    what: '一段特别长的约定内容需要被截断',
  })
  assert.ok(Array.from(line).length <= EXPECT_LINE_MAX)
  assert.ok(!line.includes('？') && !line.includes('?'))

  const unseen = expectationLine({ kind: 'letter', state: 'unseen' })
  assert.match(unseen, /还没看到/)
  assert.ok(!unseen.includes('怎么'))
})

test('状态变化都记下；一次只说一条，没说的下一轮还能说', () => {
  const two = [
    appt({ id: 'a1', what: '看牙', status: 'done', closedAt: iso(-3600_000) }),
    appt({ id: 'a2', what: '取书', status: 'done', closedAt: iso(-7200_000) }),
  ]
  const step = expectationStep({ appointments: two, events: [], now })
  assert.equal(step.marks.length, 2, '状态变化都记下，不因为一次只说一句就丢掉')
  assert.equal(step.id, 'ap:a1')

  const other = step.id === 'ap:a1' ? 'ap:a2' : 'ap:a1'
  const next = expectationStep({
    appointments: two,
    events: [
      { type: 'meta', text: 'expect:ap:a1 done' },
      { type: 'meta', text: 'expect:ap:a2 done' },
      { type: 'meta', text: `expect-said:${step.id} ${day(0)}` },
    ],
    now,
  })
  assert.equal(next.id, other, '没被挑中的那条下一轮还能说')
})

test('一周两次用满时只记状态不说话，下一周还能说', () => {
  const done = appt({ status: 'done', closedAt: iso(-3600_000) })
  const step = expectationStep({
    appointments: [done],
    events: [
      { type: 'meta', text: `expect-said:ap:other ${day(0)}` },
      { type: 'meta', text: `expect-said:ap:other ${day(-1)}` },
    ],
    now,
  })
  assert.equal(step.line, '')
  assert.deepEqual(step.marks, [{ id: 'ap:ap1', state: 'done' }], '状态是事实，先说不上也要记下')

  const nextWeek = expectationStep({
    appointments: [done],
    events: [
      { type: 'meta', text: `expect-said:ap:other ${day(0)}` },
      { type: 'meta', text: `expect-said:ap:other ${day(-1)}` },
      { type: 'meta', text: 'expect:ap:ap1 done' },
    ],
    now: now + 8 * DAY,
  })
  assert.match(nextWeek.line, /做到了/, '下一周节奏放开后还能说')
})

test('便条条数跟着 wakeNotesOf 一起回：一次最多 5 条', () => {
  const notes = Array.from({ length: 7 }, (_, i) => normalizeNote({
    text: `便条${i}`,
    due: day(-1),
    status: 'open',
    created: iso(-2 * DAY),
  }))
  const w = wakeNotesOf(notes, new Date(now), { seen: new Set() })
  assert.equal(w.count, 5)
  assert.ok(w.text)
})
