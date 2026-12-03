#!/usr/bin/env node
/** Synthetic disk bytes and elapsed time. Never opens a live fish data directory. */
import assert from 'node:assert/strict'
import { promises as fs } from 'node:fs'
import { dirname, join, resolve, relative, isAbsolute } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { performance } from 'node:perf_hooks'
import { gzipSync, gunzipSync } from 'node:zlib'
import { verifySnapshot } from './recall-snapshot.mjs'
import { searchEvents, recallSurfaceOf } from '../lib/recall.js'
import * as modern from '../lib/recall-index.js'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const arg = (name) => argv[argv.indexOf(name) + 1]
for (const name of ['--baseline', '--rules', '--pr194', '--output-dir']) assert.ok(argv.includes(name), `${name} required`)
const output = resolve(arg('--output-dir'))
const rel = relative(ROOT, output)
assert.ok(rel && (rel.startsWith('..') || isAbsolute(rel)), 'Keep generated ledgers outside the repository')
await fs.mkdir(output, { recursive: true })
const modules = {}
for (const [name, flag, pin] of [
  ['official', '--baseline', '9fcee9a0793b97c8aa2a5f997af8bf3d5211a91a'],
  ['rules', '--rules', '9eba365f3e8496b72b6d455d14966e35deba48cf'],
  ['pr194', '--pr194', '59f94aab2bad825a80def829ee8722edd830ba9a'],
]) {
  const root = resolve(arg(flag))
  verifySnapshot(ROOT, root, pin)
  modules[name] = { root, recall: await import(pathToFileURL(join(root, 'lib/recall.js')).href) }
}
const old = await import(pathToFileURL(join(modules.pr194.root, 'lib/recall-index.js')).href)
const rank = await import(pathToFileURL(join(modules.pr194.root, 'lib/recall-rank.js')).href)
const oldOptions = { tokenize: (t) => rank.v2Tokens(t, modules.pr194.recall.tokensOf) }
const options = { surface: recallSurfaceOf }
const NOW = Date.parse('2026-12-01T12:00:00+08:00')
const themes = ['装帧印刷', '陶器修复', '舞台灯光', '古琴保养', '摄影调色', '木刻拓印', '纸浆模型', '展厅布置']
const tasks = ['先检查电源再核对材料。', '把记录存进清单，等负责人确认。', '这次改用冷色灯，不改变原来的顺序。', '记下尺寸并拍照留证，完成后归档。']
export function performanceEvents(count) {
  return Array.from({ length: count }, (_, i) => {
    const type = i % 13 === 0 ? 'meta' : i % 7 === 0 ? 'voice' : 'utterance'
    const sentence = `${themes[i % themes.length]}，批次 ${i}，资料 asset-${i}.bin。${tasks[i % tasks.length]}`
    return { id: `perf-${String(i).padStart(22, '0')}`, ts: new Date(NOW - (count - i) * 60000).toISOString(), type,
      ...(type === 'voice' ? { who: { id: `qq:${i % 101}`, name: `参展者${i % 101}` } } : {}),
      text: type === 'meta' ? `maintenance-only: ${sentence}` : sentence + (i % 5 === 0 ? tasks.join('') : ''),
      ...(i % 11 === 0 ? { topic: '展览' } : {}) }
  })
}
async function time(fn) { const start = performance.now(); const value = await fn(); return { value, ms: performance.now() - start } }
function quantile(a, p) { const b = a.slice().sort((x, y) => x - y); return b[Math.min(b.length - 1, Math.floor(p * b.length))] }
async function latency(fn, samples = 15, warmups = 5) {
  const first = await time(fn)
  for (let i = 0; i < warmups; i++) await fn()
  const values = []
  for (let i = 0; i < samples; i++) values.push((await time(fn)).ms)
  return { firstMs: first.ms, p50Ms: quantile(values, .5), p95Ms: quantile(values, .95), samples }
}
const results = []
for (const count of [1000, 5000, 20000]) {
  const root = join(output, String(count))
  await fs.mkdir(root, { recursive: true })
  const events = performanceEvents(count)
  const ledger = join(root, 'events.synthetic.jsonl')
  await fs.writeFile(ledger, events.map((ev) => JSON.stringify(ev)).join('\n') + '\n')
  const oldRoot = join(root, 'pr194')
  const newRoot = join(root, 'improved')
  const oldBuild = await time(() => old.buildIndex(events, { ...oldOptions, now: NOW }))
  const newBuild = await time(() => modern.buildIndex(events, options))
  const oldWrite = await time(() => old.writeIndex(oldRoot, oldBuild.value))
  const newWrite = await time(() => modern.writeIndex(newRoot, newBuild.value))
  const oldBytes = await fs.readFile(old.indexFile(oldRoot))
  const newBytes = await fs.readFile(modern.indexFile(newRoot))
  const oldCompressed = join(root, 'pr194-control.json.gz')
  const newPlain = join(root, 'improved-control.json')
  await fs.writeFile(oldCompressed, gzipSync(oldBytes, { level: 6 }))
  await fs.writeFile(newPlain, gunzipSync(newBytes))
  const back = await modern.readIndex(newRoot)
  assert.deepEqual(back, newBuild.value)
  const queries = ['陶器修复', 'asset-817.bin', '参展者7说木刻拓印', '']
  const searches = {
    official: (q) => modules.official.recall.searchEvents(events, q, { now: NOW, limit: 5, solidIds: new Set() }),
    rules: (q) => modules.rules.recall.searchEvents(events, q, { now: NOW, limit: 5, solidIds: new Set() }),
    pr194: (q) => modules.pr194.recall.searchEvents(events, q, { now: NOW, limit: 5, solidIds: new Set(), ranking: 'v2', index: oldBuild.value }),
    bm25: (q) => searchEvents(events, q, { now: NOW, limit: 5, solidIds: new Set(), ranking: 'bm25', index: newBuild.value }),
    bm25Mmr: (q) => searchEvents(events, q, { now: NOW, limit: 5, solidIds: new Set(), ranking: 'bm25', mmr: true, index: newBuild.value }),
  }
  for (const query of queries) {
    assert.deepEqual(searchEvents(events, query, { now: NOW, ranking: 'bm25', index: back, mmr: true }),
      searchEvents(events, query, { now: NOW, ranking: 'bm25', index: newBuild.value, mmr: true }))
  }
  const timings = []
  for (let i = 0; i < queries.length; i++) {
    const row = { query: queries[i] }
    // Rotate engine order so one engine does not always receive the first warmup slot.
    const names = Object.keys(searches)
    const order = names.slice(i).concat(names.slice(0, i))
    for (const name of order) row[name] = await latency(() => searches[name](queries[i]))
    timings.push(row)
  }
  const loads = {
    pr194: await latency(() => old.readIndex(oldRoot, events), 7, 2),
    improved: await latency(() => modern.readIndex(newRoot), 7, 2),
  }
  const reuse = {
    pr194: await latency(() => old.ensureIndex(oldRoot, events, oldOptions), 7, 2),
    improved: await latency(() => modern.ensureIndex(newRoot, events, options), 7, 2),
  }
  const grown = [...events, { id: 'append-event', ts: new Date(NOW).toISOString(), type: 'utterance', text: '陶器修复完成，交给前台。' }]
  let oldCalls = 0
  let newCalls = 0
  const oldAppend = await time(() => old.ensureIndex(oldRoot, grown, { tokenize: (t) => { oldCalls++; return oldOptions.tokenize(t) } }))
  const newAppend = await time(() => modern.ensureIndex(newRoot, grown, { surface: (ev) => { newCalls++; return recallSurfaceOf(ev) } }))
  assert.equal(newAppend.value.mode, 'append')
  assert.equal(newCalls, 1)
  assert.deepEqual(newAppend.value.index, modern.buildIndex(grown, options))
  const size = async (path) => (await fs.stat(path)).size
  const bytes = { ledger: await size(ledger), pr194Json: oldBytes.length,
    pr194GzipControl: await size(oldCompressed), improvedJsonControl: await size(newPlain), improvedGzip: newBytes.length }
  const row = { events: count, eligible: newBuild.value.docCount, bytes,
    buildMs: { pr194: oldBuild.ms, improved: newBuild.ms },
    writeMs: { pr194: oldWrite.ms, improved: newWrite.ms }, loads, reuse,
    append: { pr194Ms: oldAppend.ms, improvedMs: newAppend.ms, pr194Tokenized: oldCalls, improvedTokenized: newCalls }, timings }
  results.push(row)
  console.log(`${count}: ledger ${(bytes.ledger / 1e6).toFixed(3)} MB; PR194 ${(bytes.pr194Json / 1e6).toFixed(3)} MB; same JSON gzip ${(bytes.pr194GzipControl / 1e6).toFixed(3)} MB; improved ${(bytes.improvedGzip / 1e6).toFixed(3)} MB; append tokenized ${oldCalls} -> ${newCalls}`)
}
await fs.writeFile(join(output, 'results.json'), JSON.stringify({ date: '2026-12-03', units: 'MB = 1000000 bytes',
  note: 'Synthetic ledgers only; 15 warm query samples/5 warmups, rotated engine order. Build/write/append are single observations, not stable latency estimates. OS page cache is not flushed; loads are not physical cold disk benchmarks. In-process query excludes ledger IO, derivation and tool rendering. Safe prefix verification and gzip IO are included in improved reuse/append; append tokenizes only the new row but hashes the old prefix and rewrites the compressed header. No RSS/heap or embedding storage claim.',
  results }, null, 2) + '\n')
