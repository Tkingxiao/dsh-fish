#!/usr/bin/env node
/**
 * stats.mjs —— 把内部观测的几个数打成一段人话（2026-12-13，WASP 报告）
 *
 * 用法：
 *   node scripts/stats.mjs [--root <鱼的家>] [--days 7]
 *
 * 只读，不写盘、不进提示词。默认读 ~/.dsh-fish。
 */

import os from 'node:os'
import { join } from 'node:path'
import { readEvents } from '../lib/store.js'
import { statsOf } from '../lib/stats.js'

function arg(name, fallback = '') {
  const i = process.argv.indexOf(`--${name}`)
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback
}

const root = arg('root', process.env.DSH_FISH_HOME || join(os.homedir(), '.dsh-fish'))
const days = Math.max(1, Number(arg('days', '7')) || 7)

let events = []
try {
  ;({ events } = await readEvents(root))
} catch (err) {
  console.error(`读不到 ${root} 的事件流：${err?.message ?? err}`)
  process.exit(1)
}
const s = statsOf(events, { days })

console.log(`窗口：最近 ${s.days} 天（${root}）`)
console.log(`醒：${s.wakes} 次；空醒 ${s.freeWakes} 次（${s.emptyRate}%）`)
console.log(`醒后 24 小时有动作：${s.landed}/${s.wakes}（${s.landingRate}%）；其中空醒后 ${s.freeLanded}/${s.freeWakes}`)
console.log(`判断：新增 ${s.judgments.added}；改口 ${s.judgments.revised}（修正 ${s.judgments.refined}，推翻 ${s.judgments.refuted}）`)
console.log(`兴趣门：起 ${s.interestTurns} 次；之后 24 小时有动作 ${s.interestLanded} 次`)
