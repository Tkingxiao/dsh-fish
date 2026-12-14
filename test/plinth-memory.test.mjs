/**
 * plinth-memory.test.mjs —— 结构化工具输出契约（output.value.items）、14 天超期便条自动静默（dormant）与改期溯源校验（supersededBy）、
 * 证伪演化链（changed.supersededBy）、共用会话群聊轮 Fail-Closed 闸门（T1）、主人称呼 slotName 与中性兜底（T2），
 * 以及 her_archive 跨段聚合（count / by_day / timeline）与 4,000 帧内存线性扫描基准单测。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import { mkdtemp, rm, mkdir, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'

import {
  readNotes,
  writeNotes,
  normalizeNote,
  noteRef,
  nudgeSeen,
  nudgeCounts,
  isNoteDormant,
  wakeNotesOf,
  logProgress,
  closeNote,
  dropNote,
  listNotes,
  registerNote,
} from '../lib/note.js'
import { registerRecall, searchOps } from '../lib/recall.js'
import { registerHerPeople } from '../lib/herpeople.js'
import { registerHerStance, buildStances } from '../lib/stance.js'
import { deriveSelf } from '../lib/derive.js'
import { peopleOf } from '../lib/people.js'
import { noteScene } from '../lib/shared.js'
import {
  appendFrame,
  aggregateFrames,
  archiveReadScope,
  disposeArchive,
  framePath,
  loadIndex,
  rebuildIndex,
  registerArchive,
  releaseArchiveWriter,
  renderArchive,
  searchFrames,
} from '../lib/archive.js'
import { buildAggregateRequest, renderRemoteAggregate } from '../lib/trillion-history.js'

async function withRoot(fn) {
  const root = await mkdtemp(join(tmpdir(), 'dsh-fish-plinth-'))
  try {
    await mkdir(join(root, 'home'), { recursive: true })
    return await fn(root)
  } finally {
    disposeArchive()
    releaseArchiveWriter(root)
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }
}

async function withServer(handler, fn) {
  const server = http.createServer(handler)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  try {
    return await fn(`http://127.0.0.1:${port}`)
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
}

function fakeCtx() {
  const map = new Map()
  return {
    tools: {
      register: (t) => {
        map.set(t.name, t)
        return { dispose() { map.delete(t.name) } }
      },
    },
    get: (name) => map.get(name),
  }
}

const localAt = (day, hour = 12) => {
  const [y, m, d] = day.split('-').map(Number)
  return new Date(y, m - 1, d, hour).toISOString()
}

test('便条 14 天静默搁置（dormant）与改约溯源（supersededBy）：提满两次后不再轮番催，update/log 唤醒，list(dormant) 可查', async () => {
  await withRoot(async (root) => {
    const n1 = normalizeNote({ id: 'note-1700000000001-a1b2c3', text: '去书架底层找那本老地图册', created: localAt('2026-11-01') })
    const n2 = normalizeNote({ id: 'note-1700000000002-d4e5f6', text: '把周六的看展改到下周五', due: '2026-11-28', created: localAt('2026-11-18') })
    const nOld = normalizeNote({ id: 'note-1700000000000-001122', text: '周六去看展', due: '2026-11-21', created: localAt('2026-11-15') })
    await writeNotes(root, [n1, n2, nOld])

    // 1. 没提满 2 次时，哪怕过了 14 天，wakeNotesOf 与 listNotes(dormant) 口径一致都不算静置
    const checkDate = new Date(2026, 10, 23, 12)
    await writeFile(join(root, 'events.jsonl'), `${JSON.stringify({ id: 'ev_nshow1', type: 'meta', text: `nshow:${n1.id} 2026-11-08` })}\n`, 'utf8')
    const beforeTwoNudges = await listNotes(root, { filter: 'dormant', now: checkDate })
    assert.equal(beforeTwoNudges.items.length, 0, '只提过 1 次时不进入 dormant')

    // 已经被醒来提过 2 个不同的日子（11-08 与 11-15），且到 11-23 仍未动过 -> 进入 dormant，醒来不再催
    const events = [
      { id: 'ev_nshow1', type: 'meta', text: `nshow:${n1.id} 2026-11-08` },
      { id: 'ev_nshow2', type: 'meta', text: `nshow:${n1.id} 2026-11-15` },
    ]
    await writeFile(join(root, 'events.jsonl'), events.map((e) => JSON.stringify(e)).join('\n') + '\n', 'utf8')
    const seen = nudgeSeen(events)
    const counts = nudgeCounts(events)
    assert.equal(counts.get(n1.id), 2)
    assert.equal(isNoteDormant(n1, checkDate, { seen, counts }), true)

    const wakeQuiet = wakeNotesOf([n1], checkDate, { seen, counts })
    assert.equal(wakeQuiet.text, '', '超期且已提醒过两次的没日子便条自动退居幕后')
    assert.equal(wakeQuiet.nudgeId, '')

    // 2. list(filter: 'dormant') 与醒来共用同一套 2 次提醒标准，翻出这张搁着的便条并带结构化 items
    const dormantList = await listNotes(root, { filter: 'dormant', now: checkDate })
    assert.equal(dormantList.ok, true)
    assert.ok(dormantList.items.some((it) => it.id === n1.id && it.dormant === true))

    // 3. 她往这张便条记了一笔进展（logProgress）后，立刻从静默状态苏醒
    await logProgress(root, { id: n1.id, progress: '问到了在二楼箱子里' })
    const refreshed = (await readNotes(root)).find((x) => x.id === n1.id)
    assert.equal(isNoteDormant(refreshed, new Date(), { seen, counts }), false)

    // 4. 改约溯源 supersededBy：关掉或放下旧便条时指向新便条 #d4e5f6
    const closed = await closeNote(root, { id: nOld.id, note: '改期了', supersededBy: noteRef(n2) })
    assert.equal(closed.ok, true)
    const allList = await listNotes(root, { filter: 'done' })
    assert.match(allList.text, new RegExp(`改约至 ${noteRef(n2)}`))
    assert.equal(allList.items[0].supersededBy, n2.id)

    const nDrop = normalizeNote({ id: 'note-1700000000003-778899', text: '旧计划草稿', created: localAt('2026-11-10') })
    await writeNotes(root, [...(await readNotes(root)), nDrop])
    await dropNote(root, { id: nDrop.id, reason: '合并进新单子', supersededBy: noteRef(n2) })
    const dropList = await listNotes(root, { filter: 'dropped' })
    assert.match(dropList.text, new RegExp(`改约至 ${noteRef(n2)}`))
  })
})

test('S8 supersededBy 校验：closeNote 与 dropNote 均拒绝不存在目标、自指及两跳/三跳成环', async () => {
  await withRoot(async (root) => {
    const a = normalizeNote({ id: 'note-1700000000101-aaaa11', text: '第一次约看展', created: localAt('2026-11-01') })
    const b = normalizeNote({ id: 'note-1700000000102-bbbb22', text: '第二次改期看展', created: localAt('2026-11-05') })
    const c = normalizeNote({ id: 'note-1700000000103-cccc33', text: '第三次改期看展', created: localAt('2026-11-10') })
    const d = normalizeNote({ id: 'note-1700000000104-dddd44', text: '备用方案草稿', created: localAt('2026-11-12') })
    await writeNotes(root, [a, b, c, d])

    // 1. 指向不存在的便条
    const missClose = await closeNote(root, { id: a.id, supersededBy: '#ffff' })
    assert.equal(missClose.ok, false)
    assert.match(missClose.note, /不存在/)
    const missDrop = await dropNote(root, { id: d.id, reason: '改单', supersededBy: 'note-missing-999' })
    assert.equal(missDrop.ok, false)
    assert.match(missDrop.note, /不存在/)

    // 2. 自指（按 id 或按 #短编号）
    const selfClose = await closeNote(root, { id: a.id, supersededBy: noteRef(a) })
    assert.equal(selfClose.ok, false)
    assert.match(selfClose.note, /自己/)
    const selfDrop = await dropNote(root, { id: d.id, reason: '改单', supersededBy: d.id })
    assert.equal(selfDrop.ok, false)
    assert.match(selfDrop.note, /自己/)

    // 3. 合法建立 A -> B，随后尝试 B -> A（两跳成环）必须拒绝且 B 保持 open
    const okAB = await closeNote(root, { id: a.id, note: '改期', supersededBy: noteRef(b) })
    assert.equal(okAB.ok, true)
    const cycle2Close = await closeNote(root, { id: b.id, note: '回指', supersededBy: noteRef(a) })
    assert.equal(cycle2Close.ok, false)
    assert.match(cycle2Close.note, /环/)
    const cycle2Drop = await dropNote(root, { id: b.id, reason: '回指', supersededBy: a.id })
    assert.equal(cycle2Drop.ok, false)
    assert.match(cycle2Drop.note, /环/)
    assert.equal((await readNotes(root)).find((n) => n.id === b.id)?.status, 'open')

    // 4. 合法建立 B -> C，随后尝试 C -> A（三跳成环 C -> A -> B -> C）必须拒绝且 C 保持 open
    const okBC = await dropNote(root, { id: b.id, reason: '再改期', supersededBy: noteRef(c) })
    assert.equal(okBC.ok, true)
    const cycle3Close = await closeNote(root, { id: c.id, note: '三跳回指', supersededBy: a.id })
    assert.equal(cycle3Close.ok, false)
    assert.match(cycle3Close.note, /环/)
    const cycle3Drop = await dropNote(root, { id: c.id, reason: '三跳回指', supersededBy: noteRef(a) })
    assert.equal(cycle3Drop.ok, false)
    assert.match(cycle3Drop.note, /环/)
    assert.equal((await readNotes(root)).find((n) => n.id === c.id)?.status, 'open')

    // 5. 指向已划掉（done）或已放下（dropped）的便条（不成环时）也必须拒绝
    const e = normalizeNote({ id: 'note-1700000000105-eeee55', text: '另一条待办事项', created: localAt('2026-11-13') })
    const fDone = normalizeNote({ id: 'note-1700000000106-ffff66', text: '早已划掉的便条', created: localAt('2026-11-02') })
    const gDropped = normalizeNote({ id: 'note-1700000000107-111177', text: '早已放下的便条', created: localAt('2026-11-03') })
    await writeNotes(root, [...(await readNotes(root)), e, fDone, gDropped])
    await closeNote(root, { id: fDone.id, note: '完成了' })
    await dropNote(root, { id: gDropped.id, reason: '不用了' })

    const toDoneClose = await closeNote(root, { id: e.id, note: '改指已划掉', supersededBy: noteRef(fDone) })
    assert.equal(toDoneClose.ok, false)
    assert.match(toDoneClose.note, /进行中|划掉|放下/)
    const toDroppedDrop = await dropNote(root, { id: e.id, reason: '改指已放下', supersededBy: gDropped.id })
    assert.equal(toDroppedDrop.ok, false)
    assert.match(toDroppedDrop.note, /进行中|划掉|放下/)
    assert.equal((await readNotes(root)).find((n) => n.id === e.id)?.status, 'open')
  })
})

test('结构化工具输出契约（output.value.items）与证伪演化链（verdict: refuted / refined）', async () => {
  await withRoot(async (root) => {
    const ID_SEED = 'ev_01AAAAAAAAAAAAAAAAAAAAAAAA'
    const ID_H1 = 'ev_01BBBBBBBBBBBBBBBBBBBBBBBB'
    const ID_U1 = 'ev_01CCCCCCCCCCCCCCCCCCCCCCCC'
    const ID_REV1 = 'ev_01DDDDDDDDDDDDDDDDDDDDDDDD'
    const ID_ST1 = 'ev_01EEEEEEEEEEEEEEEEEEEEEEEE'
    const ID_ST2 = 'ev_01FFFFFFFFFFFFFFFFFFFFFFFF'
    const events = [
      { id: ID_SEED, type: 'seed', ts: '2026-10-01T09:00:00.000Z', text: '刚开始存在。' },
      { id: ID_H1, type: 'heard', ts: '2026-10-05T10:00:00.000Z', who: { id: 'owner', name: '阿树' }, text: '我平时特别爱喝冰美式' },
      { id: ID_U1, type: 'utterance', ts: '2026-10-06T10:00:00.000Z', topic: '阿树', refs: [ID_H1], text: '阿树每天早上都要喝冰美式' },
      { id: ID_REV1, type: 'revise', ts: '2026-11-10T10:00:00.000Z', verdict: 'refuted', refs: [ID_U1], text: '阿树最近胃不舒服，已经彻底戒掉冰美式改喝热大麦茶了' },
      { id: ID_ST1, type: 'utterance', ts: '2026-10-12T10:00:00.000Z', topic: '熬夜', text: '我绝不陪着通宵不睡觉' },
      { id: ID_ST2, type: 'utterance', ts: '2026-10-18T10:00:00.000Z', topic: '熬夜', text: '我绝不赞成通宵熬夜伤身体' },
    ]
    await writeFile(join(root, 'events.jsonl'), events.map((e) => JSON.stringify(e)).join('\n') + '\n', 'utf8')
    await writeFile(join(root, 'config.json'), JSON.stringify({ growthDays: 3, owner: { slotName: '阿树', pronoun: '她' } }), 'utf8')
    await writeFile(join(root, 'home.json'), JSON.stringify({ sessionId: 'sess-desk' }), 'utf8')
    await writeNotes(root, [normalizeNote({ id: 'note-1700000000010-abcdef', text: '提醒阿树买大麦茶', created: localAt('2026-11-12') })])

    // 1. peopleOf 证伪链：被推翻的 ID_U1 保留在 changed 中并携带 id 与 supersededBy: ID_REV1
    const people = peopleOf(events, { ownerNames: ['阿树'] })
    const owner = people.find((p) => p.id === 'owner')
    assert.ok(owner)
    assert.equal(owner.judgments[0].id, ID_REV1)
    assert.equal(owner.changed.length, 1)
    assert.equal(owner.changed[0].id, ID_U1)
    assert.equal(owner.changed[0].verdict, 'refuted')
    assert.equal(owner.changed[0].supersededBy, ID_REV1)

    // 2. 四件工具均返回结构化 items 数组，且 render 人类可读文本保持原样
    const ctx = fakeCtx()
    registerRecall(ctx, { root })
    registerHerPeople(ctx, { root })
    registerHerStance(ctx, { root })
    registerNote(ctx, { root })

    const recallOut = await ctx.get('her_recall').execute({ query: '大麦茶' })
    assert.equal(recallOut.found, true)
    assert.ok(Array.isArray(recallOut.items) && recallOut.items.some((it) => it.id === ID_REV1))

    const peopleOut = await ctx.get('her_people').execute({ name: '阿树' })
    assert.equal(peopleOut.found, true)
    assert.ok(Array.isArray(peopleOut.items))
    assert.ok(peopleOut.items.some((it) => it.kind === 'judgment' && it.id === ID_REV1))
    assert.ok(peopleOut.items.some((it) => it.kind === 'changed' && it.id === ID_U1 && it.supersededBy === ID_REV1))

    const stanceOut = await ctx.get('her_stance').execute({})
    assert.ok(Array.isArray(stanceOut.items))

    const noteOut = await ctx.get('her_note').execute({ action: 'list' })
    assert.equal(noteOut.ok, true)
    assert.ok(Array.isArray(noteOut.items) && noteOut.items.length === 1)
    assert.equal(noteOut.items[0].id, 'note-1700000000010-abcdef')
  })
})

test('T2 主人称呼 slotName（ownerWordOf）与中性兜底：本地与远端时间线均标为「阿树」（绝不落成「她/他/你」），未配时兜底「对方」', async () => {
  // 1. 未配置 owner 时，远端聚合默认兜底「对方」（绝不是「他」）
  const unconfiguredRemote = renderRemoteAggregate({
    v: 1,
    mode: 'timeline',
    summary: { totalMessages: 1, distinctDays: 1, firstDay: '2026-10-25', lastDay: '2026-10-25', maxDayGap: 0, unfoldedMessages: 1 },
    buckets: [],
    timeline: [
      { day: '2026-10-25', role: 'user', speaker: '你', ref: 'm00025', unfolded: true, snippet: '校准赤道仪' },
    ],
    truncated: false,
  })
  assert.match(unconfiguredRemote, /2026-10-25 · 对方 · 近期未折 \[m00025\] 校准赤道仪/)
  assert.ok(!unconfiguredRemote.includes('· 他 '), '未配置时远端聚合不得回退为「他」')
  assert.ok(!unconfiguredRemote.includes('· 你 '), '远端聚合不得把主人原话标成「你」')

  // 2. 未配置 owner 时，本地 aggregateFrames 也默认兜底「对方」
  await withRoot(async (plainRoot) => {
    await writeFile(join(plainRoot, 'config.json'), JSON.stringify({ archive: { enabled: true, provider: 'native' } }), 'utf8')
    await appendFrame(plainRoot, {
      sessionId: 'room-plain',
      scene: 'desk',
      ts: Date.parse('2026-10-01T10:00:00.000Z'),
      turns: [{ role: 'owner', text: '校准赤道仪' }],
    })
    const plainAgg = await aggregateFrames(plainRoot, { mode: 'timeline', query: '赤道仪' })
    assert.equal(plainAgg.timeline[0].speaker, '对方')
  })

  // 3. 配置 { owner: { slotName: '阿树', pronoun: '她' } }：本地与远端均用「阿树」
  await withRoot(async (root) => {
    await writeFile(
      join(root, 'config.json'),
      JSON.stringify({
        archive: { enabled: true, provider: 'native' },
        owner: { slotName: '阿树', pronoun: '她' },
      }),
      'utf8',
    )
    await writeFile(join(root, 'home.json'), JSON.stringify({ sessionId: 'room-main' }), 'utf8')

    const baseTs = Date.parse('2026-10-01T10:00:00.000Z')
    const DAY = 86_400_000
    for (let i = 0; i < 30; i++) {
      const hasTarget = i === 2 || i === 9 || i === 24
      const text = hasTarget
        ? `第 ${i} 轮讨论了天文台赤道仪校准参数与曝光时长`
        : `第 ${i} 轮日常闲聊今天晚饭做番茄炖牛腩`
      await appendFrame(root, {
        sessionId: 'room-main',
        scene: 'desk',
        ts: baseTs + i * DAY,
        turns: [{ role: 'owner', text }],
      })
    }
    await loadIndex(root, { force: true })

    const aggByDay = await aggregateFrames(root, { mode: 'by_day', query: '赤道仪' })
    assert.equal(aggByDay.summary.total, 3)
    assert.equal(aggByDay.summary.distinctDays, 3)
    assert.equal(aggByDay.summary.maxDayGap, 15)
    assert.equal(aggByDay.buckets.length, 3)

    const nativeTimeline = await aggregateFrames(root, { mode: 'timeline', query: '赤道仪' })
    assert.equal(nativeTimeline.timeline.length, 3)
    for (const item of nativeTimeline.timeline) {
      assert.equal(item.speaker, '阿树')
      assert.match(item.excerpt, /^阿树：/)
      assert.ok(!item.excerpt.startsWith('她：') && !item.excerpt.startsWith('他：') && !item.excerpt.startsWith('你：'))
    }

    const ctx = fakeCtx()
    registerArchive(ctx, { root, enabled: true })
    const exec = { agent: { session: { id: 'room-main', header: { cwd: root } } } }
    const toolTimeline = await ctx.get('her_archive').execute({ aggregate: 'timeline', query: '赤道仪' }, exec)
    assert.equal(toolTimeline.ok, true)
    assert.match(toolTimeline.text, /· 阿树 \[/)
    assert.ok(!toolTimeline.text.includes('· 她 ') && !toolTimeline.text.includes('· 他 ') && !toolTimeline.text.includes('· 你 '))

    const req = buildAggregateRequest({
      mode: 'timeline',
      query: '赤道仪',
      conversationIds: ['room-main', 'room-old'],
      days: 30,
      excludeGroup: true,
      now: baseTs + 30 * DAY,
    })
    assert.equal(req.mode, 'timeline')
    assert.equal(req.audience, 'owner')
    assert.equal(req.includeUnfolded, true)
    assert.equal(req.excludeGroup, true)

    const remoteText = renderRemoteAggregate({
      v: 1,
      mode: 'timeline',
      summary: { totalMessages: 2, distinctDays: 1, firstDay: '2026-10-25', lastDay: '2026-10-25', maxDayGap: 0, unfoldedMessages: 2 },
      buckets: [],
      timeline: [
        { day: '2026-10-25', role: 'user', speaker: '你', ref: 'm00025', unfolded: true, snippet: '校准赤道仪' },
        { day: '2026-10-25', role: 'assistant', speaker: '你', ref: 'm00026', unfolded: true, snippet: '你：记下参数了' },
      ],
      truncated: false,
    }, { ownerLabel: '阿树', includeGroup: false })
    assert.match(remoteText, /2026-10-25 · 阿树 · 近期未折 \[m00025\] 校准赤道仪/)
    assert.match(remoteText, /2026-10-25 · 她 · 近期未折 \[m00026\] 记下参数了/)
    assert.ok(!remoteText.includes('2026-10-25 · 她 · 近期未折 [m00025]'))
    assert.ok(!remoteText.includes('· 他 ') && !remoteText.includes('· 你 '))
  })
})

test('T1 共用会话群聊轮 Fail-Closed 闸门与远端 expand excludeGroup 透传', async () => {
  await withRoot(async (root) => {
    const state = await mkdtemp(join(tmpdir(), 'dsh-fish-trillion-t1-'))
    const oldHome = process.env.TRILLION_HOME
    const homeId = 'room-shared-home'
    try {
      const cfg = {
        archive: { enabled: true, provider: 'trillion', includeGroup: false },
        privacy: { sharedSession: true, hideOnlyInGroup: true },
        owner: { slotName: '阿树', pronoun: '她' },
      }
      await writeFile(join(root, 'config.json'), JSON.stringify(cfg), 'utf8')
      await writeFile(join(root, 'home.json'), JSON.stringify({ sessionId: homeId }), 'utf8')

      let remoteHits = 0
      let lastSearchBody = null
      let lastExpandBody = null
      let lastAggBody = null

      await withServer((req, res) => {
        remoteHits += 1
        let raw = ''
        req.on('data', (c) => { raw += c })
        req.on('end', () => {
          const body = raw ? JSON.parse(raw) : {}
          if (req.url === '/__trillion/v1/history/search') {
            lastSearchBody = body
            res.writeHead(200, { 'content-type': 'application/json' })
            res.end(JSON.stringify({
              v: 1,
              results: [{
                conversationId: homeId,
                blockId: 'b1',
                ref: { start: 'm00001', end: 'm00002' },
                occurredAt: { at: Date.parse('2026-12-09T10:00:00Z') },
                roles: ['user', 'assistant'],
                score: 9,
                summary: '赤道仪摘要',
                expandable: true,
              }],
              perConversation: [{ conversationId: homeId, undated: 0, state: 'ready' }],
              indexState: 'ready',
            }))
            return
          }
          if (req.url === '/__trillion/v1/history/expand') {
            lastExpandBody = body
            res.writeHead(200, { 'content-type': 'application/json' })
            res.end(JSON.stringify({
              v: 1,
              messages: [
                { role: 'user', ref: 'm00001', text: '校准赤道仪' },
                { role: 'assistant', ref: 'm00002', text: '好' },
              ],
              missing: [],
            }))
            return
          }
          if (req.url === '/__trillion/v1/history/aggregate') {
            lastAggBody = body
            res.writeHead(200, { 'content-type': 'application/json' })
            res.end(JSON.stringify({
              v: 1,
              mode: 'timeline',
              summary: { totalMessages: 1, distinctDays: 1, firstDay: '2026-12-09', lastDay: '2026-12-09', maxDayGap: 0, unfoldedMessages: 1 },
              buckets: [],
              timeline: [{ day: '2026-12-09', role: 'user', speaker: '你', ref: 'm00001', unfolded: true, snippet: '校准赤道仪' }],
              truncated: false,
            }))
            return
          }
          res.writeHead(404, { 'content-type': 'application/json' })
          res.end(JSON.stringify({ error: 'not_found' }))
        })
      }, async (origin) => {
        await writeFile(join(state, 'proxy-origin'), JSON.stringify({ origin }), 'utf8')
        await writeFile(join(state, 'history-token'), 'tok-t1', 'utf8')
        process.env.TRILLION_HOME = state

        const ctx = fakeCtx()
        registerArchive(ctx, { root, enabled: true })
        const exec = { agent: { session: { id: homeId, header: { cwd: root } } } }

        // 1. 共用会话处于群聊轮（noteScene(homeId, 'group')）且无桥放行：必须 Fail-Closed 拒绝，且绝不请求远端 trillion
        noteScene(homeId, 'group')
        const scopeGroup = await archiveReadScope(root, { sessionId: homeId }, cfg, { ctx, exec, events: [] })
        assert.equal(scopeGroup.ok, false)
        assert.notEqual(scopeGroup.mode, 'owner')

        const deniedSearch = await ctx.get('her_archive').execute({ query: '赤道仪' }, exec)
        assert.equal(deniedSearch.ok, false)
        const deniedAgg = await ctx.get('her_archive').execute({ query: '赤道仪', aggregate: 'timeline' }, exec)
        assert.equal(deniedAgg.ok, false)
        assert.equal(remoteHits, 0, '群聊轮拒绝时不得向 trillion 发送任何请求')

        // 2. 切回私聊主人轮（noteScene(homeId, 'private')）：放行，且 search / expand / aggregate 均带 excludeGroup: true，称呼用「阿树」
        noteScene(homeId, 'private')
        const okSearch = await ctx.get('her_archive').execute({ query: '赤道仪' }, exec)
        assert.equal(okSearch.ok, true, okSearch.text)
        assert.equal(lastSearchBody?.excludeGroup, true)
        assert.equal(lastExpandBody?.excludeGroup, true)
        assert.match(okSearch.text, /\[m00001\] 阿树：校准赤道仪/)

        const okAgg = await ctx.get('her_archive').execute({ query: '赤道仪', aggregate: 'timeline' }, exec)
        assert.equal(okAgg.ok, true, okAgg.text)
        assert.equal(lastAggBody?.excludeGroup, true)
        assert.match(okAgg.text, /2026-12-09 · 阿树 · 近期未折 \[m00001\] 校准赤道仪/)
      })
    } finally {
      noteScene(homeId, 'private')
      if (oldHome === undefined) delete process.env.TRILLION_HOME
      else process.env.TRILLION_HOME = oldHome
      await rm(state, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    }
  })
})

test('4,000 帧有界线性扫描、超 200 帧全量跨天统计及常用词/长问句不静默丢结果', async () => {
  await withRoot(async (root) => {
    await writeFile(
      join(root, 'config.json'),
      JSON.stringify({
        archive: { enabled: true, provider: 'native' },
        owner: { slotName: '阿树', pronoun: '她' },
      }),
      'utf8',
    )
    await writeFile(join(root, 'home.json'), JSON.stringify({ sessionId: 'room-bench' }), 'utf8')

    // 直接批量落盘 4,000 帧并建索引（涵盖 250 个不同日期、单字实词、英文子串与高频背景词）
    const baseTs = Date.parse('2026-01-01T10:00:00.000Z')
    const byFile = new Map()
    for (let i = 0; i < 4000; i++) {
      const dayOffset = i % 250
      const ts = baseTs + dayOffset * 86_400_000 + Math.floor(i / 250) * 60_000
      const d = new Date(ts)
      const day = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
      let text = `第 ${i} 轮日常闲聊今天晚饭做番茄炖牛腩`
      if (i === 1) text = '昨天看见一只鹿在草地上'
      if (i === 2) text = '周末带上帐篷去湖边露营'
      if (i === 3) text = '晚上一起刷bilibili视频'
      if (i === 4) text = '我们聊了fishing和湖'
      if (i === 120 || i === 1800 || i === 3950) text = `第 ${i} 轮讨论了天文台赤道仪校准参数与曝光时长`
      const seq = i + 1
      const frame = {
        v: 2,
        id: `ar_room-bench_${String(seq).padStart(6, '0')}`,
        ts,
        day,
        sessionId: 'room-bench',
        seq,
        scene: 'desk',
        speaker: '你',
        identity: 'owner',
        text: '',
        turns: [{ role: 'owner', speaker: '你', identity: 'owner', text }],
        tools: [],
        refs: [],
        source: 'settle',
        turnCount: 1,
        batch: '',
      }
      const file = framePath(root, 'room-bench', ts)
      if (!byFile.has(file)) byFile.set(file, [])
      byFile.get(file).push(JSON.stringify(frame))
    }
    for (const [file, lines] of byFile) {
      await mkdir(dirname(file), { recursive: true })
      await writeFile(file, lines.join('\n') + '\n', 'utf8')
    }
    await rebuildIndex(root)

    // 确定性有界帧扫描检查（无脆性墙钟断言）
    const hits = await searchFrames(root, { query: '赤道仪', limit: 10, expand: false })
    assert.equal(hits.total, 3)
    assert.equal(hits.rows.length, 3)
    assert.equal(hits.scanned, 4000)
    assert.equal(hits.truncated, false)

    const bounded = await searchFrames(root, { query: '牛腩', limit: 5, scanLimit: 100, expand: false })
    assert.equal(bounded.scanned, 100)
    assert.equal(bounded.truncated, true)

    // 单字实词与英文子串命中一致
    assert.equal((await searchFrames(root, { query: '鹿 帐篷', limit: 10, expand: false })).total, 2)
    assert.equal((await searchFrames(root, { query: 'bili', limit: 10, expand: false })).total, 1)
    assert.equal((await searchFrames(root, { query: 'fish 湖边', limit: 10, expand: false })).total, 2)

    // 长自然语言问句混入大量常用词/虚词时，实词命中不得被 MIN_COVERAGE 误杀为「没有很像的」
    const longQ = '我们之前什么时候说过赤道仪校准参数的事来着？这件事我记不太清了，当时好像还聊到了别的事情，麻烦帮我把原话翻出来。'
    const longRes = await searchFrames(root, { query: longQ, limit: 5, expand: false })
    assert.equal(longRes.total, 3)
    const longRendered = renderArchive(longRes, { ownerLabel: '阿树' })
    assert.ok(!longRendered.includes('没有很像的'), '含明确实词的长问句不得被覆盖度阈值静默吞掉')
    assert.match(longRendered, /赤道仪/)

    // 高频普通实词（3,993 帧均出现的「牛腩」）以及超 200 天全量聚合不归零、不截断在 200
    const commonAgg = await aggregateFrames(root, { mode: 'timeline', query: '牛腩', limit: 5 })
    assert.equal(commonAgg.summary.total, 3993)
    assert.equal(commonAgg.summary.sampled, 3993)
    assert.equal(commonAgg.summary.distinctDays, 250)
    assert.ok(commonAgg.timeline.every((it) => it.speaker === '阿树'))

    // 纯泛指/虚词查询（如「时候」）明确标记 tooBroad 并说明原因，不谎报「档案里确实没有」或「命中 0 条」
    const broadRes = await searchFrames(root, { query: '时候', expand: false })
    assert.equal(broadRes.tooBroad, true)
    const broadText = renderArchive(broadRes, { ownerLabel: '阿树' })
    assert.match(broadText, /太宽/)
    assert.match(broadText, /没翻到/)
    assert.ok(!broadText.includes('档案里确实没有'))

    const ctx = fakeCtx()
    registerArchive(ctx, { root, enabled: true })
    const exec = { agent: { session: { id: 'room-bench', header: { cwd: root } } } }
    const broadAggOut = await ctx.get('her_archive').execute({ query: '时候', aggregate: 'count' }, exec)
    assert.equal(broadAggOut.ok, true)
    assert.match(broadAggOut.text, /太宽/)
    assert.ok(!broadAggOut.text.includes('这段范围内命中 0 条'))
  })
})

test('owner.pronoun=「她」时，无称呼的档案用「对方」区分她自己，明选「主人」则保留', async () => {
  await withRoot(async (root) => {
    const state = await mkdtemp(join(tmpdir(), 'dsh-fish-pronoun-only-'))
    const oldHome = process.env.TRILLION_HOME
    try {
      await writeFile(join(root, 'config.json'), JSON.stringify({
        archive: { enabled: true, provider: 'native' },
        owner: { pronoun: '她', slotName: '主人' },
      }), 'utf8')
      await writeFile(join(root, 'home.json'), JSON.stringify({ sessionId: 'room-p' }), 'utf8')
      await appendFrame(root, {
        sessionId: 'room-p',
        scene: 'desk',
        ts: Date.parse('2026-12-08T10:00:00Z'),
        turns: [
          { role: 'owner', text: '晚上校准赤道仪' },
          { role: 'her', text: '好，记得留记录' },
        ],
      })
      const agg = await aggregateFrames(root, { mode: 'timeline', query: '赤道仪' })
      assert.equal(agg.timeline[0].speaker, '主人')
      assert.match(agg.timeline[0].excerpt, /^主人：/)

      await writeFile(join(root, 'config.json'), JSON.stringify({ owner: { pronoun: '她' } }), 'utf8')
      const neutral = await aggregateFrames(root, { mode: 'timeline', query: '赤道仪' })
      assert.equal(neutral.timeline[0].speaker, '对方')
      assert.match(neutral.timeline[0].excerpt, /^对方：/)

      // 切换至 trillion：远端搜索、展开与聚合也要区分双方。
      await writeFile(join(root, 'config.json'), JSON.stringify({
        archive: { enabled: true, provider: 'trillion', includeGroup: false },
        owner: { pronoun: '她', slotName: '主人' },
      }), 'utf8')
      await withServer((req, res) => {
        if (req.url === '/__trillion/v1/history/search') {
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(JSON.stringify({
            v: 1,
            results: [{
              conversationId: 'room-p',
              blockId: 'b1',
              ref: { start: 'm00001', end: 'm00002' },
              occurredAt: { at: Date.parse('2026-12-08T10:00:00Z') },
              roles: ['user', 'assistant'],
              summary: '校准赤道仪',
              expandable: true,
            }],
            perConversation: [{ conversationId: 'room-p', undated: 0, state: 'ready' }],
            indexState: 'ready',
          }))
          return
        }
        if (req.url === '/__trillion/v1/history/expand') {
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(JSON.stringify({
            v: 1,
            messages: [
              { role: 'user', ref: 'm00001', text: '校准赤道仪' },
              { role: 'assistant', ref: 'm00002', text: '记下了' },
            ],
            missing: [],
          }))
          return
        }
        if (req.url === '/__trillion/v1/history/aggregate') {
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(JSON.stringify({
            v: 1,
            mode: 'timeline',
            summary: { totalMessages: 2, distinctDays: 1, firstDay: '2026-12-08', lastDay: '2026-12-08', maxDayGap: 0, unfoldedMessages: 2 },
            buckets: [],
            timeline: [
              { day: '2026-12-08', role: 'user', speaker: '你', ref: 'm00001', unfolded: true, snippet: '校准赤道仪' },
              { day: '2026-12-08', role: 'assistant', speaker: '你', ref: 'm00002', unfolded: true, snippet: '你：记下了' },
            ],
            truncated: false,
          }))
          return
        }
        res.writeHead(404)
        res.end('{}')
      }, async (origin) => {
        await writeFile(join(state, 'proxy-origin'), JSON.stringify({ origin }), 'utf8')
        await writeFile(join(state, 'history-token'), 'tok-p')
        process.env.TRILLION_HOME = state
        const ctx = fakeCtx()
        registerArchive(ctx, { root, enabled: true })
        const exec = { agent: { session: { id: 'room-p', header: { cwd: root } } } }
        const sRes = await ctx.get('her_archive').execute({ query: '赤道仪' }, exec)
        assert.equal(sRes.ok, true)
        assert.match(sRes.text, /\[m00001\] 主人：校准赤道仪/)
        assert.match(sRes.text, /\[m00002\] 她：记下了/)
        assert.ok(!sRes.text.includes('[m00001] 她：') && !sRes.text.includes('[m00001] 他：'))

        const aRes = await ctx.get('her_archive').execute({ query: '赤道仪', aggregate: 'timeline' }, exec)
        assert.equal(aRes.ok, true)
        assert.match(aRes.text, /2026-12-08 · 主人 · 近期未折 \[m00001\] 校准赤道仪/)
        assert.match(aRes.text, /2026-12-08 · 她 · 近期未折 \[m00002\] 记下了/)

        await writeFile(join(root, 'config.json'), JSON.stringify({
          archive: { enabled: true, provider: 'trillion', includeGroup: false },
          owner: { pronoun: '她' },
        }), 'utf8')
        const unlabelled = await ctx.get('her_archive').execute({ query: '赤道仪' }, exec)
        assert.match(unlabelled.text, /\[m00001\] 对方：校准赤道仪/)
        assert.match(unlabelled.text, /\[m00002\] 她：记下了/)
        const timeline = await ctx.get('her_archive').execute({ query: '赤道仪', aggregate: 'timeline' }, exec)
        assert.match(timeline.text, /2026-12-08 · 对方 · 近期未折 \[m00001\] 校准赤道仪/)
        assert.match(timeline.text, /2026-12-08 · 她 · 近期未折 \[m00002\] 记下了/)
      })
    } finally {
      if (oldHome === undefined) delete process.env.TRILLION_HOME
      else process.env.TRILLION_HOME = oldHome
      await rm(state, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    }
  })
})

test('共用会话保守档在书房/私聊轮拒绝时诚实说明缺少在场受众证明，群聊轮才提示在书房时再查', async () => {
  await withRoot(async (root) => {
    const homeId = 'room-shared-guard'
    const cfgConservative = {
      archive: { enabled: true, provider: 'native' },
      privacy: { sharedSession: true, hideOnlyInGroup: false },
    }
    await writeFile(join(root, 'config.json'), JSON.stringify(cfgConservative), 'utf8')
    await writeFile(join(root, 'home.json'), JSON.stringify({ sessionId: homeId }), 'utf8')

    // 1. 书房/私聊保守档：未提供本轮在场受众证明 -> 诚实拒绝，不说误导性的「在书房时再查」
    noteScene(homeId, 'private')
    const privScope = await archiveReadScope(root, { sessionId: homeId }, cfgConservative, { exec: { sessionId: homeId }, events: [] })
    assert.equal(privScope.ok, false)
    assert.match(privScope.why, /当前开启了共用会话保护，且宿主未提供本轮在场受众证明，为防串场暂不展开原文档案/)
    assert.ok(!privScope.why.includes('在书房时再查'))

    // 2. 群聊轮（即使在保守档）：保留「在书房时再查」
    noteScene(homeId, 'group')
    const grpScope = await archiveReadScope(root, { sessionId: homeId }, cfgConservative, { exec: { sessionId: homeId }, events: [] })
    assert.equal(grpScope.ok, false)
    assert.match(grpScope.why, /在书房时再查/)

    // 3. 当宿主明确返回 ownerOnly: true（hideOnlyInGroup: true + bail）：允许翻阅
    const cfgSelective = {
      archive: { enabled: true, provider: 'native' },
      privacy: { sharedSession: true, hideOnlyInGroup: true },
    }
    const ctxOwner = { bail: () => ({ ownerOnly: true, room: '' }) }
    const allowScope = await archiveReadScope(root, { sessionId: homeId }, cfgSelective, { ctx: ctxOwner, exec: { sessionId: homeId }, events: [] })
    assert.equal(allowScope.ok, true)
    assert.equal(allowScope.mode, 'owner')
    noteScene(homeId, 'private')
  })
})

test('本地 searchFrames 过滤折叠摘要帧（[Compressed conversation section]）且远端透传 tooBroad=true', async () => {
  await withRoot(async (root) => {
    const state = await mkdtemp(join(tmpdir(), 'dsh-fish-broad-'))
    const oldHome = process.env.TRILLION_HOME
    try {
      await writeFile(join(root, 'config.json'), JSON.stringify({
        archive: { enabled: true, provider: 'native' },
        owner: { slotName: '阿树', pronoun: '她' },
      }), 'utf8')
      const baseTs = Date.parse('2026-12-08T10:00:00Z')
      await appendFrame(root, { sessionId: 'room-fold', ts: baseTs, text: '真正的前一句原话：山茶花开了' })
      await appendFrame(root, { sessionId: 'room-fold', ts: baseTs + 60_000, text: '[Compressed conversation section]\n山茶花折叠摘要' })
      await appendFrame(root, { sessionId: 'room-fold', ts: baseTs + 120_000, text: '山茶花还带着露水' })
      await appendFrame(root, { sessionId: 'room-fold', ts: baseTs + 180_000, text: '📦 [ACP] Compressed m00001–m00003\nfolded at 2026-12-08 10:03:00' })

      const found = await searchFrames(root, { query: '山茶花', expand: true })
      assert.equal(found.total, 2, '折叠摘要行不得混入原文命中')
      assert.ok(found.rows.every((r) => !String(r.excerpt).includes('[Compressed conversation section]')))
      assert.ok(found.rows.every((r) => !String(r.expanded).includes('[Compressed conversation section]')))
      assert.ok(found.rows.every((r) => !String(r.expanded).includes('📦 [ACP] Compressed')))

      // 远端 tooBroad=true 透传
      await writeFile(join(root, 'config.json'), JSON.stringify({
        archive: { enabled: true, provider: 'trillion', includeGroup: false },
        owner: { slotName: '阿树' },
      }), 'utf8')
      await writeFile(join(root, 'home.json'), JSON.stringify({ sessionId: 'room-fold' }), 'utf8')
      await withServer((req, res) => {
        if (req.url === '/__trillion/v1/history/search') {
          res.writeHead(200, { 'content-type': 'application/json' })
          res.end(JSON.stringify({
            v: 1,
            results: [],
            tooBroad: true,
            perConversation: [{ conversationId: 'room-fold', undated: 0, state: 'ready' }],
            indexState: 'ready',
          }))
          return
        }
        res.writeHead(404)
        res.end('{}')
      }, async (origin) => {
        await writeFile(join(state, 'proxy-origin'), JSON.stringify({ origin }), 'utf8')
        await writeFile(join(state, 'history-token'), 'tok-broad')
        process.env.TRILLION_HOME = state
        const ctx = fakeCtx()
        registerArchive(ctx, { root, enabled: true })
        const exec = { agent: { session: { id: 'room-fold', header: { cwd: root } } } }
        const res = await ctx.get('her_archive').execute({ query: '时候' }, exec)
        assert.equal(res.ok, true)
        assert.match(res.text, /太宽/)
        assert.ok(!res.text.includes('这段确实没有'))
      })
    } finally {
      if (oldHome === undefined) delete process.env.TRILLION_HOME
      else process.env.TRILLION_HOME = oldHome
      await rm(state, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
    }
  })
})

test('stance verified 沿分支取最大、mentions 按 mentionHitIds 去重，且不影响传统 fixture 累加', () => {
  const T0 = Date.parse('2026-10-01T00:00:00Z')
  const at = (d) => new Date(T0 + (d - 1) * 86_400_000).toISOString()
  const ev = (id, type, day, text, extra = {}) => ({
    id, ts: at(day), day, stage: 4, type, source: 'tool', text, refs: [], verdict: null, confidence: 0.7, flags: [], ...extra,
  })
  const m = deriveSelf([
    ev('ev_seed', 'seed', 1, '你是一条会自己长起来的鱼。', { source: 'system' }),
    ev('ev_old1', 'utterance', 1, '我喜欢一个人静静看海。'),
    ev('ev_rev1', 'revise', 3, '我还是喜欢自己去看海。', { refs: ['ev_old1'], verdict: 'refined' }),
    ev('ev_rev2', 'revise', 5, '我依然喜欢一个人去海边。', { refs: ['ev_rev1'], verdict: 'refined' }),
  ], { now: T0 + 10 * 86_400_000 })
  m.stageGate = { passed: ['trust', 'autonomy', 'competence'] }
  assert.equal(m.beliefs.find((b) => b.id === 'ev_rev2')?.verified, 2, 'deriveSelf 保留 carried+1=2')
  const stances = buildStances(m)
  assert.equal(stances.length, 1)
  assert.equal(stances[0].verified, 2, '同一分支 m+shadows 不重复叠加 verified（此前会误加到 3）')
  assert.equal(stances[0].mentions, 3, 'mentionHitIds 去重后应为 3 条独立事件（此前重复累加）')
})

test('people.changedFrom 优先按 c.supersededBy === j.id 精确对接，旧数据才退回时间序', () => {
  const T0 = Date.parse('2026-12-01T00:00:00Z')
  const iso = (h) => new Date(T0 + h * 3600_000).toISOString()
  const res = peopleOf([
    { id: 'ev_v1', type: 'utterance', ts: iso(1), who: { id: 'qq:3001', name: '阿周' }, text: '阿周平时话很少。' },
    { id: 'ev_v2', type: 'utterance', ts: iso(2), who: { id: 'qq:3001', name: '阿周' }, text: '阿周周末总去钓鱼。' },
    { id: 'ev_r1', type: 'revise', ts: iso(3), verdict: 'refined', refs: ['ev_v1'], who: { id: 'qq:3001', name: '阿周' }, text: '阿周只是慢热。' },
    { id: 'ev_r2', type: 'revise', ts: iso(4), verdict: 'refined', refs: ['ev_v2'], who: { id: 'qq:3001', name: '阿周' }, text: '阿周周末改去爬山了。' },
  ], { ownerNames: [] })
  const zhou = res.find((p) => p.name === '阿周')
  assert.ok(zhou)
  const j1 = zhou.judgments.find((j) => j.id === 'ev_r1')
  const j2 = zhou.judgments.find((j) => j.id === 'ev_r2')
  assert.equal(j1?.changedFrom, '阿周平时话很少。', 'j1 必须对到它自己改掉的 ev_v1')
  assert.equal(j2?.changedFrom, '阿周周末总去钓鱼。', 'j2 必须对到它自己改掉的 ev_v2（而非按时间拿成 ev_v1）')
})

test('本地 her_archive 关键词检索附关联便条与当前判断；her_recall 展示已接续；her_note 引导 supersededBy', async () => {
  await withRoot(async (root) => {
    await writeFile(join(root, 'config.json'), JSON.stringify({
      archive: { enabled: true, provider: 'native' },
      owner: { slotName: '阿树' },
    }), 'utf8')
    await writeFile(join(root, 'home.json'), JSON.stringify({ sessionId: 'room-rel' }), 'utf8')
    const baseTs = Date.parse('2026-12-08T10:00:00Z')
    await appendFrame(root, { sessionId: 'room-rel', ts: baseTs, text: '周三一起校准赤道仪。' })

    const noteOld = { id: 'note-1000-aa11', text: '周三校准赤道仪', status: 'done', created: new Date(baseTs).toISOString(), closedAt: new Date(baseTs + 3600_000).toISOString(), supersededBy: '#bb22' }
    await writeNotes(root, [noteOld])
    await writeFile(join(root, 'events.jsonl'), [
      JSON.stringify({ id: 'ev_01JD0000000000000000000001', v: 1, ts: new Date(baseTs).toISOString(), day: 1, stage: 1, type: 'utterance', source: 'tool', text: '赤道仪先按旧方案校准。', refs: [], verdict: null, confidence: 0.6, flags: [] }),
      JSON.stringify({ id: 'ev_01JD0000000000000000000002', v: 1, ts: new Date(baseTs + 7200_000).toISOString(), day: 1, stage: 1, type: 'revise', source: 'tool', text: '赤道仪改成周末新方案校准。', refs: ['ev_01JD0000000000000000000001'], verdict: 'refined', confidence: 0.8, flags: [] }),
    ].join('\n') + '\n', 'utf8')

    const ctx = fakeCtx()
    registerArchive(ctx, { root, enabled: true })
    registerNote(ctx, { root })
    const exec = { agent: { session: { id: 'room-rel', header: { cwd: root } } } }
    const res = await ctx.get('her_archive').execute({ query: '赤道仪' }, exec)
    assert.equal(res.ok, true)
    assert.match(res.text, /关联便条与当前判断：/)
    assert.match(res.text, /已接续至 #bb22/)
    assert.match(res.text, /现行修订/)

    const ops = searchOps({ notes: [noteOld], appointments: [] }, '赤道仪', { now: baseTs + 7200_000 })
    assert.equal(ops.length, 1)
    assert.match(ops[0], /→ 已接续至 #bb22/)

    const noteDesc = String(ctx.get('her_note')?.description ?? '')
    assert.match(noteDesc, /supersededBy/)
  })
})
