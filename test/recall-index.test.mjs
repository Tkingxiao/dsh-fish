// @ts-check
/**
 * recall-index.test.mjs —— 索引头（2026-12-03）
 *
 * 它守的是「索引只是派生品」这条：删了、坏了、被换了，都只能让召回慢一次，
 * 不能让她少记一条，也不能让 df 悄悄变成另一个口径。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
  buildIndex, extendIndex, emptyIndex, eventsFingerprint, readIndex, writeIndex, ensureIndex,
  indexFile, idfOf, lengthNorm, RECALL_INDEX_VERSION,
} from '../lib/recall-index.js'
import { tokensOf } from '../lib/recall.js'

const tok = (t) => tokensOf(t)
const ev = (id, text, extra = {}) => ({
  id, text, type: 'utterance', ts: '2026-12-01T00:00:00.000Z', ...extra,
})

async function withRoot(fn) {
  const root = await mkdtemp(join(tmpdir(), 'fish-idx-'))
  try { return await fn(root) } finally { await rm(root, { recursive: true, force: true }) }
}

test('建索引：条数、平均长度、df 都是全库口径', () => {
  const events = [ev('a', '熬夜'), ev('b', '熬夜 熬夜'), ev('c', '今天很好')]
  const idx = buildIndex(events, { tokenize: tok })
  assert.equal(idx.v, RECALL_INDEX_VERSION)
  assert.equal(idx.count, 3)
  assert.equal(idx.docs.get('a').len, 2, '长度按字符数')
  assert.equal(idx.df.get('熬夜'), 2, 'df 是「出现在几条文档里」，不是出现次数')
  assert.ok(idx.avgdl > 0)
  assert.equal(idx.fingerprint, eventsFingerprint(events))
})

test('增量：只处理 count 之后的事件，累计量正确', () => {
  const first = [ev('a', '熬夜'), ev('b', '今天很好')]
  const idx = buildIndex(first, { tokenize: tok })
  const before = idx.count
  extendIndex(idx, [...first, ev('c', '熬夜 难受')], { tokenize: tok })
  assert.equal(idx.count, 3)
  assert.equal(idx.df.get('熬夜'), 2)
  assert.equal(idx.df.get('难受'), 1, '只在新增那条里出现的词，df 必须是 1')
  assert.ok(idx.count > before)
})

test('指纹：条数或首尾 id 一变就不同（被换掉/截断都认得出）', () => {
  const a = [ev('a', 'x'), ev('b', 'y')]
  assert.equal(eventsFingerprint(a), eventsFingerprint([...a]))
  assert.notEqual(eventsFingerprint(a), eventsFingerprint([ev('a2', 'x'), ev('b', 'y')]))
  assert.notEqual(eventsFingerprint(a), eventsFingerprint([ev('a', 'x')]))
  assert.equal(eventsFingerprint([]), '0::')
})

test('落盘往返：写进去读回来形状一致；坏档读成 null 而不是抛', async () => {
  await withRoot(async (root) => {
    const events = [ev('a', '熬夜'), ev('b', '今天很好')]
    const idx = buildIndex(events, { tokenize: tok })
    await writeIndex(root, idx)
    const back = await readIndex(root, events)
    assert.ok(back)
    assert.equal(back.count, 2)
    assert.equal(back.df.get('熬夜'), 1)
    assert.equal(back.docs.get('a').len, 2)

    await writeFile(indexFile(root), '{坏档', 'utf8')
    assert.equal(await readIndex(root, events), null, '坏档当没有，不抛')
  })
})

test('ensureIndex：第一次建并落盘，第二次复用，长了一条就增量', async () => {
  await withRoot(async (root) => {
    const events = [ev('a', '熬夜')]
    const r1 = await ensureIndex(root, events, { tokenize: tok })
    assert.equal(r1.persisted, true)
    const raw = JSON.parse(await readFile(indexFile(root), 'utf8'))
    assert.equal(raw.v, RECALL_INDEX_VERSION)
    assert.equal(raw.count, 1)

    const r2 = await ensureIndex(root, events, { tokenize: tok })
    assert.equal(r2.persisted, false, '指纹没变就不重写')
    assert.equal(r2.index.count, 1)

    const grown = [...events, ev('b', '今天很好')]
    const r3 = await ensureIndex(root, grown, { tokenize: tok })
    assert.equal(r3.index.count, 2)
    assert.equal(r3.index.df.get('熬夜'), 1)
  })
})

test('idf：罕见词权重高于常见词，且压在 [0.6, 1.0] 内', () => {
  const events = [ev('a', '常见'), ev('b', '常见'), ev('c', '常见'), ev('d', '罕见')]
  const idx = buildIndex(events, { tokenize: tok })
  const rare = idfOf(idx, '罕见')
  const common = idfOf(idx, '常见')
  assert.ok(rare > common, `罕见(${rare}) 应大于常见(${common})`)
  for (const v of [rare, common, idfOf(idx, '从没出现过')]) {
    assert.ok(v >= 0.6 - 1e-9 && v <= 1 + 1e-9, `越界: ${v}`)
  }
  assert.equal(idfOf(emptyIndex(), 'x'), 1)
})

test('长度归一化：长文档系数大于 1，短文档小于 1，空索引为 1', () => {
  const idx = buildIndex([ev('a', '一二三四五六七八九十'), ev('b', '一二')], { tokenize: tok })
  assert.ok(lengthNorm(idx, 20) > 1)
  assert.ok(lengthNorm(idx, 1) < 1)
  assert.equal(lengthNorm(emptyIndex(), 5), 1)
})
