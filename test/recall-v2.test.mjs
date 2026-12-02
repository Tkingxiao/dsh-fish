// @ts-check
/**
 * recall-v2.test.mjs —— 召回 v2（2026-12-03）
 *
 * 三条硬要求：
 *   1. **兼容**：不显式要 v2 时，结果与老算法逐条一致；传了索引也不能影响老路径。
 *   2. **可解释**：BM25 的 tf 与长度归一化各自能被单独验证（不是「感觉更准」）。
 *   3. **去冗余**：同一句话写三遍不该占满 8 条。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'

import { searchEvents, tokensOf } from '../lib/recall.js'
import { buildIndex } from '../lib/recall-index.js'
import { v2Tokens, segmentWords, phraseHits, phrasePairsOf, bm25Tf, mmrSelect } from '../lib/recall-rank.js'

const now = Date.now()
const ev = (id, text, daysAgo = 0, type = 'utterance') => ({
  id, text, type, source: 'tool',
  ts: new Date(now - daysAgo * 86400000).toISOString(),
})
const ids = (r) => r.rows.map((x) => x.id)

test('兼容：不传 ranking 时与传索引无关；传索引不改变老路径结果', () => {
  const events = [ev('a', '熬夜'), ev('b', '今天很好'), ev('c', '熬夜 也很好')]
  const index = buildIndex(events, { tokenize: (t) => v2Tokens(t, tokensOf) })
  const plain = searchEvents(events, '熬夜', { now })
  const withIdx = searchEvents(events, '熬夜', { now, index })
  assert.deepEqual(ids(withIdx), ids(plain), '老路径不该被索引影响')
  assert.equal(plain.timeline, false)
})

test('BM25：同一句里提到三次 > 提到一次；很长的文档被长度归一化压下去', () => {
  const events = [
    ev('a', '熬夜', 0),
    ev('b', '熬夜 熬夜 熬夜 今天很好', 0),
    ev('c', '今天看了很多东西也写了很多字顺便提一句熬夜这件事其实没什么特别的但是还是想说说', 0),
  ]
  const index = buildIndex(events, { tokenize: (t) => v2Tokens(t, tokensOf) })
  const v2 = searchEvents(events, '熬夜', { now, ranking: 'v2', index, mmr: false })
  assert.equal(v2.rows[0].id, 'b', 'tf 高的排第一')
  assert.ok(ids(v2).indexOf('c') > ids(v2).indexOf('a'), '同样命中一次，长文档排在短文档后面')
})

test('短语邻近：顺序一致且挨得近的排前面', () => {
  const events = [
    ev('p2', '熬夜倒是没什么，只是不太想', 0),
    ev('p1', '我不想再熬夜了', 1),
  ]
  const index = buildIndex(events, { tokenize: (t) => v2Tokens(t, tokensOf) })
  const v2 = searchEvents(events, '不想 熬夜', { now, ranking: 'v2', index, mmr: false })
  assert.equal(v2.rows[0].id, 'p1')
})

test('词表：两字词被当成词切出来，覆盖不到的仍回退到二字切片', () => {
  const words = segmentWords('我不想再熬夜了')
  assert.ok(words.includes('不想'), `实际: ${words.join('/')}`)
  assert.ok(words.includes('熬夜'))
  const toks = v2Tokens('我不想再熬夜了', tokensOf)
  assert.ok(toks.includes('熬夜'))
  assert.ok(toks.includes('不想'))
  // 词表没覆盖的长串，仍然走 tokensOf（整串 + 二字切片）
  const plain = v2Tokens('量子纠缠态', tokensOf)
  assert.ok(plain.includes('量子纠缠态'))
})

test('短语函数：窗口外的、顺序反了的不算命中', () => {
  const pairs = phrasePairsOf(['不想', '熬夜'])
  assert.deepEqual(pairs, [['不想', '熬夜']])
  assert.equal(phraseHits('我不想再熬夜', pairs), 1)
  assert.equal(phraseHits('熬夜之后才不想', pairs), 0, '顺序反了不算')
  assert.equal(phraseHits('不想' + '啊'.repeat(40) + '熬夜', pairs), 0, '隔太远不算')
})

test('BM25 tf 饱和：次数越多分越高，但有上界', () => {
  const n1 = bm25Tf(1, 1)
  const n3 = bm25Tf(3, 1)
  const n30 = bm25Tf(30, 1)
  assert.ok(n3 > n1)
  assert.ok(n30 > n3)
  assert.ok(n30 < 1.2 * (1 + 1), '不会无限涨')
})

test('MMR：四句几乎一样的，不该占满三条', () => {
  const items = [
    { rank: 10, text: '今天没熬夜' },
    { rank: 9, text: '今天没熬夜' },
    { rank: 8, text: '今天没熬夜' },
    { rank: 7, text: '今天没熬夜' },
    { rank: 6, text: '我去看了海' },
    { rank: 5, text: '我画了一张画' },
  ]
  const sim = (a, b) => (String(a) === String(b) ? 1 : 0)
  const picked = mmrSelect(items, 3, sim, { lambda: 0.7 })
  const texts = picked.map((x) => x.text)
  assert.equal(texts.length, 3)
  assert.ok(new Set(texts).size >= 2, `去重后应不止一种，实际: ${texts.join(' | ')}`)
})

test('MMR 集成：开 mmr 时，重复内容不会占满召回结果', () => {
  const events = [
    ev('d1', '今天没熬夜 真的 今天没熬夜', 0),
    ev('d2', '今天没熬夜 真的 今天没熬夜', 1),
    ev('d3', '今天没熬夜 真的 今天没熬夜', 2),
    ev('d4', '今天没熬夜 真的 今天没熬夜', 3),
    ev('x1', '熬夜之后我去看了海', 4),
    ev('x2', '熬夜以后画了一张画', 5),
  ]
  const index = buildIndex(events, { tokenize: (t) => v2Tokens(t, tokensOf) })
  const off = searchEvents(events, '熬夜', { now, ranking: 'v2', index, mmr: false, limit: 3 })
  const on = searchEvents(events, '熬夜', { now, ranking: 'v2', index, mmr: true, limit: 3 })
  assert.equal(ids(off).filter((id) => id.startsWith('d')).length, 3, '关掉 MMR 时前三都是重复的')
  assert.ok(ids(on).filter((id) => id.startsWith('x')).length >= 1, '打开 MMR 后应换进不重复的')
})
