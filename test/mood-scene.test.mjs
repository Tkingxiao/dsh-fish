/**
 * mood-scene.test.mjs —— 心情与画面的守门测试（1.2.0，2026-12-05，用户 m02670 / m03806）
 *
 * 盯四件事：
 *   1. mood 只跟日记走；一天一条；不进 beliefs/身份，但 her_recall 能按 kind 翻到。
 *   2. scene 不混进普通回忆；只有 kind="scene" 才出现；长度/refs 有硬边界。
 *   3. 两者都不进 deriveSelf（不能变成判断，也不能被成长日算进去）。
 *   4. 开关关着时 scene 不写、mood 不接受。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, readFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { normalizeConfig } from '../lib/settings.js'
import { writeConfig, appendEvent, readEvents } from '../lib/store.js'
import { registerCapture } from '../lib/capture.js'
import { validateEvent } from '../lib/schema.js'
import { deriveSelf } from '../lib/derive.js'
import { searchEvents, renderRecall } from '../lib/recall.js'
import { normalizeMood, moodLine, MOOD_PRIMARY } from '../lib/mood.js'
import { registerScene, syncScene, writeScene } from '../lib/scene.js'

async function withRoot(fn) {
  const root = await mkdtemp(join(tmpdir(), 'fish-mood-'))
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

async function configFor(root, patch = {}) {
  const cfg = normalizeConfig({})
  cfg.diary.enabled = true
  cfg.mood.enabled = true
  cfg.scene.enabled = true
  Object.assign(cfg, patch)
  await writeConfig(cfg, root)
  return cfg
}

test('mood 认六类，主类必填、次类不能同主类', () => {
  assert.deepEqual(MOOD_PRIMARY, ['fear', 'want', 'anger', 'shame', 'relief', 'unsure'])
  assert.equal(normalizeMood({ primary: 'fear' }).primary, 'fear')
  assert.equal(normalizeMood({ primary: 'fear', secondary: 'want' }).secondary, 'want')
  assert.equal(normalizeMood({ primary: 'fear', secondary: 'fear' }), null)
  assert.equal(normalizeMood({ primary: '开心' }), null)
  assert.equal(moodLine({ primary: 'fear', note: '  怕他先走  ' }), '怕：怕他先走')
})

test('mood 事件必须带合法主类', () => {
  const e = validateEvent(
    { type: 'mood', text: '怕：怕他先走', mood: { primary: 'fear', note: '怕他先走' } },
    { day: '2026-12-05', source: 'system' },
  )
  assert.equal(e.type, 'mood')
  assert.equal(e.mood.primary, 'fear')
  assert.throws(
    () => validateEvent(
      { type: 'mood', text: '怕', mood: { primary: '开心' } },
      { day: '2026-12-05', source: 'system' },
    ),
    /心情要写清是哪一种/,
  )
})

test('diary 带 mood：写日记 + 落一条 mood 事件；同一天不重复落', async () => {
  await withRoot(async (root) => {
    await configFor(root)
    const ctx = fakeCtx()
    registerCapture(ctx, { root })
    const tool = ctx.regs.get('growth_commit')

    const one = await tool.execute({
      type: 'diary',
      text: '今天他走的时候，我把杯子放回桌角。',
      mood: { primary: 'fear', note: '怕他先走' },
    })
    assert.equal(one.ok, true)
    assert.match(one.note, /心情也记下了/)

    const { events } = await readEvents(root)
    const moods = events.filter((e) => e.type === 'mood')
    assert.equal(moods.length, 1)
    assert.equal(moods[0].mood.primary, 'fear')
    assert.equal(moods[0].text, '怕：怕他先走')

    const two = await tool.execute({
      type: 'diary',
      text: '还是那件事。',
      mood: { primary: 'want' },
    })
    assert.equal(two.ok, true)
    assert.match(two.note, /已经记过一次心情/)
    const after = (await readEvents(root)).events.filter((e) => e.type === 'mood')
    assert.equal(after.length, 1, '一天只落一条 mood')
  })
})

test('mood 不进 deriveSelf，但 her_recall kind=mood 能翻到', async () => {
  await withRoot(async (root) => {
    await configFor(root)
    await appendEvent(
      { type: 'mood', text: '怕：怕他先走', mood: { primary: 'fear', note: '怕他先走' } },
      { day: '2026-12-05', source: 'system' },
      root,
    )
    const { events } = await readEvents(root)
    const model = deriveSelf(events, { growthDays: 30 })
    assert.ok(!model.beliefs.some((b) => /怕他先走/.test(b.text)))
    assert.ok(!String(model.narrative ?? '').includes('怕他先走'))

    const plain = searchEvents(events, '先走', { now: Date.parse('2026-12-05T12:00:00+08:00') })
    assert.equal(plain.rows.length, 0, '默认不混进普通回忆')
    const hit = searchEvents(events, '先走', {
      now: Date.parse('2026-12-05T12:00:00+08:00'),
      kind: 'mood',
    })
    assert.equal(hit.rows.length, 1)
    assert.match(renderRecall(hit.rows), /\[心情\]/)
  })
})

test('scene：30–80 字、至少一条 refs；默认不混进普通回忆', async () => {
  await withRoot(async (root) => {
    await configFor(root)
    const seed = await appendEvent(
      { type: 'utterance', text: '他把杯子放在桌角，杯口朝外。' },
      { day: '2026-12-05', source: 'system' },
      root,
    )
    const short = await writeScene(root, { text: '杯子', refs: [seed.id], sessionId: 's' })
    assert.equal(short.ok, false)
    assert.match(short.note, /至少写 30 字/)

    const noRef = await writeScene(root, {
      text: '他把杯子放在桌角，杯口朝外，手指在杯沿上停了一下，又收回去了。',
      refs: [],
      sessionId: 's',
    })
    assert.equal(noRef.ok, false)
    assert.match(noRef.note, /refs/)

    const ok = await writeScene(root, {
      text: '他把杯子放在桌角，杯口朝外，手指在杯沿上停了一下，没说话，也没走。',
      refs: [seed.id],
      sessionId: 's',
    })
    assert.equal(ok.ok, true, ok.note)

    const { events } = await readEvents(root)
    const plain = searchEvents(events, '杯沿', { now: Date.parse('2026-12-05T12:00:00+08:00') })
    assert.equal(plain.rows.length, 0, 'scene 默认不出现')
    const hit = searchEvents(events, '杯沿', {
      now: Date.parse('2026-12-05T12:00:00+08:00'),
      kind: 'scene',
    })
    assert.equal(hit.rows.length, 1)
    assert.match(renderRecall(hit.rows), /\[画面\]/)

    const model = deriveSelf(events, { growthDays: 30 })
    assert.ok(!model.beliefs.some((b) => /杯沿/.test(b.text)))
  })
})

test('scene 开关关着不写；mood 开关关着只写日记、不收心情', async () => {
  await withRoot(async (root) => {
    const cfg = normalizeConfig({})
    cfg.diary.enabled = true
    cfg.mood.enabled = false
    cfg.scene.enabled = false
    await writeConfig(cfg, root)

    const seed = await appendEvent(
      { type: 'utterance', text: '他把杯子放在桌角。' },
      { day: '2026-12-05', source: 'system' },
      root,
    )
    const scene = await writeScene(root, {
      text: '他把杯子放在桌角，杯口朝外，手指在杯沿上停了一下。',
      refs: [seed.id],
      sessionId: 's',
    })
    assert.equal(scene.ok, false)
    assert.match(scene.note, /没开/)

    const ctx = fakeCtx()
    registerCapture(ctx, { root })
    const tool = ctx.regs.get('growth_commit')
    const mood = await tool.execute({
      type: 'diary',
      text: '今天没写什么。',
      mood: { primary: 'fear' },
    })
    assert.equal(mood.ok, true)
    assert.match(mood.note, /心情记录没开/)
    const { events } = await readEvents(root)
    assert.equal(events.filter((e) => e.type === 'mood').length, 0)
    assert.equal(events.filter((e) => e.type === 'meta' && /^diary:/.test(e.text)).length, 1)
    // 关着时坏值也不看，照写
    const bad = await tool.execute({ type: 'diary', text: '再写一句。', mood: { primary: '不认识' } })
    assert.equal(bad.ok, true)
  })
})

test('her_scene 注册时声明 output，DSH 不会以缺 output 拒绝', () => {
  const ctx = fakeCtx()
  try {
    registerScene(ctx, { root: 'C:/tmp/fish', enabled: true })
    const tool = ctx.regs.get('her_scene')
    assert.ok(tool, '开关开着时 her_scene 要挂上')
    assert.equal(typeof tool.output?.render, 'function', '必须声明 output.render')
    assert.equal(tool.output.schema?.type, 'object', 'output 要有对象 schema')
    assert.deepEqual(
      tool.output.render({}, { ok: true, id: 'ev_1', note: '记下了。' }),
      [{ type: 'text', text: '记下了。' }],
    )
  } finally {
    syncScene('', false)
  }
})

test('scene 至少 30 字、最多 80 字，超长不写', async () => {
  await withRoot(async (root) => {
    await configFor(root)
    const seed = await appendEvent(
      { type: 'utterance', text: '一句话。' },
      { day: '2026-12-05', source: 'system' },
      root,
    )
    const long = await writeScene(root, {
      text: '他把杯子放在桌角，杯口朝外，手指在杯沿上停了一下，然后又收回去，像在等一句话。'.repeat(3),
      refs: [seed.id],
      sessionId: 's',
    })
    assert.equal(long.ok, false)
    assert.match(long.note, /最多 80 字/)
  })
})
