import test from 'node:test'
import assert from 'node:assert/strict'
import { runArchiveEvalV2 } from '../tools/archive-eval-v2.mjs'

test('archive eval v2：规模、质量门槛与过滤题', async () => {
  const report = await runArchiveEvalV2()
  assert.equal(report.frameCount, 3538)
  assert.ok(report.positives >= 120, `正题 ${report.positives}`)
  assert.equal(report.negatives, 10)
  assert.equal(report.noise, 5)
  assert.equal(report.filters, 4)
  assert.equal(report.falseHits.length, 0)
  assert.equal(report.filterFails.length, 0)
  assert.ok(report.recall5 >= 0.9, `R@5 ${report.recall5}`)
  assert.ok(report.mrr5 >= 0.7, `MRR@5 ${report.mrr5}`)
  assert.equal(report.ok, true, report.failures.join('；'))
})
