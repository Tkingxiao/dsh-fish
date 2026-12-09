/**
 * 旧会话回填的命令行入口。解析留在 scripts，导入规则统一走 lib/archive-import.js，
 * 避免设置页和命令行各有一套跳过/去重口径。
 */
import { rootDir } from '../lib/store.js'
import { setBatchStatus } from '../lib/archive.js'
import { ARCHIVE_IMPORT_MAX, importSession, importSessions, listImportCandidates } from '../lib/archive-import.js'

const args = new Map()
const BOOL_FLAGS = new Set(['all', 'dry-run', 'include-current'])
const argv = process.argv.slice(2)
for (let i = 0; i < argv.length; i++) {
  const a = argv[i]
  const m = a.match(/^--([^=]+)(?:=(.*))?$/)
  if (!m) continue
  if (m[2] !== undefined) args.set(m[1], m[2])
  else if (BOOL_FLAGS.has(m[1])) args.set(m[1], 'true')
  else if (argv[i + 1] && !argv[i + 1].startsWith('--')) args.set(m[1], argv[++i])
  else {
    // 以前 --root 不带值会静默回退到真实数据根，导入可能写进不该写的地方。
    console.error(`--${m[1]} 缺少值`)
    process.exit(2)
  }
}

const root = args.get('root') || rootDir()
const dryRun = args.has('dry-run') && args.get('dry-run') !== 'false'
const includeCurrent = args.get('include-current') === 'true'
const sessionArg = String(args.get('session') || '').replace(/^session-/, '')
const fileArg = String(args.get('file') || '')
const sceneArg = String(args.get('scene') || 'auto')
if (!['auto', 'desk', 'private', 'group', 'external', 'unknown'].includes(sceneArg)) {
  console.error('--scene 只能是 auto / desk / private / group / external / unknown')
  process.exit(2)
}

let ids = sessionArg ? [sessionArg] : []
if (args.get('all') === 'true') {
  const { candidates } = await listImportCandidates(root)
  ids = candidates.map((c) => c.sessionId)
}
if (!ids.length) {
  console.error('要给 --session 或 --all')
  process.exit(2)
}
if (ids.length > ARCHIVE_IMPORT_MAX && args.get('all') !== 'true') {
  console.error(`一次最多导 ${ARCHIVE_IMPORT_MAX} 个会话`)
  process.exit(2)
}
// --all 配 --file 会把同一份文件写成 200 个不同 sessionId 的帧，且绕过鱼家校验。
if (fileArg && args.get('all') === 'true') {
  console.error('--file 只能配 --session 用，不能配 --all')
  process.exit(2)
}

// 命令行导入也留一张批次账：设置页能看到「导过哪些、失败为什么」，
// 只记会话 id 和计数，不记原文。dry-run 不写任何东西。（2026-12-09，用户 m03629）
const batchId = dryRun ? '' : `ibc_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`
const startedAt = Date.now()
const idsToImport = [...new Set(ids)]
const out = []
let batchError = ''
if (fileArg) {
  for (const sid of idsToImport) {
    out.push(await importSession(root, sid, { file: fileArg, dryRun, scene: sceneArg, batchId }))
  }
} else {
  // importSessions 单批最多 20 个；--all 在鱼家会话多时不能整批报错，改成按 20 个
  // 一批地跑，批次账仍只记一条，失败逐会话保留（2026-12-09，审计 P2）。
  for (let i = 0; i < idsToImport.length; i += ARCHIVE_IMPORT_MAX) {
    const chunk = idsToImport.slice(i, i + ARCHIVE_IMPORT_MAX)
    const res = await importSessions(root, chunk, { dryRun, includeCurrent, scene: sceneArg, batchId })
    out.push(...(res.results || []))
    if (res.ok === false && !res.results?.length) {
      console.error(res.error || '导入失败')
      batchError = String(res.error || '导入失败')
      process.exitCode = 1
    }
  }
}
const rows = out.filter(Boolean)
console.log(JSON.stringify(rows, null, 2))
for (const row of rows) {
  if (row.ok === false) console.error(`${row.sessionId || ''} ${row.error || '导入失败'}`)
}
if (batchId) {
  const failedRows = rows.filter((row) => row.ok === false)
  const doneRows = rows.length - failedRows.length
  const imported = rows.reduce((n, row) => n + (Number(row.imported) || 0), 0)
  const skipped = rows.reduce((n, row) => n + (Number(row.skipped) || 0), 0)
  const status = !rows.length ? 'failed' : failedRows.length ? (doneRows ? 'partial' : 'failed') : 'done'
  await setBatchStatus(root, batchId, {
    status,
    via: 'cli',
    scene: sceneArg,
    file: fileArg || '',
    total: rows.length,
    done: doneRows,
    failed: failedRows.length,
    imported,
    skipped,
    error: batchError || String(failedRows[0]?.error || ''),
    startedAt,
    finishedAt: Date.now(),
    sessions: rows.map((row) => ({
      sessionId: String(row.sessionId || ''),
      ok: row.ok !== false,
      imported: Number(row.imported) || 0,
      total: Number(row.total) || 0,
      skipped: Number(row.skipped) || 0,
      error: String(row.error || ''),
    })),
  }).catch((err) => console.error(`批次记录没写成：${String(err?.message ?? err)}`))
  console.error(`批次：${batchId}`)
}
if (!rows.length || rows.some((row) => row.ok === false)) process.exitCode = 1
