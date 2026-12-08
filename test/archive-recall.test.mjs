// 档案检索考卷：正题找得回、换词也找得回、负题不假命中、通用词不刷屏。
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { runArchiveEval } from '../tools/archive-recall.mjs'

test('档案检索考卷（合成语料）', async () => {
  const r = await runArchiveEval()
  assert.equal(r.ok, true, r.failures.join('；'))
  assert.equal(r.frameCount >= 120, true)
  assert.equal(r.positives, 10)
  assert.equal(r.recall5, 1)
})
