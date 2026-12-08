/**
 * 旧会话回填的命令行入口。解析留在 scripts，导入规则统一走 lib/archive-import.js，
 * 避免设置页和命令行各有一套跳过/去重口径。
 */
import { rootDir } from '../lib/store.js'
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
const dryRun = args.has('dry-run')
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

const out = []
for (const sid of [...new Set(ids)]) {
  if (fileArg) out.push(await importSession(root, sid, { file: fileArg, dryRun, scene: sceneArg }))
  else {
    const res = await importSessions(root, [sid], { dryRun, includeCurrent, scene: sceneArg })
    if (res.ok === false && !res.results?.length) {
      console.error(res.error || '导入失败')
      process.exitCode = 1
      continue
    }
    out.push(res.results?.[0])
  }
}
const rows = out.filter(Boolean)
console.log(JSON.stringify(rows, null, 2))
for (const row of rows) {
  if (row.ok === false) console.error(`${row.sessionId || ''} ${row.error || '导入失败'}`)
}
if (!rows.length || rows.some((row) => row.ok === false)) process.exitCode = 1
