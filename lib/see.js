// @ts-check
/**
 * see.js —— 「那句话当时看着哪张图」（image anchor，2026-12-03）
 *
 * 用户原话：他给她看了一张图，她觉得「这是最完美的一天」，这件事会记很久；
 * **不要强制记忆图片**，而是让那句话自己把图带出来。
 *
 * 所以这里做的不是「给每条记忆配图」，而是反过来：
 *   1. 她写判断（growth_commit 的 utterance / revise）时，如果这一小段时间里
 *      刚收到过一张图，就把**那一张**记到这条判断上；
 *   2. 记的时候把图从 `media/`（3 天就 sweep 掉）**晋升**到 `home/keepsakes/`
 *      （跟着她自己的目录走，进备份口径），这样三天后图还在；
 *   3. 一条图只挂一次：已经被任何事件引用过的 sha 不再参与挑选。看一眼就过去
 *      的图不会被记住，只有「她为它写了句判断」的那张会留下。
 *
 * 为什么不做成工具参数：加一个 `see` 参数就等于开一个新的输入口（要过 guard、
 * 要进工具说明、还要让她每轮考虑「要不要带图」——那正是用户说的「不要强制」）。
 * 写成「写入时自动关联」，她的提示词一个字都不用改。
 *
 * 为什么不做成会话级状态：那要多一份要落盘、要清理、要在多间房之间对账的东西。
 * 现在只看两样：media/ 里文件的 mtime，和事件流里已经用过的 sha——都是现成的。
 */

import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { join } from 'node:path'

import { mediaDir } from './media.js'
import { dateKey } from './settings.js'

/** 收到图之后多久之内写的判断算「看着这张图写的」。 */
export const SEE_WINDOW_MS = 30 * 60 * 1000

/** 被引用的图存这里（相对她的屋子 home/）——不暴露状态库根目录。 */
export const KEEPSAKE_SUBDIR = 'keepsakes'

/** 允许的扩展名，与 media.js 的 IMAGE_MIME 值域一致。 */
export const SEE_EXTS = Object.freeze(['png', 'jpg', 'webp', 'gif'])

export function keepsakeDir(root) {
  return join(root, 'home', KEEPSAKE_SUBDIR)
}

/** 相对她屋子的路径，写进事件、也印在召回结果里。 */
export function seeRelOf(see) {
  const d = String(see?.at ?? '').slice(0, 10)
  const ext = String(see?.ext ?? '')
  const sha = String(see?.sha ?? '')
  if (!d || !ext || !sha) return ''
  return `${KEEPSAKE_SUBDIR}/${d}/${sha.slice(0, 16)}.${ext}`
}

/** 绝对路径（用于 read_image）。 */
export function seeAbsOf(root, see) {
  const rel = seeRelOf(see)
  return rel ? join(root, 'home', rel) : ''
}

/**
 * 把图从 media/ 复制进 home/keepsakes/<date>/。
 * 幂等：目标已存在就只校验大小，不重复写。
 * @returns {Promise<{ok:boolean, rel?:string, why?:string}>}
 */
export async function promoteSee(root, { sha, ext, at, src }) {
  const rel = seeRelOf({ sha, ext, at })
  if (!rel) return { ok: false, why: '这条 see 的形状不完整' }
  const abs = join(root, 'home', rel)
  try {
    const st = await fs.stat(abs)
    if (st.isFile() && st.size > 0) return { ok: true, rel }
  } catch { /* 还没晋升过 */ }
  try {
    await fs.mkdir(join(root, 'home', KEEPSAKE_SUBDIR, String(at).slice(0, 10)), { recursive: true })
    await fs.copyFile(String(src), abs)
    return { ok: true, rel }
  } catch (err) {
    return { ok: false, why: String(err?.message ?? err) }
  }
}

/** 事件流里已经被引用过的 sha（一条图只挂一次）。 */
export function usedShas(events) {
  const out = new Set()
  for (const ev of events ?? []) {
    const sha = ev?.see?.sha
    if (sha) out.add(String(sha))
  }
  return out
}

/**
 * 挑一张「她刚看过、还没被引用过」的图。
 * 只看 media/ 里 prefix 为 him- 的文件——那是他发来的；她自己的截图不算。
 *
 * @returns {Promise<{sha:string, ext:string, at:string, src:string, mtimeMs:number}|null>}
 */
export async function pickFreshImage(root, events, { now = Date.now(), windowMs = SEE_WINDOW_MS } = {}) {
  let names = []
  try {
    names = await fs.readdir(await mediaDir(root))
  } catch {
    return null
  }
  const used = usedShas(events)
  let best = null
  for (const name of names) {
    if (!String(name).startsWith('him-')) continue
    const ext = String(name).split('.').pop()?.toLowerCase() ?? ''
    if (!SEE_EXTS.includes(ext)) continue
    const src = join(await mediaDir(root), name)
    let st
    try {
      st = await fs.stat(src)
    } catch { continue }
    if (!st.isFile() || st.size <= 0) continue
    if (now - st.mtimeMs > windowMs) continue
    if (best && st.mtimeMs <= best.mtimeMs) continue
    let buf
    try {
      buf = await fs.readFile(src)
    } catch { continue }
    const sha = createHash('sha256').update(buf).digest('hex')
    if (used.has(sha)) continue
    best = { sha, ext: ext === 'jpeg' ? 'jpg' : ext, at: new Date(st.mtimeMs).toISOString(), src, mtimeMs: st.mtimeMs }
  }
  if (!best) return null
  return { sha: best.sha, ext: best.ext, at: best.at, src: best.src, mtimeMs: best.mtimeMs }
}

/**
 * 写判断前调一次：有合适的图就晋升并返回可落库的 see，没有就返回 null。
 * 任何一步失败都返回 null——记不上一张图不该挡住她写判断。
 */
export async function attachSee(root, events, { now = Date.now(), windowMs = SEE_WINDOW_MS } = {}) {
  try {
    const picked = await pickFreshImage(root, events, { now, windowMs })
    if (!picked) return null
    const day = dateKey(new Date(now))
    const see = { sha: picked.sha, ext: picked.ext, at: `${day}T${new Date(now).toISOString().slice(11)}` }
    const promoted = await promoteSee(root, { ...see, src: picked.src })
    if (!promoted.ok) return null
    return see
  } catch {
    return null
  }
}
