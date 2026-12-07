/**
 * bili-danmaku-limit.test.mjs —— 弹幕解压上限（2026-12-07，审查报告 P0-7，用户 m03116）
 *
 * 弹幕接口是公开的：对面返回的是一段 deflate/gzip 压缩流，解压前看不出多大。
 * 没有上限时，几十 KB 的压缩包能解出几百 MB，主线程当场卡住。
 * 这里用真的压缩炸弹打一遍，确认它被当成「读不了」，而不是死循环或 OOM。
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { gzipSync, deflateRawSync } from 'node:zlib'

import { createClient } from '../lib/bili.js'

const XML = '<?xml version="1.0" encoding="UTF-8"?><i><d p="1.0,1,25,16777215">一句弹幕</d></i>'

function clientWith(buf) {
  return createClient({
    fetchImpl: async () => ({ arrayBuffer: async () => buf }),
    minIntervalMs: 0,
    jitterMs: 0,
    random: () => 0,
  })
}

test('弹幕解压有上限：压缩炸弹被当成「读不了」，不会撑爆主线程', async () => {
  // 64 MB 的 0 压成几十 KB，正是炸弹的形状
  const bomb = gzipSync(Buffer.alloc(64 * 1024 * 1024))
  assert.ok(bomb.length < 200 * 1024, '炸弹本身要足够小，才测得出「解压前看不出来」')
  const r = await clientWith(bomb).danmaku(123)
  assert.equal(r.ok, false)
  assert.equal(r.code, 'TOO_BIG')
  assert.match(r.message, /16 MB/)
})

test('正常弹幕照旧解压得出来', async () => {
  const r = await clientWith(deflateRawSync(Buffer.from(XML))).danmaku(123)
  assert.equal(r.ok, true)
  assert.equal(r.data.length, 1)
  assert.equal(r.data[0].text, '一句弹幕')
})
