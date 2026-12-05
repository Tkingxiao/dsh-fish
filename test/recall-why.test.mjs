import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { searchEvents, renderRecall, registerRecall } from '../lib/recall.js'
import { appendEvent } from '../lib/store.js'

// 2026-12-06（用户 m06084）：why 是判断的按需第二行，不是每行主文。
// 这里只测「带出来 / 不默认带 / brief 不带 / 最多三条」，不测 why 的写入。

const NOW = Date.parse('2026-12-06T12:00:00+08:00')

function row(i, why) {
  return {
    id: `ev_01TESTWHY${String(i).padStart(15, '0')}`,
    type: 'utterance',
    text: `第${i}条判断：今天不熬夜。`,
    why,
    ts: new Date(NOW - i * 60_000).toISOString(),
  }
}

test('searchEvents 把 why 带进行里；没写过就是空串', () => {
  const events = [row(1, '因为昨晚熬到两点，今天头疼。'), row(2, '')]
  const { rows } = searchEvents(events, '不熬夜', { now: NOW })
  const withWhy = rows.find((r) => r.text.includes('第1条'))
  const without = rows.find((r) => r.text.includes('第2条'))
  assert.equal(withWhy.why, '因为昨晚熬到两点，今天头疼。')
  assert.equal(without.why, '')
})

test('renderRecall 默认不显示 why，withWhy 才加第二行', () => {
  const { rows } = searchEvents([row(1, '因为昨晚熬到两点，今天头疼。')], '不熬夜', { now: NOW })
  assert.doesNotMatch(renderRecall(rows), /为什么这么想/)
  const out = renderRecall(rows, { withWhy: true })
  assert.match(out, /为什么这么想：因为昨晚熬到两点，今天头疼。/)
})

test('brief 档不因为 withWhy 而拖出第二行', () => {
  const { rows } = searchEvents([row(1, '因为昨晚熬到两点，今天头疼。')], '不熬夜', { now: NOW })
  const out = renderRecall(rows, { withWhy: true, brief: true })
  assert.doesNotMatch(out, /为什么这么想/)
})

test('一次最多带三条 why', () => {
  const events = [1, 2, 3, 4].map((i) => row(i, `第${i}条的理由。`))
  const { rows } = searchEvents(events, '不熬夜', { now: NOW })
  const out = renderRecall(rows, { withWhy: true })
  assert.equal((out.match(/为什么这么想/g) || []).length, 3)
})

test('按编号取回时，withWhy 也按需带出 why', async () => {
  const root = await mkdtemp(join(tmpdir(), 'fish-recall-why-'))
  try {
    const ev = await appendEvent(
      { type: 'utterance', text: '今天不熬夜。', why: '因为昨晚熬到两点，今天头疼。' },
      { source: 'system' },
      root,
    )
    let tool
    registerRecall({ tools: { register: (t) => { tool = t; return t } } }, { root })
    const withWhy = await tool.execute({ id: ev.id, withWhy: true })
    assert.match(withWhy.text, /为什么这么想/)
    const plain = await tool.execute({ id: ev.id })
    assert.doesNotMatch(plain.text, /为什么这么想/)
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  }
})
