#!/usr/bin/env node
/**
 * 档案自检/迁移/清单：给运维和用户一个不经过界面的入口。
 *
 * 用法：
 *   node scripts/archive-doctor.mjs                 # 只读自检
 *   node scripts/archive-doctor.mjs --repair        # 只重建派生索引，不碰原文
 *   node scripts/archive-doctor.mjs --migrate       # 备份旧索引后重建到当前版本
 *   node scripts/archive-doctor.mjs --manifest      # 输出逐文件 sha256 清单
 *   node scripts/archive-doctor.mjs --root <dir>    # 指定数据目录
 */
import { rootDir } from '../lib/store.js'
import { archiveDoctor, archiveExportManifest, migrateArchive } from '../lib/archive.js'

const args = process.argv.slice(2)
const get = (name) => {
  const i = args.indexOf(name)
  return i >= 0 ? args[i + 1] : ''
}
const root = get('--root') || rootDir()
const json = args.includes('--json')
const out = args.includes('--manifest')
  ? await archiveExportManifest(root)
  : args.includes('--migrate')
    ? await migrateArchive(root, { dryRun: args.includes('--dry-run') })
    : await archiveDoctor(root, { repair: args.includes('--repair') })
if (json) console.log(JSON.stringify(out, null, 2))
else {
  console.log(JSON.stringify(out, null, 2))
}
if (!out.ok && out.ok !== undefined) process.exitCode = 1
