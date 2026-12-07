/**
 * regress-213-batch3.test.mjs —— 第三批（机制类 A 表）的回归
 *
 * 每一条对应审查报告 #213 里的一个确认项（2026-12-07）：
 *   · clip.hasLoneSurrogate 的 /g 正则 lastIndex 残留；
 *   · doing.classOf 漏了新工具的分类；
 *   · mood.normalizeMood 静默丢次类；
 *   · match.materialsOf 读错时间字段（e.at → e.ts）；
 *   · appoint 的上限把已关掉的旧约定也算进去；
 *   · desk 的 gapCap 被「她自己的作品」那一行白吃一个名额。
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { hasLoneSurrogate } from '../lib/clip.js'
import { classOf } from '../lib/doing.js'
import { normalizeMood } from '../lib/mood.js'
import { materialsOf } from '../lib/match.js'
import { makeAppointment, openAppointments, APPOINT_MAX, readAppointments } from '../lib/appoint.js'
import { deskFor } from '../lib/desk.js'
import { writeConfig } from '../lib/store.js'

test('clip：同一个坏字符串连问两次都是真（/g 正则不记 lastIndex）', () => {
  const bad = 'abc\uD83D'
  assert.equal(hasLoneSurrogate(bad), true)
  assert.equal(hasLoneSurrogate(bad), true, '第二次又被当成干净的就是残留了 lastIndex')
  assert.equal(hasLoneSurrogate('正常的中文'), false)
})

test('doing：翻自己账的那几只工具都归 self，不摆上桌', () => {
  for (const name of ['her_soul', 'her_scene', 'her_people', 'her_person', 'her_dream', 'her_say']) {
    assert.equal(classOf(name), 'self', `${name} 应归 self`)
  }
})

test('mood：次类认不出就整条拒收，不许静默少记', () => {
  assert.equal(normalizeMood({ primary: 'fear', secondary: '说不清' }), null)
  assert.deepEqual(normalizeMood({ primary: 'fear', secondary: 'want' }), { primary: 'fear', secondary: 'want' })
  // 主类本身认不出，照旧拒收
  assert.equal(normalizeMood({ primary: '焦虑' }), null)
})

test('match：材料的时间读 ts，不读不存在的 at', () => {
  const now = Date.parse('2026-12-07T12:00:00+08:00')
  const old = new Date(now - 40 * 86400_000).toISOString()
  const events = [
    { id: 'ev_old0000000000000000000001', type: 'voice', text: '这是一句很久以前被记下来的话', ts: old },
  ]
  assert.equal(materialsOf(events, { now }).length, 0, '四十天前的事不该算「这几天的材料」')
})

test('appoint：关掉的旧约定不占 200 条的名额', async () => {
  const root = await mkdtemp(join(tmpdir(), 'fish-appoint-cap-'))
  try {
    await writeConfig({ owner: { pronoun: '他' } }, root)
    const today = new Date()
    const day = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`
    // 先把簿子塞满 200 条已经做掉的
    const rows = Array.from({ length: APPOINT_MAX }, (_, i) => ({
      id: `a_old${String(i).padStart(4, '0')}`,
      what: `旧的第 ${i} 条`,
      due: '2026-01-01',
      time: null,
      status: 'done',
      created: '2026-01-01T00:00:00.000Z',
      closedAt: '2026-01-02T00:00:00.000Z',
      outcome: 'done',
    }))
    const { writeAppointments } = await import('../lib/appoint.js')
    await writeAppointments(root, rows)
    const out = await makeAppointment(root, { what: '明天去看看那家店', due: day })
    assert.equal(out.ok, true, out.note)
    const after = await readAppointments(root)
    assert.equal(openAppointments(after).length, 1)
  } finally {
    await rm(root, { recursive: true, force: true })
  }
})

test('desk：桌上有她的作品，也不占用「挂着的事」的名额', () => {
  const at = Date.parse('2026-12-07T12:00:00+08:00')
  const gaps = ['面试要准备的材料', '房租这个月到期', '朋友的婚礼要随礼', '体检报告还没看'].map((text, i) => ({ text, lastAt: at - (i + 1) * 3600_000, hits: 1 }))
  const out = deskFor({
    gaps,
    free: true,
    works: { wip: { title: '还没弄完的那件', intent: '看完那本书' } },
    at,
  })
  const gapLines = out.split('\n').filter((l) => l.startsWith('- 「'))
  assert.equal(gapLines.length, 2, `gap 那摞不该被作品挤掉：${out}`)
})
