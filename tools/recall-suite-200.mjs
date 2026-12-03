/** Versioned C2 loader. The completed C1 protocol and frozen files stay unchanged. */
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { loadSuite, readJson, sha256 } from './recall-eval.mjs'

export function loadSuite200(file) {
  const data = readJson(file)
  const parent = loadSuite(resolve(dirname(file), data.extends))
  assert.equal(Date.parse(data.now), parent.now)
  assert.equal(data.timezone, parent.timezone)
  const events = []
  const added = []
  const clusters = new Set()
  for (const s of data.scenarios) {
    assert.ok(!clusters.has(s.id), 'Duplicate scenario')
    clusters.add(s.id)
    assert.ok(['development', 'holdout'].includes(s.split))
    assert.equal(s.cases.length, 2)
    const idOf = (id) => `${s.id}-${id}`
    for (const [id, type, text, extra = {}] of s.events) {
      events.push({ id: idOf(id), type, text, ts: '2026-11-26T09:00:00+08:00', ...extra,
        ...(extra.refs ? { refs: extra.refs.map(idOf) } : {}) })
    }
    const known = new Set(s.events.map(([id]) => id))
    s.cases.forEach((c, i) => {
      const item = { ...c, id: `${s.id}-q${i + 1}`, cluster: s.id, split: s.split,
        corpus: 'c2', cohort: s.split, original: false }
      for (const key of ['expect', 'expectAll', 'forbid', 'expectLinks', 'forbidLinks']) {
        if (c[key]) item[key] = c[key].map((id) => { assert.ok(known.has(id)); return idOf(id) })
      }
      if (c.expectFirst) { assert.ok(known.has(c.expectFirst)); item.expectFirst = idOf(c.expectFirst) }
      if (!['negative', 'noise'].includes(c.family)) assert.ok(item.expectFirst || item.expect?.length || item.expectAll?.length)
      added.push(item)
    })
  }
  assert.equal(clusters.size, 50)
  assert.equal(added.length, 100)
  assert.equal(added.filter((c) => c.split === 'development').length, 50)
  assert.equal(new Set(events.map((e) => e.id)).size, events.length)
  const cases = [...parent.cases.map((c) => ({ ...c, cohort: 'regression' })), ...added]
  assert.equal(cases.length, 200)
  assert.equal(new Set(cases.map((c) => c.id)).size, 200)
  return { ...parent, name: data.name, provenance: data.provenance, cases,
    corpora: { ...parent.corpora, c2: events },
    hashes: { ...parent.hashes, c2: sha256(readFileSync(file)) } }
}
