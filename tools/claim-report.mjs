#!/usr/bin/env node
// 「我做过 X」这条观察账的只读报表（issue #190）。
//
// 给谁看：维护者与部署的人。**不是给她看的**——这条账不进她的检索（`lib/recall.js`
// 的 `SKIP_TYPES` 只对 `use:` / `seen:` / `mat:` / `did:` 四类开口），这个脚本在外面读
// `events.jsonl`，和她的 `her_recall` 是两条路。加一个「她自己能核对」的入口等于
// 把成长变成自我审计，这条线不拆（见 issue #190 的回帖）。
//
// 用法（零依赖，node 18+）：
//   node tools/claim-report.mjs
//   node tools/claim-report.mjs --root "C:/Users/你/.dsh-fish"
//   node tools/claim-report.mjs --since 2026-12-02
//
// 退出码：0 = 正常（哪怕一条都没有）；2 = 参数/目录问题。

import { homedir } from 'node:os'
import { join } from 'node:path'

import { readEvents } from '../lib/store.js'
import { readWorks } from '../lib/works.js'
import { evidenceOf, scoreOf } from '../lib/didclaim.js'

function argOf(name, fallback = '') {
  const i = process.argv.indexOf(name)
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback
}

const root = argOf('--root', join(homedir(), '.dsh-fish'))
const since = argOf('--since', '')

const { events } = await readEvents(root).catch((err) => {
  console.error(`读不了 ${root}：${err?.message ?? err}`)
  process.exit(2)
})
const works = await readWorks(root).catch(() => ({ items: [] }))

const all = Array.isArray(events) ? events : []
const claims = all.filter((e) => e?.type === 'meta' && String(e.text ?? '').startsWith('claim:'))
const byId = new Map(all.map((e) => [String(e?.id ?? ''), e]))
const evidence = evidenceOf({ events: all, works })
const didCorpus = evidence.did.join('\n')
const readCorpus = evidence.read.join('\n')

/** `claim:<日> <state> <verb> <object>` */
function parse(text) {
  const parts = String(text ?? '').split(' ')
  return { day: parts[0]?.slice(6) ?? '', state: parts[1] ?? '', verb: parts[2] ?? '', object: parts.slice(3).join(' ') }
}

const pad = (s, n) => String(s).padEnd(n, ' ')
const shown = since ? claims.filter((c) => parse(c.text).day >= since) : claims

console.log(`数据目录：${root}`)
console.log(`账上共 ${claims.length} 条 claim${since ? `（本报表只列 ${since} 起的 ${shown.length} 条）` : ''}`)
console.log('')

let lastDay = ''
for (const c of shown) {
  const { day, state, verb, object } = parse(c.text)
  if (day !== lastDay) {
    console.log(`## ${day}`)
    lastDay = day
  }
  // 依据：这句话在「动过手」和「看过读过」两摞里各落了多少字。
  const did = scoreOf(object, didCorpus)
  const read = scoreOf(object, readCorpus)
  const refs = (c.refs ?? [])
    .map((id) => byId.get(String(id)))
    .filter(Boolean)
    .map((e) => String(e.text ?? '').replace(/\s+/g, ' ').slice(0, 80))
  console.log(
    `- ${pad(state, 9)}${verb} ${object}` +
      `　｜动过手 ${did.hits}/${did.total}，看过 ${read.hits}/${read.total}` +
      (c.ts ? `　｜${String(c.ts).slice(0, 16).replace('T', ' ')}` : ''),
  )
  for (const r of refs) console.log(`    原话：${r}`)
}
if (!shown.length) console.log('（这段没有记下的条目）')

const count = (s) => shown.filter((c) => parse(c.text).state === s).length
console.log('')
console.log('## 计数')
console.log(`- borrowed（只有看过记录）：${count('borrowed')}　← 误报的主要来源`)
console.log(`- unbacked（账上都没对上）：${count('unbacked')}　← 可能是漏证，也可能是真没做过`)
console.log(`- disputed（她自己把话收回去）：${count('disputed')}　← 这是最干净的误报样本`)
console.log('')
console.log('读法：borrowed 高而工作台里确有成品，说明取证还缺一条路；unbacked 高说明抽句或取证太松。')
console.log('漏报没法从这条账里直接算——她没说的那部分不在账上。一个粗量级：')
const doneDays = new Set(
  all
    .filter((e) => /^did:produce:[^:]+:ok:/.test(String(e.text ?? '')))
    .map((e) => String(e.ts ?? '').slice(0, 10))
    .filter(Boolean),
)
const claimDays = new Set(shown.map((c) => parse(c.text).day))
const silent = [...doneDays].filter((d) => !claimDays.has(d)).sort()
console.log(`有产出记录、但那一天一条「我做过」都没记的天数：${silent.length}${silent.length ? `（${silent.slice(-5).join('、')}…）` : ''}`)
