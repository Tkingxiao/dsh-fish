#!/usr/bin/env node
/** C2: pinned main / previous rules / exact PR194 / zero-dependency BM25 ablations. */
import assert from 'node:assert/strict'
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs'
import { dirname, resolve, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { loadSuite200 } from './recall-suite-200.mjs'
import { verifySnapshot } from './recall-snapshot.mjs'
import { readJson, sha256, runSuite, summarize, compareRows } from './recall-eval.mjs'

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const argv = process.argv.slice(2)
const arg = (name, fallback = '') => argv.includes(name) ? argv[argv.indexOf(name) + 1] : fallback
const suiteFile = join(ROOT, 'tools/recall-cases-200.json')
const freezeFile = join(ROOT, 'tools/recall-cases-200.freeze.json')
const sealFile = join(ROOT, 'tools/recall-candidate-200.freeze.json')
const suite = loadSuite200(suiteFile)
if (argv.includes('--freeze')) {
  assert.ok(!existsSync(freezeFile), 'Do not overwrite a completed experiment')
  writeFileSync(freezeFile, JSON.stringify({ version: 1, frozenOn: '2026-12-03', hashes: suite.hashes,
    regression: 100, development: 50, holdout: 50, newScenarioClusters: 50,
    ...suite.provenance }, null, 2) + '\n')
  console.log('Frozen C2: 200 questions, previous 100 unchanged, 50 new development / 50 new holdout.')
  process.exit(0)
}
assert.deepEqual(readJson(freezeFile).hashes, suite.hashes, 'Dataset changed after freezing')
process.env.TZ = suite.timezone
const split = arg('--split', 'development')
assert.ok(['development', 'holdout', 'regression', 'all'].includes(split), 'Unknown split')

const sourceFiles = ['lib/recall.js', 'lib/recall-query.js', 'lib/recall-rank.js', 'lib/recall-index.js',
  'tools/recall-compare-200.mjs', 'tools/recall-suite-200.mjs', 'tools/recall-eval.mjs', 'tools/recall-snapshot.mjs']
const sourceHashes = () => Object.fromEntries(sourceFiles.map((f) => [f, sha256(readFileSync(join(ROOT, f)))]))
if (argv.includes('--seal')) {
  assert.ok(!existsSync(sealFile), 'Do not reseal after viewing holdout results')
  writeFileSync(sealFile, JSON.stringify({ sealedOn: '2026-12-03', sources: sourceHashes(), hashes: suite.hashes,
    protocol: 'Sealed after development, before retrieving new holdout scores. Author-created synthetic diagnostic, not independent blind validation.' }, null, 2) + '\n')
  console.log('Sealed C2 candidate before opening new holdout scores.')
  process.exit(0)
}
if (split === 'all' || split === 'holdout') {
  const seal = readJson(sealFile)
  assert.deepEqual(seal.sources, sourceHashes(), 'Candidate or examiner changed after seal')
  assert.deepEqual(seal.hashes, suite.hashes)
}
const modules = {}
for (const [name, flag, pin] of [
  ['official', '--baseline', 'officialCommit'], ['rules', '--rules', 'rulesCommit'], ['pr194', '--pr194', 'pr194Commit'],
]) {
  assert.ok(arg(flag), `${flag} <pristine checkout> is required`)
  const root = resolve(arg(flag))
  verifySnapshot(ROOT, root, suite.provenance[pin])
  modules[name] = { root, recall: await import(pathToFileURL(join(root, 'lib/recall.js')).href) }
}
const candidate = await import(pathToFileURL(join(ROOT, 'lib/recall.js')).href)
const modernIndex = await import('../lib/recall-index.js')
const oldIndex = await import(pathToFileURL(join(modules.pr194.root, 'lib/recall-index.js')).href)
const oldRank = await import(pathToFileURL(join(modules.pr194.root, 'lib/recall-rank.js')).href)
const oldIndexes = Object.fromEntries(Object.entries(suite.corpora).map(([name, events]) => [name,
  oldIndex.buildIndex(events, { tokenize: (t) => oldRank.v2Tokens(t, modules.pr194.recall.tokensOf), now: suite.now })]))
const indexes = Object.fromEntries(Object.entries(suite.corpora).map(([name, events]) => [name,
  modernIndex.buildIndex(events, { surface: candidate.recallSurfaceOf })]))
suite.solidByCorpus = Object.fromEntries(Object.entries(suite.corpora).map(([name, events]) =>
  [name, [...modules.official.recall.solidIdsOf(events, 30)]]))
const cases = suite.cases.filter((c) => split === 'all' || c.cohort === split)
suite.asOf = argv.includes('--as-of') ? suite.now : undefined
const engines = {
  official: (events, q, o) => modules.official.recall.searchEvents(events, q, o),
  rules: (events, q, o) => modules.rules.recall.searchEvents(events, q, o),
  pr194: (events, q, o, corpus) => modules.pr194.recall.searchEvents(events, q, { ...o, ranking: 'v2', index: oldIndexes[corpus] }),
  bm25: (events, q, o, corpus) => candidate.searchEvents(events, q, { ...o, ranking: 'bm25', index: indexes[corpus] }),
  bm25Mmr: (events, q, o, corpus) => candidate.searchEvents(events, q, { ...o, ranking: 'bm25', index: indexes[corpus], mmr: true }),
}
const rows = {}
for (const [name, engine] of Object.entries(engines)) {
  rows[name] = cases.map((c) => ({ ...runSuite(suite, (events, q, o) => engine(events, q, o, c.corpus), [c])[0], cohort: c.cohort }))
}
const group = (predicate) => Object.fromEntries(Object.entries(rows).map(([name, values]) => [name, summarize(values.filter(predicate))]))
const payload = {
  protocol: 'C2-200-v1', date: '2026-12-03', split, hashes: suite.hashes, sources: sourceHashes(),
  commits: suite.provenance, clock: new Date(suite.now).toISOString(), timezone: suite.timezone,
  cutoffMode: suite.asOf === undefined ? 'existing API; no asOf' : 'optional asOf, unsupported by main and PR194',
  note: 'Identical events, query, clock, kind, days, solid IDs and limit=5. PR194 uses its original v2Tokens/buildIndex/MMR. Candidate index covers the same eligible search surface as scoring. No model, private data or answer generation.',
  overall: group(() => true), regression: group((r) => r.cohort === 'regression'),
  development: group((r) => r.cohort === 'development'), holdout: group((r) => r.cohort === 'holdout'),
  byFamily: Object.fromEntries([...new Set(cases.map((c) => c.family))].map((f) => [f, group((r) => r.family === f)])),
  comparisons: Object.fromEntries(['official', 'rules', 'pr194', 'bm25'].map((name) => [name, compareRows(rows[name], rows.bm25Mmr)])),
  rows,
}
if (arg('--output')) {
  const output = resolve(arg('--output'))
  assert.ok(!output.startsWith(ROOT + '\\') && !output.startsWith(ROOT + '/'), 'Keep raw exports outside the source/package tree')
  mkdirSync(dirname(output), { recursive: true })
  writeFileSync(output, JSON.stringify(payload, null, 2) + '\n')
}
for (const [name, s] of Object.entries(payload.overall)) {
  console.log(`${name}: strict ${s.passed}/${s.total}; Hit@5 ${s.hit}/${s.positive}; MRR ${s.mrrAt5?.toFixed(4)}; forbidden ${s.allCasesWithForbidden}`)
}
if (argv.includes('--failures')) for (const [name, values] of Object.entries(rows)) {
  for (const row of values.filter((r) => !r.passed)) console.log(`FAIL ${name} ${row.id}: ${row.got.join(',') || '(empty)'}`)
}
