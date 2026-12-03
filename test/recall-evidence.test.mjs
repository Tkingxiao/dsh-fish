import test from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync, readdirSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { searchEvents, registerRecall } from '../lib/recall.js'
import { literalPattern, speakerScopeOf } from '../lib/recall-query.js'
import { appendEvent } from '../lib/store.js'
import { loadSuite, sha256, scoreCase, compareRows } from '../tools/recall-eval.mjs'

const NOW = Date.parse('2026-12-01T12:00:00+08:00')
const event = (id, text, extra = {}) => ({ id, text, ts: '2026-11-25T10:00:00+08:00', type: 'utterance', ...extra })
const ids = (events, query, options = {}) => searchEvents(events, query, { now: NOW, ...options }).rows.map((r) => r.id)

test('named speaker comes from who, not a mention in someone else\'s words', () => {
  const events = [event('said', '风筝线放在这里。', { type: 'voice', who: { id: 'qq:11', name: '夏禾' } }), event('mention', '夏禾 风筝线只是两个词。')]
  assert.deepEqual(ids(events, '夏禾说风筝线'), ['said'])
})

test('explicit speaker ID distinguishes two people with the same name', () => {
  const events = [event('a', '围棋用黑子。', { type: 'voice', who: { id: 'qq:11', name: '夏禾' } }), event('b', '围棋用白子。', { type: 'voice', who: { id: 'qq:110', name: '夏禾' } })]
  assert.deepEqual(ids(events, 'qq:11 围棋'), ['a'])
  assert.deepEqual(new Set(ids(events, '夏禾 围棋')), new Set(['a', 'b']))
})

test('stable speaker ID links old nicknames without merging distinct IDs', () => {
  const events = [event('a', '邮票在信封里。', { type: 'voice', who: { id: 'qq:11', name: '夏禾' } }), event('b', '我换了昵称。', { type: 'voice', who: { id: 'qq:11', name: '夏雨' } }), event('c', '邮票不在这里。', { type: 'voice', who: { id: 'qq:12', name: '夏禾' } })]
  assert.deepEqual(ids(events, '夏雨说邮票'), ['a'])
})

test('names embedded in other words do not become speaker constraints', () => {
  assert.equal(speakerScopeOf([event('a', '文字', { who: { id: 'qq:11', name: '小月' } })], '小月亮'), null)
})

test('self attribution keeps original query words and excludes echoed quotations', () => {
  const events = [event('self', '我说过不想再折纸了。'), event('quote', '我说过不想折纸，这是别人的话。', { type: 'voice' })]
  assert.deepEqual(ids(events, '我说过不想折纸'), ['self'])
})

test('a named speaker with no relevant statement does not fall back to another speaker', () => {
  const events = [event('a', '柚子很好吃。', { type: 'voice', who: { id: 'qq:11', name: '夏禾' } }), event('b', '想去滑雪。')]
  assert.deepEqual(ids(events, '夏禾说滑雪'), [])
})

test('literal boundaries reject adjacent versions, file extensions and command prefixes', () => {
  for (const [query, exact, wrong] of [['1.4.8', '版本 1.4.8。', '版本 1.4.80。'], ['data.json', 'DATA.JSON', 'data.json.bak'], ['api/read', 'api/read', 'api/reader'], ['ERR_21', 'ERR_21', 'ERR_210']]) {
    assert.ok(literalPattern(query).test(exact))
    assert.ok(!literalPattern(query).test(wrong))
    assert.deepEqual(ids([event('ok', exact), event('bad', wrong)], query), ['ok'])
  }
})

test('literal regular expressions escape punctuation', () => {
  assert.ok(literalPattern('1.4.8').test('1.4.8'))
  assert.ok(!literalPattern('1.4.8').test('1x4x8'))
})

test('absent exact literal returns no prefix match', () => {
  assert.deepEqual(ids([event('wrong', 'settings.json.backup')], 'settings.json'), [])
})

test('exact identifier matching still reads names inside machine bookkeeping lines', () => {
  const events = [event('did', 'did:produce:mesh_build:ok:mesh_build:星星', { type: 'meta' }), event('seen', 'looked:BV1yy411c7mD', { type: 'meta' })]
  assert.deepEqual(ids(events, 'mesh_build'), ['did'])
  assert.deepEqual(ids(events, 'BV1yy411c7mD'), ['seen'])
})

test('asOf cuts future rows and future revision relations, including weights', () => {
  const events = [event('old', '紫藤灯架用木头。'), event('future', '紫藤灯架改成金属。', { type: 'revise', refs: ['old'], verdict: 'refuted', ts: '2026-12-02T10:00:00+08:00' })]
  const out = searchEvents(events, '紫藤灯架', { now: NOW, asOf: NOW })
  assert.deepEqual(out.rows.map((r) => r.id), ['old'])
  assert.equal(out.rows[0].later, undefined)
})

test('ranking now remains distinct from optional asOf for calendar-window compatibility', () => {
  const future = event('future', '玻璃杯', { ts: new Date(NOW + 1000).toISOString() })
  assert.deepEqual(ids([future], '玻璃杯'), ['future'])
  assert.deepEqual(ids([future], '玻璃杯', { asOf: NOW }), [])
})

test('soft windows fall back after an unrelated candidate, strict windows stay empty', () => {
  const events = [event('unrelated', '皮球在门后。'), event('target', '纸船放在窗边。', { ts: new Date(NOW - 1000).toISOString() })]
  assert.deepEqual(ids(events, '几天前纸船'), ['target'])
  assert.deepEqual(ids(events, '昨天下午纸船'), [])
})

test('plain timelines and topic lookup keep their existing behavior', () => {
  const events = [event('old', '一句话。', { topic: '雕塑' }), event('new', '又一句。', { ts: new Date(NOW - 1000).toISOString() })]
  assert.deepEqual(ids(events, ''), ['new', 'old'])
  assert.deepEqual(ids(events, '雕塑'), ['old'])
})

test('her_recall uses evidence matching without creating an index file', async () => {
  const root = await mkdtemp(join(tmpdir(), 'fish-recall-evidence-'))
  try {
    await appendEvent({ type: 'voice', text: '萤火虫在草丛里。', who: { id: 'qq:11', name: '夏禾' } }, { source: 'system' }, root)
    let tool
    registerRecall({ tools: { register: (t) => { tool = t; return t } } }, { root })
    const out = await tool.execute({ query: '夏禾说萤火虫' })
    assert.equal(out.found, true)
    assert.match(out.text, /萤火虫在草丛里/)
    assert.ok(!readdirSync(root).includes('index'))
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})

test('100-case freeze preserves original bytes and disjoint scenario splits', () => {
  const suite = loadSuite(fileURLToPath(new URL('../tools/recall-cases-100.json', import.meta.url)))
  const frozen = JSON.parse(readFileSync(new URL('../tools/recall-cases-100.freeze.json', import.meta.url), 'utf8'))
  assert.deepEqual(suite.hashes, frozen.hashes)
  assert.equal(suite.hashes.original, sha256(readFileSync(new URL('../tools/recall-cases.json', import.meta.url))))
  assert.equal(suite.cases.filter((c) => c.split === 'development').length, 70)
})

test('scoring fails positives with a forbidden result even when expected ID is present', () => {
  const row = scoreCase({ id: 'score', family: 'positive', expect: ['right'], forbid: ['wrong'] }, { rows: [{ id: 'right' }, { id: 'wrong' }] })
  assert.equal(row.hit, true)
  assert.equal(row.passed, false)
})

test('scoring checks every required fact and linked correction', () => {
  const row = scoreCase({ id: 'score', family: 'multi_fact', expectAll: ['a', 'b'], expectLinks: ['c'] }, { rows: [{ id: 'a', later: { id: 'c' } }] })
  assert.equal(row.hit, true)
  assert.equal(row.hitAll, false)
  assert.equal(row.passed, false)
})

test('paired comparison counts wins, losses and unchanged failures separately', () => {
  const make = (id, passed) => ({ id, passed, got: [], links: [], rr: 0, firstOk: null, cluster: id })
  const result = compareRows([make('a', false), make('b', true), make('c', false)], [make('a', true), make('b', false), make('c', false)])
  assert.deepEqual([result.wins, result.losses, result.ties], [1, 1, 1])
  assert.equal(result.pairedPassDelta, 0)
})
