/**
 * 旧档案修补的命令行入口。规则留在 lib/archive-repair.js，和设置页/脚本共用。
 *
 * 默认 dry-run：只报会改多少帧；确认后再加 --apply 落盘。
 * 默认只看 source=import 的帧；--all 才碰实时写入的帧。
 */
import { rootDir } from '../lib/store.js'
import { repairArchive } from '../lib/archive-repair.js'

const args = new Map()
const BOOL_FLAGS = new Set(['dry-run', 'apply', 'unwrap', 'all', 'no-backup'])
const argv = process.argv.slice(2)
for (let i = 0; i < argv.length; i++) {
  const a = argv[i]
  const m = a.match(/^--([^=]+)(?:=(.*))?$/)
  if (!m) continue
  if (m[2] !== undefined) args.set(m[1], m[2])
  else if (BOOL_FLAGS.has(m[1])) args.set(m[1], 'true')
  else if (argv[i + 1] && !argv[i + 1].startsWith('--')) args.set(m[1], argv[++i])
  else {
    console.error(`--${m[1]} 缺少值`)
    process.exit(2)
  }
}

const root = args.get('root') || rootDir()
const sessions = String(args.get('session') || '').split(',').map((s) => s.trim()).filter(Boolean)
const out = await repairArchive(root, {
  // 默认 dry-run；只有明确 --apply 才写。
  dryRun: args.get('apply') !== 'true',
  unwrap: args.get('unwrap') === 'true',
  scene: args.get('scene') || '',
  identity: args.get('identity') || '',
  sessions,
  source: args.get('all') === 'true' ? '' : 'import',
  backup: args.get('no-backup') !== 'true',
})
console.log(JSON.stringify(out, null, 2))
if (out.ok === false) process.exitCode = 1
