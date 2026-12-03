/**
 * claim.test.mjs —— 「我做过 X」的观察版（issue #190，2026-12-01）
 *
 * 守这几件事：
 *   1. 只认「我 + 动手动词 + 完成体 + 宾语」两种说法（`X 是我 V 的` / `我 V 了/过 X`）；
 *   2. 否定、假设、转述、意愿、空宾语、看见类动词，一条都不判；
 *   3. 动过手（use: / works / file: / letter: / diary:）→ backed，不记；
 *      只有看过读过（watched: / looked: / browse: / mat: / voice / heard）→ borrowed；
 *      两边都没有 → unbacked；
 *   4. 落盘只写一条 meta（带 refs），一天最多两条、同一件 7 天内只记一次；
 *   5. 观察不碰她的话：utterance 原样、不进 beliefs（这里只验事件流里没有别的类型）。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  CLAIM_DAY_MAX,
  claimsIn,
  classifyClaims,
  evidenceOf,
  observeClaims,
  scoreOf,
  verdictFor,
} from '../lib/didclaim.js'
import { appendEvent, readEvents } from '../lib/store.js'
import { makeWork } from '../lib/works.js'
import { searchEvents } from '../lib/recall.js'

const NOW = new Date(2026, 11, 1, 22, 0, 0).getTime()
const DAY = 86_400_000

async function withRoot(fn) {
  const root = await mkdtemp(join(tmpdir(), 'dsh-fish-claim-'))
  try {
    return await fn(root)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

/** 记一条 watched/looked 这类「看过」的账。 */
async function seedRead(root, title, { day = '2026-11-27' } = {}) {
  await appendEvent(
    { type: 'meta', text: `watched:${day} BV1xx411c7mD {"title":"${title}"}` },
    { day, source: 'system' },
    root,
  )
}

test('抽句：两种说法都认，宾语跟着动词走', () => {
  const got = claimsIn('扇子剑刀是我折的。我抄过刀谱。')
  assert.deepEqual(got.map((c) => c.object), ['扇子剑刀', '刀谱'])
  assert.equal(got[0].verb, '折')
  assert.equal(got[1].verb, '抄')
  assert.equal(got[0].sentence, '扇子剑刀是我折的')
})

test('不判的写法：否定、假设、转述、意愿、空宾语、看见类', () => {
  const cases = [
    '我没折过扇子',
    '我还没做那把剑',
    '要是折不好呢',
    '如果我也做一页',
    '听说有人折过纸剑',
    '他说我写过',
    '我想折一把会飞的剑',
    '我打算画一页',
    '我有件事要说出口',
    '我听见了那首《湖心亭》',
    '我看过那条视频',
    '抄的时候手会慢下来',
    '「我折过剑」是他说的',
  ]
  for (const text of cases) assert.equal(claimsIn(text).length, 0, text)
})

test('不判倒装与把字句（观察版已知边界，不假装覆盖）', () => {
  assert.equal(claimsIn('我把那个折了').length, 0)
  assert.equal(claimsIn('扇子我折过了').length, 0)
})

test('取证：动过手与看过读过分成两摞', () => {
  const ev = evidenceOf({
    events: [
      { type: 'meta', text: 'use:her_make ok 留了一件《面包剑，九格》' },
      { type: 'meta', text: 'watched:2026-11-27 BV1 {"title":"红蝶折扇"}' },
      { type: 'meta', text: 'mat:bili:BV2 {"title":"真菰日轮刀教程"}' },
      { type: 'heard', text: '他说他折过纸剑' },
      { type: 'utterance', text: '我折了剑' },
    ],
    works: [{ title: '面包剑，九格', intent: '只把看见的记下来' }],
  })
  assert.ok(ev.did.some((t) => t.includes('面包剑，九格')))
  assert.ok(ev.did.some((t) => t.startsWith('her_make')))
  assert.ok(ev.read.some((t) => t.includes('红蝶折扇')))
  assert.ok(ev.read.some((t) => t.includes('真菰日轮刀教程')))
  assert.ok(ev.read.some((t) => t.includes('纸剑')))
  assert.ok(!ev.did.some((t) => t.includes('纸剑')), '他说的话不是她做的事')
})

test('判定：只有看过 → borrowed；动过手 → backed；都没有 → unbacked', () => {
  const read = [{ type: 'meta', text: 'watched:2026-11-27 {"title":"红蝶折扇"}' }, { type: 'meta', text: 'watched:2026-11-27 {"title":"真菰日轮刀教程"}' }]
  const works = [{ title: '面包剑，九格', intent: '只把看见的记下来' }]
  const one = (text) => classifyClaims({ text, events: read, works })[0]

  assert.equal(one('扇子剑刀是我折的').state, 'borrowed', '只有看过的两条，是「看过」不是「做过」')
  assert.equal(one('面包剑是我做的').state, 'backed', '作品表里真有「面包剑」，就不再是问题')
  assert.equal(one('我一共排了九帧').state, 'unbacked')
  assert.equal(verdictFor({ object: '' }), 'unbacked')
})

test('打分：跨两条证据的合成词能命中，单字撞上不会', () => {
  const corpus = '红蝶折扇\n真菰日轮刀教程'
  const s = scoreOf('扇子剑刀', corpus)
  assert.equal(s.hits, 2)
  assert.equal(s.ratio, 0.5)
  assert.ok(s.total >= 3 && s.hits >= 2, '靠「实字≥3 且命中≥2」这一条过门槛')
  assert.equal(scoreOf('视频', corpus).ratio, 0, '两个字都对不上')
  assert.equal(scoreOf('扇子', corpus).ratio, 0.5, '两个字只中一个（扇），不判')
})

test('落盘：只写一条 meta，带 refs，原话不动', async () => {
  await withRoot(async (root) => {
    await seedRead(root, '红蝶折扇')
    await seedRead(root, '真菰日轮刀教程')
    const before = await appendEvent(
      { type: 'utterance', text: '扇子剑刀是我折的', flags: ['uncommitted'] },
      { day: '2026-12-01', source: 'system' },
      root,
    )
    const r = await observeClaims({ root, text: '扇子剑刀是我折的', refs: [before.id], day: '2026-12-01', now: NOW })
    assert.equal(r.found, 1)
    assert.equal(r.wrote, 1)
    assert.deepEqual(r.states, ['borrowed'])

    const { events } = await readEvents(root)
    const claim = events.filter((e) => e.type === 'meta' && String(e.text).startsWith('claim:'))
    assert.equal(claim.length, 1)
    assert.equal(claim[0].text, 'claim:2026-12-01 borrowed 折 扇子剑刀')
    assert.deepEqual(claim[0].refs, [before.id], '指回那句原话，以后要摆出来才有得指')
    const said = events.filter((e) => e.type === 'utterance')
    assert.equal(said.length, 1, '她的话一条不多一条不少')
    assert.equal(said[0].text, '扇子剑刀是我折的')
    assert.ok(!events.some((e) => e.type === 'belief'), '观察不进判断')
  })
})

test('落盘：账上对得上的一句不记', async () => {
  await withRoot(async (root) => {
    await makeWork(root, { title: '面包剑，九格', text: '九帧排成一页。', intent: '只把看见的记下来', now: NOW })
    const r = await observeClaims({ root, text: '面包剑是我做的', day: '2026-12-01', now: NOW })
    assert.equal(r.found, 1)
    assert.equal(r.wrote, 0)
    const { events } = await readEvents(root)
    assert.ok(!events.some((e) => e.type === 'meta' && String(e.text).startsWith('claim:')), '对得上就什么都不写')
  })
})

test('落盘：一天最多两条，同一件 7 天内只记一次', async () => {
  await withRoot(async (root) => {
    const day = '2026-12-01'
    await observeClaims({ root, text: '我刻了一枚印章。我抄了刀谱。我捏了个泥人。', day, now: NOW })
    const { events } = await readEvents(root)
    const claims = events.filter((e) => e.type === 'meta' && String(e.text).startsWith('claim:'))
    assert.equal(claims.length, CLAIM_DAY_MAX, '一天最多两条')

    // 同一件 7 天内不再记；过了 7 天可以再记（同一件事真的还在被反复说起）。
    const again = await observeClaims({ root, text: '我刻了一枚印章', day, now: NOW + DAY })
    assert.equal(again.found, 1)
    assert.equal(again.wrote, 0, '同一件刚记过')

    const later = await observeClaims({ root, text: '我刻了一枚印章', day: '2026-12-09', now: NOW + 8 * DAY })
    assert.equal(later.wrote, 1, '过了 7 天，同一件可以再记一次')
    const all = (await readEvents(root)).events.filter((e) => e.type === 'meta' && String(e.text).startsWith('claim:'))
    assert.ok(all.length >= 2)
  })
})

test('坏账只当空：没有事件流、没有作品表也不抛', async () => {
  await withRoot(async (root) => {
    const r = await observeClaims({ root, text: '我折了一把纸剑', day: '2026-12-01', now: NOW })
    assert.equal(r.found, 1)
    assert.equal(r.wrote, 1)
  })
})

test('取证：did: 账按类别分流——真产出算做过，看过算看过，读自己不算', () => {
  const events = [
    { type: 'meta', text: 'did:produce:her_make:ok:her_make:面包剑' },
    { type: 'meta', text: 'did:consume:bili_watch:ok:bili_watch:红蝶折扇' },
    { type: 'meta', text: 'did:self:her_recall:ok:her_recall:旧账' },
    // 试过没成不算做成：fail 的行一条都不进。
    { type: 'meta', text: 'did:produce:her_make:fail:her_make:纸剑' },
  ]
  const ev = evidenceOf({ events })
  assert.ok(ev.did.some((t) => t.includes('面包剑')))
  assert.ok(!ev.did.some((t) => t.includes('红蝶折扇')), '看视频不是动手')
  assert.ok(ev.read.some((t) => t.includes('红蝶折扇')), '消耗类进「看过」这一摞')
  assert.ok(!ev.read.some((t) => t.includes('旧账')) && !ev.did.some((t) => t.includes('旧账')), 'self 什么都不算')
  assert.ok(!ev.did.some((t) => t.includes('纸剑')), '失败的那笔不算')

  const one = (text) => classifyClaims({ text, events })[0]
  assert.equal(one('面包剑是我做的').state, 'backed')
  assert.equal(one('红蝶折扇是我抄的').state, 'borrowed')
  assert.equal(one('纸剑是我折的').state, 'unbacked')
})

test('她自己把话收回去：同一件补一条 disputed，只认说得出名字的', async () => {
  await withRoot(async (root) => {
    await seedRead(root, '红蝶折扇')
    await observeClaims({ root, text: '扇子剑刀是我折的', day: '2026-12-01', now: NOW })
    const r = await observeClaims({ root, text: '那个扇子剑刀我没折过。', day: '2026-12-02', now: NOW + DAY })
    assert.equal(r.disputed, 1)
    const lines = (await readEvents(root)).events.filter((e) => e.type === 'meta' && String(e.text).startsWith('claim:'))
    assert.ok(
      lines.some((e) => e.text === 'claim:2026-12-02 disputed 折 扇子剑刀'),
      '收回去的那条按同一件记下来，以后算误报样本',
    )
    // 同一件收过一次就够了；「那个我没做过」这种说不出名字的不认。
    assert.equal((await observeClaims({ root, text: '扇子剑刀我没折过。', day: '2026-12-03', now: NOW + 2 * DAY })).disputed, 0)
    assert.equal((await observeClaims({ root, text: '那个我没做过。', day: '2026-12-03', now: NOW + 2 * DAY })).disputed, 0)
  })
})

test('这条账不进她的检索：claim 行永远翻不到（回归，2026-12-03）', () => {
  const events = [
    { id: 'u1', type: 'utterance', text: '我折了扇子', ts: '2026-12-01T10:00:00+08:00' },
    { id: 'c1', type: 'meta', text: 'claim:2026-12-01 borrowed 折 扇子', ts: '2026-12-01T10:00:01+08:00' },
  ]
  const got = searchEvents(events, '扇子')
  assert.ok(got.rows.some((r) => r.id === 'u1'), '她自己的话照常翻得到')
  assert.ok(!got.rows.some((r) => r.id === 'c1'), 'claim 是 meta，不在她的放行表里')
  const all = searchEvents(events, '')
  assert.ok(!all.rows.some((r) => r.id === 'c1'), '按时间翻也不带出来')
})
