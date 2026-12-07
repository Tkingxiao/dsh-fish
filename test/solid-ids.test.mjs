// issue #213 P1-5（2026-12-07，用户 m03828）：solid 的那张缓存不能跨家串。
//
// 原来键是「条数 + 末条 id」。导入别人的事件流时，两家的账本很容易一样长；
// 要是末条 id 也撞上，第二个家会直接读走第一个家的「固化」，于是她拿别人的
// 旧判断当自己已经认下来的话——这条比性能重要得多。
import test from 'node:test'
import assert from 'node:assert/strict'
import { solidIdsOf } from '../lib/recall.js'

const ts = (d) => new Date(Date.UTC(2026, 10, d, 4)).toISOString()
const NOW = Date.UTC(2026, 11, 1)

// 同一句话被提起三次 ⇒ mentions 到 3 ⇒ 够格固化。
const homeA = [
  { id: 'u1', type: 'utterance', ts: ts(20), text: '我觉得晚睡不是坏事，只要第二天能睡够。' },
  { id: 'u2', type: 'utterance', ts: ts(21), text: '晚睡不是坏事，第二天能睡够就行。' },
  { id: 'u3', type: 'utterance', ts: ts(22), text: '晚睡不是坏事，睡够就行。' },
  { id: 'b1', type: 'belief', ts: ts(19), text: '我觉得晚睡不是坏事，只要第二天能睡够。', topic: '睡觉' },
  { id: 'z1', type: 'utterance', ts: ts(23), text: '随便一句。' },
]

// 和 A 一样长、末条 id 也一样，但完全是另一家的账。
const homeB = [
  { id: 'q1', type: 'utterance', ts: ts(20), text: '今天天气不错。' },
  { id: 'q2', type: 'utterance', ts: ts(21), text: '楼下修路很吵。' },
  { id: 'q3', type: 'utterance', ts: ts(22), text: '菜市场的番茄便宜了。' },
  { id: 'q4', type: 'utterance', ts: ts(23), text: '晚上想喝点汤。' },
  { id: 'z1', type: 'utterance', ts: ts(23), text: '随便一句。' },
]

test('两个家账本一样长、末条 id 一样，也不许读走别人的「固化」', () => {
  const a = solidIdsOf(homeA, 30, { now: NOW })
  assert.ok(a.size > 0, 'A 家里那几条该是固化的')
  const b = solidIdsOf(homeB, 30, { now: NOW })
  assert.equal(b.size, 0, 'B 家里没有判断，不能继承 A 的固化')
})

test('同一份账同一天再问，走缓存也还是同一份答案', () => {
  const first = solidIdsOf(homeA, 30, { now: NOW })
  const again = solidIdsOf(homeA, 30, { now: NOW })
  assert.deepEqual([...again], [...first])
})
