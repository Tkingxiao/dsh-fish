/**
 * read-guard.test.mjs —— 只读工具也要认「这是不是她自己那条对话」
 *
 * 2026-12-07（用户 m02895 / m02896）：her_recall / her_stance / her_people / her_diary
 * 以前只靠工具面遮罩。遮罩 1.2.1 才发、子代理也不受它约束，别的屋子顺手调一下
 * 就能把她的旧事、立场、对人的判断和日记读出去。这里锁住四件事：
 *   1. 别的屋子：四个都拒，且话是「没翻」不是「没写」；
 *   2. 她自己那条（cwd 就在家里）：照读；
 *   3. 出门那条会话：照读（读的是她自己家的东西）；
 *   4. 请神那条会话：照读；
 *   5. 没有 exec 的旧调用点（单测、定时器）：照旧放行——1600 多条老用例全靠它。
 */
import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { registerRecall } from '../lib/recall.js'
import { registerHerStance } from '../lib/stance.js'
import { registerHerPeople } from '../lib/herpeople.js'
import { registerHerDiary } from '../lib/herdiary.js'
import { appendEvent, writeDaily } from '../lib/store.js'

const REFUSAL = /这次没有去读/
const READ_TOOLS = ['her_recall', 'her_stance', 'her_people', 'her_diary']

function readTools(root) {
  const got = {}
  const ctx = { tools: { register: (d) => { got[d.name] = d; return d } } }
  registerRecall(ctx, { root })
  registerHerStance(ctx, { root })
  registerHerPeople(ctx, { root })
  registerHerDiary(ctx, { root })
  return got
}

const asSession = (id, cwd) => ({ agent: { session: { id, header: { cwd } } } })

async function withRoot(fn) {
  const root = await mkdtemp(join(tmpdir(), 'fish-read-guard-'))
  try {
    return await fn(root)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
}

test('别的屋子调用四个只读工具：都拒，且说的是「没翻」', () =>
  withRoot(async (root) => {
    const other = await mkdtemp(join(tmpdir(), 'fish-elsewhere-'))
    try {
      const tools = readTools(root)
      for (const name of READ_TOOLS) {
        const out = await tools[name].execute({}, asSession('sess-other', other))
        assert.equal(out.found, false, `${name} 不该翻出东西`)
        assert.match(out.text, REFUSAL, `${name} 的拒绝话术应该是「没翻」`)
        assert.doesNotMatch(out.text, /没有落盘/, `${name} 不该复用写入的话术`)
      }
    } finally {
      await rm(other, { recursive: true, force: true })
    }
  }))

test('她自己那条对话：四个都照读', () =>
  withRoot(async (root) => {
    await appendEvent({ type: 'utterance', text: '今天把药放进包里了。' }, { day: 3, stage: 1, source: 'system' }, root)
    await writeDaily('diaryDir', '2026-12-06', '今天读完了《周易》里的一节。', root)
    const tools = readTools(root)
    const hers = asSession('sess-her', root)

    const recalled = await tools.her_recall.execute({ query: '药' }, hers)
    assert.equal(recalled.found, true)
    assert.doesNotMatch(recalled.text, REFUSAL)

    const diary = await tools.her_diary.execute({ date: '2026-12-06' }, hers)
    assert.equal(diary.found, true)
    assert.doesNotMatch(diary.text, REFUSAL)

    const stance = await tools.her_stance.execute({}, hers)
    assert.doesNotMatch(stance.text, REFUSAL)
    const people = await tools.her_people.execute({}, hers)
    assert.doesNotMatch(people.text, REFUSAL)
  }))

test('出门那条会话：读得到（人不在家，读的还是自己家的东西）', () =>
  withRoot(async (root) => {
    const other = await mkdtemp(join(tmpdir(), 'fish-outing-'))
    try {
      await writeDaily('diaryDir', '2026-12-06', '出门这天写的。', root)
      await writeFile(
        join(root, 'outings.json'),
        JSON.stringify({ outings: [{ sessionId: 'sess-out', status: 'active', cwd: other, startedAt: Date.now() }] }),
        'utf8',
      )
      const tools = readTools(root)
      const out = await tools.her_diary.execute({ date: '2026-12-06' }, asSession('sess-out', other))
      assert.doesNotMatch(out.text, REFUSAL)
      assert.equal(out.found, true)
    } finally {
      await rm(other, { recursive: true, force: true })
    }
  }))

test('请神那条会话：读得到（她被请到别人的对话里，仍翻自己的）', () =>
  withRoot(async (root) => {
    const other = await mkdtemp(join(tmpdir(), 'fish-possess-'))
    try {
      await writeFile(
        join(root, 'possessions.json'),
        JSON.stringify({ possessions: [{ sessionId: 'sess-pos', status: 'active', startedAt: Date.now() }] }),
        'utf8',
      )
      const tools = readTools(root)
      const stance = await tools.her_stance.execute({}, asSession('sess-pos', other))
      assert.doesNotMatch(stance.text, REFUSAL)
      const people = await tools.her_people.execute({}, asSession('sess-pos', other))
      assert.doesNotMatch(people.text, REFUSAL)
    } finally {
      await rm(other, { recursive: true, force: true })
    }
  }))

test('没有 exec 的旧调用点：照旧放行（单测、定时器都靠这条）', () =>
  withRoot(async (root) => {
    const tools = readTools(root)
    for (const name of READ_TOOLS) {
      const out = await tools[name].execute({})
      assert.doesNotMatch(String(out.text ?? ''), REFUSAL, `${name} 在没有 exec 时不该被拒`)
    }
  }))
