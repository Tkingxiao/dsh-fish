// 删掉一行「什么时候想起它」，盘上也得删掉（2026-12-06 用户反馈）。
//
// 设置页把 `tools.hints` 整张表当文本提交（lib/client/02-actions.js 的 buildConfig），
// 服务端 updateConfig 是合并式写入：提交里没有的键会被盘上的旧值粘回来。用户删掉
// 一行再保存，那一行还在——界面上看起来「删不掉」，连提交空表都没用。
//
// 契约：提交里带 `tools.hints` = 整表就是用户看到的那张表，没列出来的键就是删了；
// 没带 `tools.hints` 的写入（定时器记时间戳、日记开关……）一个键都不许动。
// 所以整表替换只能认「patch 自己带了 hints」，不能顺手把合并后的表全换掉。

import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import { loadConfig, updateConfig } from '../lib/settings.js'

async function withRoot(fn) {
  const root = await mkdtemp(join(tmpdir(), 'fish-hints-'))
  try {
    return await fn(root)
  } finally {
    await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
  }
}

test('提交整表时少了一行：盘上那一行也没了', () => withRoot(async (root) => {
  await updateConfig({
    tools: {
      hints: {
        web_search: '要查外面的东西的时候',
        bili_comments: '想知道评论区在聊什么的时候',
      },
    },
  }, root)
  const next = await updateConfig({ tools: { hints: { web_search: '要查外面的东西的时候' } } }, root)
  assert.deepEqual(next.tools.hints, { web_search: '要查外面的东西的时候' })
  const after = await loadConfig(root)
  assert.deepEqual(after.config.tools.hints, { web_search: '要查外面的东西的时候' }, '盘上不许留着被删的那一行')
}))

test('只改一行的值：别的行原样不动', () => withRoot(async (root) => {
  await updateConfig({ tools: { hints: { a: '甲', b: '乙' } } }, root)
  const next = await updateConfig({ tools: { hints: { a: '甲改', b: '乙' } } }, root)
  assert.deepEqual(next.tools.hints, { a: '甲改', b: '乙' })
}))

test('提交空表：整张表清空', () => withRoot(async (root) => {
  await updateConfig({ tools: { hints: { a: '甲', b: '乙' } } }, root)
  const next = await updateConfig({ tools: { hints: {} } }, root)
  assert.deepEqual(next.tools.hints, {})
}))

test('写入别的设置时不碰这张表', () => withRoot(async (root) => {
  await updateConfig({ tools: { hints: { a: '甲' } } }, root)
  const next = await updateConfig({ wakesPerDay: 2 }, root)
  assert.deepEqual(next.tools.hints, { a: '甲' })
}))

test('tools 里只改别的字段，hints 不动', () => withRoot(async (root) => {
  await updateConfig({ tools: { hints: { a: '甲' }, preset: 'a' } }, root)
  const next = await updateConfig({ tools: { preset: 'b' } }, root)
  assert.deepEqual(next.tools.hints, { a: '甲' })
}))
