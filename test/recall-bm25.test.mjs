import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, readFile, writeFile, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { gzipSync, gunzipSync } from 'node:zlib'
import { sparseTokens, sparseVector, termCounter, cosine, bm25Tf } from '../lib/recall-rank.js'
import { buildIndex, indexMatches, ensureIndex, encodeIndex, decodeIndex, writeIndex, readIndex, indexFile } from '../lib/recall-index.js'
import { recallSurfaceOf, searchEvents, registerRecall } from '../lib/recall.js'
import { appendEvent } from '../lib/store.js'
import { loadSuite200 } from '../tools/recall-suite-200.mjs'

const NOW = Date.parse('2026-12-01T12:00:00+08:00')
const event = (id, text, extra = {}) => ({ id, text, type: 'utterance', ts: new Date(NOW - 86400000).toISOString(), ...extra })
const options = { surface: recallSurfaceOf }
const search = (events, query, extra = {}) => searchEvents(events, query, { now: NOW, ranking: 'bm25', ...extra })
const ids = (out) => out.rows.map((r) => r.id)
async function withRoot(fn) {
  const root = await mkdtemp(join(tmpdir(), 'fish-bm25-test-'))
  try { return await fn(root) } finally { await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }) }
}

test('sparse lexical tokens preserve identifiers, CJK bigrams and single characters', () => {
  assert.deepEqual(sparseTokens('青花瓷 mesh.pack 雨'), ['青花', '花瓷', 'mesh.pack', '雨'])
  assert.equal(sparseVector('青花 青花').get('青花'), 2)
})

test('BM25 frequency saturates and length normalization is finite', () => {
  assert.equal(bm25Tf(0, 10, 10), 0)
  assert.ok(bm25Tf(5, 10, 10) < 5 * bm25Tf(1, 10, 10))
  assert.ok(bm25Tf(1, 10, 10) > bm25Tf(1, 100, 10))
  assert.equal(bm25Tf(1, 0, 0), 1)
})

test('sparse cosine measures lexical overlap and handles empty vectors', () => {
  const a = sparseVector('蓝染围巾')
  assert.ok(Math.abs(cosine(a, a) - 1) < 1e-12)
  assert.equal(cosine(a, sparseVector('铜版刻画')), 0)
  assert.equal(cosine(a, new Map()), 0)
})

test('query-coordinate counting agrees with sparse vectors without substring English hits', () => {
  const text = '青花青花 red credit red. red-red red 青花'
  const vector = sparseVector(text)
  const terms = ['青花', 'red', 'red-red', 'credit']
  const count = termCounter(terms)
  for (const t of terms) assert.equal(count(text, t), vector.get(t) ?? 0)
  assert.equal(count('哈哈哈', '哈哈'), 2)
})

test('index statistics use exactly the eligible scoring surface including topics and readable meta', () => {
  const events = [event('a', '一行字', { topic: '浮世绘' }), event('b', 'did:produce:page_build:ok:封面', { type: 'meta' }),
    event('c', 'audit: 浮世绘', { type: 'meta' }), event('d', 'Browser time zone for this request: Europe/Paris.', { type: 'heard' }),
    event('e', '浮世绘', { ts: 'broken' })]
  const index = buildIndex(events, options)
  assert.equal(index.count, 5)
  assert.equal(index.docCount, 2)
  assert.equal(index.df.get('浮世'), 1)
  assert.equal(index.df.get('page_build'), 1)
  assert.deepEqual(ids(search(events, '浮世绘', { index })), ['a'])
  assert.deepEqual(ids(search(events, 'page_build', { index })), ['b'])
})

test('compressed header roundtrip preserves complete retrieval rows and statistics without text', () => {
  const events = [event('a', '青铜器修复要用软布。'), event('b', '青铜器修复先登记。')]
  const index = buildIndex(events, options)
  const bytes = encodeIndex(index)
  const decoded = decodeIndex(bytes)
  assert.ok(decoded)
  assert.deepEqual(decoded, index)
  assert.deepEqual(search(events, '青铜器修复', { index: decoded, mmr: true }), search(events, '青铜器修复', { index, mmr: true }))
  assert.ok(!gunzipSync(bytes).toString().includes(events[0].text))
})

test('fingerprint detects changed middle content, identity, topic and timestamps', () => {
  const events = [event('a', '开头'), event('b', '装裱'), event('c', '末尾')]
  const index = buildIndex(events, options)
  assert.ok(indexMatches(index, structuredClone(events)))
  for (const patch of [{ text: '换了内容' }, { topic: '古画' }, { id: 'different' }, { ts: new Date(NOW).toISOString() }, { who: { id: 'qq:88' } }]) {
    const changed = structuredClone(events)
    Object.assign(changed[1], patch)
    assert.equal(indexMatches(index, changed), false)
  }
})

test('stale or foreign index is rebuilt before direct retrieval', () => {
  const old = [event('a', '花瓶在窗边。')]
  const index = buildIndex(old, options)
  const changed = [event('a', '木盒在桌面。')]
  assert.deepEqual(search(changed, '木盒', { index }), search(changed, '木盒'))
  assert.deepEqual(search(changed, '木盒', { index: { ...index, schema: 'wrong' } }), search(changed, '木盒'))
})

test('append actually tokenizes only new rows, reuse tokenizes none, rebuild matches append', async () => withRoot(async (root) => {
  let calls = 0
  const opts = { surface: (ev) => { calls++; return recallSurfaceOf(ev) } }
  const first = [event('a', '装帧先画封面。'), event('b', '装帧纸张到齐。')]
  assert.equal((await ensureIndex(root, first, opts)).mode, 'rebuild')
  assert.equal(calls, 2)
  calls = 0
  assert.equal((await ensureIndex(root, first, opts)).mode, 'reuse')
  assert.equal(calls, 0)
  const grown = [...first, event('c', '装帧结束。')]
  const appended = await ensureIndex(root, grown, opts)
  assert.equal(appended.mode, 'append')
  assert.equal(calls, 1)
  assert.deepEqual(appended.index, buildIndex(grown, options))
}))

test('same-length replacement and truncation rebuild persisted index', async () => withRoot(async (root) => {
  const events = [event('a', '泥塑'), event('b', '石刻'), event('c', '木雕')]
  await ensureIndex(root, events, options)
  const changed = [events[0], event('b', '剪纸'), events[2]]
  assert.equal((await ensureIndex(root, changed, options)).mode, 'rebuild')
  assert.equal((await ensureIndex(root, changed.slice(0, 1), options)).mode, 'rebuild')
}))

test('schema identity is required for persisted reuse', async () => withRoot(async (root) => {
  const events = [event('a', '丝绸染色')]
  await ensureIndex(root, events, options)
  assert.equal((await ensureIndex(root, events, { ...options, schema: 'next-tokenizer' })).mode, 'rebuild')
}))

test('corrupt or structurally inconsistent headers are discarded', () => {
  assert.equal(decodeIndex(Buffer.from('broken')), null)
  const index = buildIndex([event('a', '装订')], options)
  const data = JSON.parse(gunzipSync(encodeIndex(index)))
  for (const patch of [{ v: 0 }, { totalLen: 99999 }, { docs: [['a', 1, -1]] }, { df: [['装订', 5]] }, { count: -1 }]) {
    assert.equal(decodeIndex(gzipSync(JSON.stringify({ ...data, ...patch }))), null)
  }
})

test('bad disk header recovers and optional persistence can be disabled', async () => withRoot(async (root) => {
  const events = [event('a', '漆画')]
  const first = await ensureIndex(root, events, { ...options, persist: false })
  assert.equal(first.persisted, false)
  assert.equal(await readIndex(root), null)
  await writeIndex(root, first.index)
  await writeFile(indexFile(root), 'corrupt')
  assert.equal((await ensureIndex(root, events, options)).mode, 'rebuild')
  assert.ok((await stat(indexFile(root))).size > 0)
}))

test('unwritable index directory does not prevent an in-memory answer', async () => withRoot(async (root) => {
  await writeFile(join(root, 'index'), 'file blocks directory')
  const events = [event('a', '陶片拼接')]
  const result = await ensureIndex(root, events, options)
  assert.equal(result.persisted, false)
  assert.deepEqual(ids(search(events, '陶片', { index: result.index })), ['a'])
}))

test('MMR returns multiple facts from repeated statements and preserves source distinctions', () => {
  const events = Array.from({ length: 6 }, (_, i) => event(`d${i}`, '折扇骨架需要阴干。'))
  events.push(event('unique', '折扇骨架使用竹片。'))
  assert.ok(!ids(search(events, '折扇骨架', { limit: 5 })).includes('unique'))
  assert.ok(ids(search(events, '折扇骨架', { limit: 5, mmr: true })).includes('unique'))
  const voices = events.map((e, i) => ({ ...e, type: 'voice', who: { id: `qq:${i}` } }))
  assert.deepEqual(ids(search(voices, '折扇骨架', { limit: 5, mmr: true })), ids(search(voices, '折扇骨架', { limit: 5 })))
})

test('MMR cannot reorder timelines or explicit oldest/latest requests', () => {
  const events = Array.from({ length: 9 }, (_, i) => event(`e${i}`, '釉彩调配要先搅匀。', { ts: new Date(NOW - i * 60000).toISOString() }))
  for (const q of ['', '最早说釉彩调配', '最近一次说釉彩调配']) {
    assert.deepEqual(search(events, q, { mmr: true }), search(events, q, { mmr: false }))
  }
})

test('BM25 preserves speaker, identifier, kind, single-character and asOf constraints', () => {
  const events = [event('a', '绢本 overlay.json 雨', { type: 'voice', who: { id: 'qq:77', name: '简平' } }),
    event('b', '绢本 overlay.json.bak 雨'), event('c', '绢本', { ts: new Date(NOW + 1000).toISOString() })]
  assert.deepEqual(ids(search(events, '简平说绢本')), ['a'])
  assert.deepEqual(ids(search(events, 'overlay.json')), ['a'])
  assert.deepEqual(ids(search(events, '雨', { kind: 'voice' })), ['a'])
  assert.ok(!ids(search(events, '绢本', { asOf: NOW })).includes('c'))
})

test('a duplicate-ID corpus falls back to ordinary retrieval without throwing', () => {
  const events = [event('duplicate', '纸雕'), event('duplicate', '剪纸')]
  assert.deepEqual(search(events, '纸'), searchEvents(events, '纸', { now: NOW }))
})

test('indexed BM25 and rebuilt BM25 return identical complete rows on mixed constraints', () => {
  const events = [event('a', '拓片由青灰改为墨黑。'), event('b', '拓片不再公开。', { type: 'revise', refs: ['a'], verdict: 'refuted' }),
    event('c', '拓片放进木匣。', { type: 'heard', re: 'a' })]
  const index = decodeIndex(encodeIndex(buildIndex(events, options)))
  for (const query of ['拓片', '', '最早说拓片', '几天前拓片']) {
    for (const mmr of [true, false]) assert.deepEqual(search(events, query, { index, mmr }), search(events, query, { mmr }))
  }
})

test('her_recall can explicitly enable BM25 and creates only a derived compressed header', async () => withRoot(async (root) => {
  await appendEvent({ type: 'utterance', text: '草编提篮留在门口。' }, { source: 'system' }, root)
  let tool
  registerRecall({ tools: { register: (t) => { tool = t; return t } } }, { root, recallRanking: 'bm25', recallMmr: true })
  assert.equal((await tool.execute({ query: '草编提篮' })).found, true)
  assert.ok(await readIndex(root))
}))

test('200-question suite preserves C1 hashes, 50 intact new clusters and split counts', async () => {
  const suite = loadSuite200(fileURLToPath(new URL('../tools/recall-cases-200.json', import.meta.url)))
  const frozen = JSON.parse(await readFile(new URL('../tools/recall-cases-200.freeze.json', import.meta.url), 'utf8'))
  assert.deepEqual(suite.hashes, frozen.hashes)
  assert.equal(suite.cases.filter((c) => c.cohort === 'regression').length, 100)
  for (const cohort of ['development', 'holdout']) {
    assert.equal(suite.cases.filter((c) => c.cohort === cohort).length, 50)
    assert.equal(new Set(suite.cases.filter((c) => c.cohort === cohort).map((c) => c.cluster)).size, 25)
  }
})
