#!/usr/bin/env node
/**
 * C1 检索考卷：只读，不改 events.jsonl，不改排序。
 *
 * 用法：
 *   node tools/recall-bench.mjs                 # 冻结夹具（默认）
 *   node tools/recall-bench.mjs --live          # 对当前 ~/.dsh-fish 跑真实事件
 *   node tools/recall-bench.mjs --json          # 机器可读结果
 *   node tools/recall-bench.mjs --verbose       # 每题都打印前 5 条
 *
 * 两类考卷：
 *   fixture：题目、事件、时间全在 JSON 里，今天跑和半年后跑结果一样。
 *   live：题目对当前事件流跑，事件会随她生长而变化；用来观察漂移，不当 CI 门槛。
 *
 * 指标：
 *   R@5       命中的题里，期望条目出现在前 5 条的比例
 *   MRR@5     第一条命中的排名的倒数（1/1、1/2……）
 *   首条命中   期望“第一条就是它”的题，实际第一条对不对
 *   假命中     负题/噪声题返回了任何一条
 *
 * 不改排序、不写账、不调用模型。零依赖。
 */

import { readFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { readEvents, rootDir } from '../lib/store.js'
import { searchEvents, solidIdsOf } from '../lib/recall.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const DEFAULTS = {
  fixture: join(HERE, 'recall-cases.json'),
  live: join(HERE, 'recall-live-cases.json'),
}

const FAMILY_LABEL = {
  positive: '正题',
  negative: '负题',
  time: '时间',
  attribution: '归属',
  revise: '改口',
  noise: '噪声',
}

function argOf(argv, name, fallback = '') {
  const i = argv.indexOf(name)
  if (i < 0) return fallback
  const v = argv[i + 1]
  return v && !v.startsWith('--') ? v : fallback
}

function loadJson(file) {
  return JSON.parse(readFileSync(file, 'utf8'))
}

function rankOf(got, id) {
  const i = got.indexOf(String(id))
  return i >= 0 ? i + 1 : 0
}

function fmtPct(n, d) {
  if (!d) return '—'
  return `${((n / d) * 100).toFixed(0)}%`
}

function fmtNum(n, digits = 2) {
  return Number.isFinite(n) ? n.toFixed(digits) : '—'
}

function runCase(c, events, now) {
  const limit = Math.max(1, Math.min(20, Number(c.limit ?? 5)))
  const solid = Array.isArray(c.solidIds) && c.solidIds.length
    ? new Set(c.solidIds.map(String))
    : solidIdsOf(events, Number(c.growthDays ?? 30))
  const out = searchEvents(events, c.query ?? '', {
    days: c.days,
    kind: c.typeFilter,
    limit,
    now,
    solidIds: solid,
    weigh: c.weigh !== false,
  })
  const got = out.rows.map((r) => String(r.id))
  const expect = (c.expect ?? []).map(String)
  const expectAll = (c.expectAll ?? []).map(String)
  const forbid = (c.forbid ?? []).map(String)
  const first = got[0] ?? ''
  const expectedIds = [...expect, ...expectAll, ...(c.expectFirst ? [String(c.expectFirst)] : [])]

  const hit = expectedIds.length ? expectedIds.some((id) => got.includes(id)) : false
  const hitAll = expectAll.every((id) => got.includes(id))
  const falseHit = got.some((id) => forbid.includes(id)) || (c.family === 'negative' && got.length > 0)
  const firstOk = c.expectFirst ? first === String(c.expectFirst) : null
  const firstRank = expectedIds.length
    ? Math.min(...expectedIds.map((id) => rankOf(got, id)).filter((n) => n > 0).concat([Infinity]))
    : Infinity
  const rr = Number.isFinite(firstRank) ? 1 / firstRank : 0
  const isNeg = c.family === 'negative' || c.family === 'noise'
  const failed = isNeg
    ? (c.family === 'negative' ? got.length > 0 : got.some((id) => forbid.includes(id)))
    : (!hit || !hitAll || firstOk === false)

  return {
    id: c.id,
    family: c.family ?? 'positive',
    query: c.query ?? '',
    note: c.note ?? '',
    expect,
    expectAll,
    expectFirst: c.expectFirst ?? '',
    forbid,
    got,
    total: out.total,
    timeline: out.timeline,
    hit,
    hitAll,
    falseHit,
    firstOk,
    rr,
    failed,
  }
}

function summarize(results) {
  const byFamily = new Map()
  for (const r of results) {
    const f = r.family
    if (!byFamily.has(f)) byFamily.set(f, [])
    byFamily.get(f).push(r)
  }
  const positive = results.filter((r) => r.family !== 'negative' && r.family !== 'noise')
  const negatives = results.filter((r) => r.family === 'negative' || r.family === 'noise')
  const hit = positive.filter((r) => r.hit).length
  const rr = positive.reduce((s, r) => s + r.rr, 0) / Math.max(1, positive.length)
  const firstAsked = positive.filter((r) => r.expectFirst)
  const firstOk = firstAsked.filter((r) => r.firstOk).length
  const falseHit = negatives.filter((r) => r.falseHit).length
  return {
    total: results.length,
    positive: positive.length,
    negatives: negatives.length,
    hit,
    rAt5: positive.length ? hit / positive.length : 0,
    mrr: rr,
    firstAsked: firstAsked.length,
    firstOk,
    falseHit,
    byFamily: [...byFamily.entries()].map(([family, rows]) => ({
      family,
      label: FAMILY_LABEL[family] ?? family,
      total: rows.length,
      hit: rows.filter((r) => r.hit).length,
      firstAsked: rows.filter((r) => r.expectFirst).length,
      firstOk: rows.filter((r) => r.firstOk).length,
      falseHit: rows.filter((r) => r.falseHit).length,
      failed: rows.filter((r) => r.failed).length,
    })),
  }
}

function printReport(title, results, summary) {
  console.log(`\n${title}`)
  console.log('='.repeat(64))
  console.log(`题目 ${summary.total} · 正题/时间/归属/改口 ${summary.positive} · 负题/噪声 ${summary.negatives}`)
  console.log(`R@5 ${fmtPct(summary.hit, summary.positive)} (${summary.hit}/${summary.positive}) · MRR@5 ${fmtNum(summary.mrr)}`)
  console.log(`首条命中 ${summary.firstAsked ? `${summary.firstOk}/${summary.firstAsked}` : '—'} · 假命中 ${summary.falseHit}/${summary.negatives}`)
  console.log('')
  console.log('按类：')
  for (const f of summary.byFamily) {
    const bits = [
      `${f.label} ${f.total}`,
      `命中 ${f.hit}/${f.total}`,
    ]
    if (f.firstAsked) bits.push(`首条 ${f.firstOk}/${f.firstAsked}`)
    if (f.falseHit) bits.push(`假命中 ${f.falseHit}`)
    console.log(`  ${bits.join(' · ')}`)
  }

  const failed = results.filter((r) => r.failed)
  if (failed.length) {
    console.log(`\n失败 ${failed.length} 题：`)
    for (const r of failed) {
      const want = r.expectFirst ? `第一 ${r.expectFirst}` : r.expect.length ? `命中 ${r.expect.join('/')}` : '不返回'
      const got = r.got.length ? r.got.slice(0, 5).join(', ') : '（空）'
      console.log(`- [${r.family}] ${r.id} 「${r.query || '（空 query）'}」 期望：${want}；实际：${got}`)
      if (r.note) console.log(`  ${r.note}`)
    }
  } else {
    console.log('\n全部通过。')
  }
}

async function main() {
  const argv = process.argv.slice(2)
  const live = argv.includes('--live')
  const asJson = argv.includes('--json')
  const verbose = argv.includes('--verbose')
  const casesFile = resolve(argOf(argv, '--cases', live ? DEFAULTS.live : DEFAULTS.fixture))
  const suite = loadJson(casesFile)
  const now = Number(suite.now ? Date.parse(suite.now) : Date.now())

  let events
  let title
  if (live) {
    const root = argOf(argv, '--root', rootDir())
    const r = await readEvents(root)
    events = r.events
    title = `C1 检索考卷 · live · ${root}`
  } else {
    events = Array.isArray(suite.events) ? suite.events : []
    title = `C1 检索考卷 · ${suite.name ?? 'fixture'}`
  }

  const cases = Array.isArray(suite.cases) ? suite.cases : []
  if (!events.length) throw new Error('没有事件可跑')
  if (!cases.length) throw new Error('没有题目可跑')

  const results = cases.map((c) => runCase(c, events, now))
  const summary = summarize(results)
  const payload = { title, casesFile, now: new Date(now).toISOString(), events: events.length, summary, results }

  if (asJson) {
    console.log(JSON.stringify(payload, null, 2))
    return
  }

  printReport(`${title} · 事件 ${events.length} 条`, results, summary)
  if (verbose) {
    console.log('\n逐题：')
    for (const r of results) {
      console.log(`- ${r.id} [${r.family}] 「${r.query || '（空 query）'}」 → ${r.got.join(', ') || '（空）'}`)
    }
  }
  console.log('\n（只读：没有改 events.jsonl，也没有改排序。）')
}

main().catch((err) => {
  console.error(`跑不动：${err?.message ?? err}`)
  process.exitCode = 1
})
