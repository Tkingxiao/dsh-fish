#!/usr/bin/env node
/**
 * 档案检索考卷（只读）。
 *
 * 为什么不复用 tools/recall-bench.mjs：那份考卷考的是事件记忆（searchEvents），
 * 期望值是事件 id；档案存的是对话原文，两者不是同一层。这里用合成语料直接考
 * searchFrames，门槛只看「短语找不找得回、负题会不会假命中、通用词会不会刷屏」。
 *
 * 边界：只在临时目录里建档案，不碰真实 ~/.dsh-fish；语料在 test/fixtures/archive-eval。
 */
// @ts-check
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { framePath, rebuildIndex, searchFrames } from '../lib/archive.js'

const HERE = dirname(fileURLToPath(import.meta.url))
const DEFAULT_FIXTURE = join(HERE, '..', 'test', 'fixtures', 'archive-eval')

/**
 * @param {{fixtureDir?: string}} [opts]
 */
export async function runArchiveEval(opts = {}) {
  const fixtureDir = resolve(opts.fixtureDir || DEFAULT_FIXTURE)
  const spec = JSON.parse(fs.readFileSync(join(fixtureDir, 'queries.json'), 'utf8'))
  const frames = fs.readFileSync(join(fixtureDir, 'frames.jsonl'), 'utf8')
    .split(/\r?\n/).filter(Boolean).map((line) => JSON.parse(line))
  const root = await fsp.mkdtemp(join(os.tmpdir(), 'fish-archive-eval-'))
  try {
    const byFile = new Map()
    for (const f of frames) {
      const file = framePath(root, f.sessionId, f.ts)
      if (!byFile.has(file)) byFile.set(file, [])
      byFile.get(file).push(JSON.stringify(f))
    }
    for (const [file, lines] of byFile) {
      await fsp.mkdir(dirname(file), { recursive: true })
      await fsp.writeFile(file, lines.join('\n') + '\n')
    }
    await rebuildIndex(root)

    const rows = []
    for (const item of spec.queries) {
      const started = performance.now()
      const got = await searchFrames(root, { query: item.query, limit: 5 })
      const ms = performance.now() - started
      rows.push({ ...item, rows: got.rows, total: got.total, ms })
    }

    const positives = rows.filter((r) => r.kind === 'literal' || r.kind === 'paraphrase')
    const negatives = rows.filter((r) => r.kind === 'negative')
    const noises = rows.filter((r) => r.kind === 'noise')
    let hit5 = 0
    let hit1 = 0
    let mrr = 0
    const misses = []
    for (const r of positives) {
      const rank = r.rows.findIndex((x) => x.id === r.expect) + 1
      if (rank >= 1 && rank <= 5) hit5 += 1
      if (rank === 1) hit1 += 1
      if (rank >= 1) mrr += 1 / rank
      if (!rank) misses.push({ id: r.id, query: r.query, top: r.rows[0]?.id || '', topText: r.rows[0]?.excerpt || '' })
    }
    const falseHits = negatives.filter((r) => r.total > 0 || r.rows.length > 0)
    const noiseOver = noises.filter((r) => r.total > (Number(r.tolerance) || spec.thresholds.noiseRows))
    const thr = spec.thresholds
    const recall5 = positives.length ? hit5 / positives.length : 0
    const mrr5 = positives.length ? mrr / positives.length : 0
    const failures = []
    if (recall5 < thr.recall5) failures.push(`R@5 ${recall5.toFixed(2)} < ${thr.recall5}`)
    if (mrr5 < thr.mrr5) failures.push(`MRR@5 ${mrr5.toFixed(2)} < ${thr.mrr5}`)
    if (falseHits.length > thr.negativeFalseHits) failures.push(`负题假命中 ${falseHits.length} > ${thr.negativeFalseHits}`)
    if (noiseOver.length) failures.push(`噪声超过容忍：${noiseOver.map((r) => `${r.id} ${r.rows.length}`).join('，')}`)

    return {
      ok: failures.length === 0,
      frameCount: frames.length,
      positives: positives.length,
      recall5,
      mrr5,
      hit1,
      misses,
      falseHits: falseHits.map((r) => ({ id: r.id, query: r.query, total: r.total, top: r.rows[0]?.excerpt || '' })),
      noise: noises.map((r) => ({ id: r.id, query: r.query, rows: r.rows.length, tolerance: Number(r.tolerance) || thr.noiseRows })),
      failures,
      rows: rows.map((r) => ({ id: r.id, kind: r.kind, query: r.query, total: r.total, ms: Number(r.ms.toFixed(1)), top: r.rows[0]?.id || '' })),
    }
  } finally {
    await fsp.rm(root, { recursive: true, force: true })
  }
}

async function main() {
  const json = process.argv.includes('--json')
  const report = await runArchiveEval()
  if (json) {
    process.stdout.write(JSON.stringify(report, null, 2) + '\n')
  } else {
    console.log(`语料 ${report.frameCount} 帧；正题 ${report.positives} 道`)
    console.log(`R@5 ${report.recall5.toFixed(2)} · MRR@5 ${report.mrr5.toFixed(2)} · 首条 ${report.hit1}/${report.positives}`)
    for (const r of report.rows) {
      console.log(`${r.id}\t${r.kind}\t${r.query}\ttotal=${r.total}\t${r.ms}ms\t${r.top}`)
    }
    for (const r of report.falseHits) console.log(`负题假命中 ${r.id} ${r.query} total=${r.total} top=${r.top}`)
    for (const r of report.noise) console.log(`噪声 ${r.id} ${r.query} rows=${r.rows}/${r.tolerance}`)
    for (const m of report.misses) console.log(`漏 ${m.id} ${m.query} top=${m.top}`)
    console.log(report.ok ? 'PASS' : `FAIL：${report.failures.join('；')}`)
  }
  /** @type {any} */ (process).exitCode = report.ok ? 0 : 1
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main()
