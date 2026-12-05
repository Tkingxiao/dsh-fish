/**
 * recall-coverage.test.mjs —— 无关的问句保持沉默（issue #209）
 *
 * 覆盖：
 *   1. 问的东西账本里根本没有时，一条都不返回（长问句不再靠「什么/说过/怎么」攒分）
 *   2. 部分重合的合格结果不被误伤：改口那条要跟着旧说法一起翻得到
 *   3. `weigh: false` 与空 query（时间线）不受这道闸影响
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'

import { searchEvents } from '../lib/recall.js'

const NOW = Date.parse('2026-12-01T12:00:00+08:00')

// 一组「只共享虚词」的账本：里面的每条都不在说红烧肉、糖色。
const events = [
  { id: 'c1', ts: '2026-11-30T10:00:00+08:00', type: 'utterance', text: '他问我要不要出去走走，我说不。' },
  { id: 'c2', ts: '2026-11-29T10:00:00+08:00', type: 'utterance', text: '怎么修都修不好，那就算了。' },
  { id: 'c3', ts: '2026-11-28T10:00:00+08:00', type: 'heard', text: '这件事以后再说。' },
]

test('无关的长问句：一条都不返回', () => {
  const out = searchEvents(events, '红烧肉的糖色怎么炒', { now: NOW, limit: 5 })
  assert.equal(out.rows.length, 0)
})

test('部分重合不误伤：改口那条要跟旧说法一起翻得到', () => {
  const ledger = [
    { id: 'r1', ts: '2026-11-28T22:00:00+08:00', type: 'utterance', text: '我说过不想再熬夜，但昨晚还是到一点。' },
    { id: 'r2', ts: '2026-11-29T10:00:00+08:00', type: 'revise', refs: ['r1'], verdict: 'refined', text: '不是不想熬夜，是不想熬到两点以后。' },
  ]
  const out = searchEvents(ledger, '我说过不想再熬夜', { now: NOW, limit: 5 })
  const ids = out.rows.map((r) => String(r.id))
  assert.deepEqual(ids.slice(0, 2), ['r1', 'r2'])
})

test('weigh: false 不受这道闸影响', () => {
  const out = searchEvents(events, '红烧肉的糖色怎么炒', { now: NOW, limit: 5, weigh: false })
  assert.ok(out.rows.length > 0)
})

test('空 query 走时间线，照旧按时间摆', () => {
  const out = searchEvents(events, '', { now: NOW, limit: 5 })
  assert.equal(out.rows.length, 3)
  assert.deepEqual(out.rows.map((r) => String(r.id)), ['c1', 'c2', 'c3'])
})

test('问句里带版本号 / 文件名：字面量命中不被闸门打掉', () => {
  // 回归（2026-12-05 复核）：长问句围着版本号写，覆盖度会被自然语言冲淡，
  // 闸门曾把「0.6.12 那个提交到底改了什么…」整题吞掉——字面量命中的那条必须照常返回。
  const ledger = [
    { id: 'v1', ts: '2026-11-20T10:00:00+08:00', type: 'utterance', text: '提交 9fcee9a 修好了打包问题。' },
    { id: 'v2', ts: '2026-11-19T10:00:00+08:00', type: 'utterance', text: '今天出去走了走，天气不错。' },
  ]
  const out = searchEvents(ledger, '9fcee9a 那个提交到底改了什么 我记得好像是个修复 你还记得吗 当时说是哪一条', { now: NOW, limit: 8 })
  assert.ok(out.rows.length > 0)
  assert.equal(String(out.rows[0].id), 'v1')
})
