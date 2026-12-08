// 从 manifest.json + frames（目录或拼接的 JSONL）还原到空目录。
//
// 用法：
//   node scripts/archive-restore.mjs --source <导出目录|导出.jsonl> --manifest <manifest.json> --root <空目录> --dry-run
//   node scripts/archive-restore.mjs --source <导出目录|导出.jsonl> --root <空目录>
//
// 不覆盖实时房：目标 archive/ 必须为空；重复 frame id 跳过，不报错、不合并。
import { restoreArchive } from '../lib/archive-restore.js'

function arg(name, def = '') {
  const i = process.argv.indexOf('--' + name)
  return i >= 0 && process.argv[i + 1] && !process.argv[i + 1].startsWith('--') ? process.argv[i + 1] : def
}
const source = arg('source')
const manifest = arg('manifest')
const root = arg('root')
const dryRun = process.argv.includes('--dry-run')
if (!source || !root) {
  console.error('用法：node scripts/archive-restore.mjs --source <导出目录|导出.jsonl> [--manifest manifest.json] --root <空目录> [--dry-run]')
  process.exit(2)
}
try {
  const r = await restoreArchive(root, { sourcePath: source, manifestPath: manifest || undefined, dryRun })
  console.log(JSON.stringify(r, null, 2))
  process.exit(r.ok ? 0 : 1)
} catch (e) {
  console.error('还原失败：' + (e?.message || e))
  process.exit(1)
}
