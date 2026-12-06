import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { registerCapture } from '../lib/capture.js'
import { appendEvent, readEvents, writeConfig } from '../lib/store.js'
import { normalizeConfig } from '../lib/settings.js'
import { deriveSelf } from '../lib/derive.js'
import { countAnchors, normalizeReviewAt, pinnedBeliefs } from '../lib/pin.js'
import { soulCard } from '../lib/soul.js'
import { validateEvent } from '../lib/schema.js'

async function withRoot(fn) {
  const root = await mkdtemp(join(tmpdir(), 'fish-pin-'))
  try {
    return await fn(root)
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }
}

function fakeCtx() {
  const regs = new Map()
  return {
    regs,
    tools: {
      register(spec) {
        regs.set(spec.name, spec)
        return () => regs.delete(spec.name)
      },
    },
  }
}

async function seed(root) {
  return appendEvent(
    { type: 'utterance', text: '先把这句话放在这里，给后面的判断当依据。' },
    { day: 1, stage: 1, source: 'system' },
    root,
  )
}

test('reviewAt 只认真实日期：空串合法，坏格式与不存在的日期都拒', () => {
  assert.equal(normalizeReviewAt(''), '')
  assert.equal(normalizeReviewAt(null), '')
  assert.equal(normalizeReviewAt('2026-12-31'), '2026-12-31')
  assert.equal(normalizeReviewAt('2026-02-30'), null)
  assert.equal(normalizeReviewAt('2026/12/31'), null)
})

test('pin 只能立在 hold + 真 refs 上；pin:false 只能摘，不能新写', async () => {
  await withRoot(async (root) => {
    const ctx = fakeCtx()
    registerCapture(ctx, { root })
    const tool = ctx.regs.get('growth_commit')
    const s = await seed(root)

    const noHold = await tool.execute({ type: 'utterance', text: '我觉得这样。', stand: 'view', pin: true, refs: [s.id] })
    assert.equal(noHold.ok, false)
    assert.match(noHold.note, /我认下/)

    const noRef = await tool.execute({ type: 'utterance', text: '我觉得这样。', stand: 'hold', pin: true })
    assert.equal(noRef.ok, false)
    assert.match(noRef.note, /ev_/)

    const unpinNew = await tool.execute({ type: 'utterance', text: '我觉得这样。', pin: false, refs: [s.id] })
    assert.equal(unpinNew.ok, false)
    assert.match(unpinNew.note, /revise/)

    const badDate = await tool.execute({
      type: 'utterance', text: '我觉得这样。', stand: 'hold', pin: true, refs: [s.id], reviewAt: '2026-02-30',
    })
    assert.equal(badDate.ok, false)
    assert.match(badDate.note, /YYYY-MM-DD/)
  })
})

test('20 条锚是硬上限：第 21 条拒绝；摘一条后可以再加', async () => {
  await withRoot(async (root) => {
    await writeConfig(normalizeConfig({ soul: { enabled: true } }), root)
    const ctx = fakeCtx()
    registerCapture(ctx, { root })
    const tool = ctx.regs.get('growth_commit')
    const s = await seed(root)
    const ids = []
    for (let i = 1; i <= 20; i++) {
      const out = await tool.execute({
        type: 'utterance',
        text: `这是第 ${i} 条我认下的判断。`,
        stand: 'hold',
        pin: true,
        refs: [s.id],
        reviewAt: i === 1 ? '2026-12-31' : undefined,
      })
      assert.equal(out.ok, true, `第 ${i} 条应该能立`)
      ids.push(out.id)
    }
    const { events } = await readEvents(root)
    const model = deriveSelf(events, { day: 1 })
    assert.equal(countAnchors(model), 20)
    assert.equal(pinnedBeliefs(model)[0].reviewAt, '2026-12-31')

    const over = await tool.execute({
      type: 'utterance', text: '第 21 条。', stand: 'hold', pin: true, refs: [s.id],
    })
    assert.equal(over.ok, false)
    assert.match(over.note, /20/)

    const unpin = await tool.execute({
      type: 'revise', text: '第一条我不再当锚了。', refs: [ids[0]], pin: false,
    })
    assert.equal(unpin.ok, true)
    const after = deriveSelf((await readEvents(root)).events, { day: 1 })
    assert.equal(countAnchors(after), 19)

    const again = await tool.execute({
      type: 'utterance', text: '补一条新的。', stand: 'hold', pin: true, refs: [s.id],
    })
    assert.equal(again.ok, true)
    const final = deriveSelf((await readEvents(root)).events, { day: 1 })
    assert.equal(countAnchors(final), 20)
  })
})

test('schema 直接拒绝不成立锚的写法', async () => {
  await withRoot(async (root) => {
    const s = await seed(root)
    assert.throws(
      () => validateEvent({ type: 'utterance', text: '我觉得这样。', stand: 'view', pin: true, refs: [s.id] }),
      /锚只能立在/,
    )
    assert.throws(
      () => validateEvent({ type: 'utterance', text: '我觉得这样。', stand: 'hold', pin: true }),
      /refs/,
    )
    assert.throws(
      () => validateEvent({ type: 'utterance', text: '我觉得这样。', stand: 'hold', pin: true, refs: [s.id], reviewAt: '2026-02-30' }),
      /YYYY-MM-DD/,
    )
  })
})

test('her_soul mode=anchor 只摆锚，带依据与重看时间，不碰普通摘要', async () => {
  await withRoot(async (root) => {
    await writeConfig(normalizeConfig({ soul: { enabled: true } }), root)
    const ctx = fakeCtx()
    registerCapture(ctx, { root })
    const tool = ctx.regs.get('growth_commit')
    const s = await seed(root)
    await tool.execute({
      type: 'utterance', text: '我认下：晚上先回她的消息。', stand: 'hold', pin: true,
      refs: [s.id], reviewAt: '2026-12-31',
    })
    await tool.execute({
      type: 'utterance', text: '晚上先回她的消息，别拖到第二天。', stand: 'hold', pin: true,
      refs: [s.id],
    })
    await tool.execute({ type: 'utterance', text: '这是一条没立锚的看法。', stand: 'view' })

    const card = await soulCard(root, { mode: 'anchor' })
    assert.equal(card.enabled, true)
    assert.equal(card.counts.anchors, 2)
    assert.match(card.text, /锚/)
    assert.match(card.text, /依据/)
    assert.match(card.text, /重看/)
    assert.match(card.text, /2026-12-31/)
    assert.doesNotMatch(card.text, /没立锚的看法/)
  })
})
