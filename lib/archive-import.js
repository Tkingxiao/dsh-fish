/**
 * 旧会话回填：把 DSH 的 v4 会话原文按轮灌进档案。
 *
 * 为什么单独放在 lib：命令行脚本和设置页的“旧会话导入”要共用同一套解析，
 * 不能一边改了跳过规则、另一边还按旧规则导。这里只做一次性回填，不跟实时
 * 写抢；当前 home 房默认跳过，重复跑按 originSeq 幂等。
 */
// @ts-check
import fsp from 'node:fs/promises'
import { join, resolve, sep } from 'node:path'
import { homedir } from 'node:os'
import * as zlibMod from 'node:zlib'

// zstd 解压是较新 Node 才有的导出，@types/node 还没声明，按 any 取。
const zstdDecompressSync = /** @type {any} */ (zlibMod).zstdDecompressSync
import { appendFrame, ensureArchiveWriter, setBatchStatus } from './archive.js'
import { resolveArchiveProvider } from './archive-provider.js'
import { loadConfig } from './settings.js'
import { readJson, rootDir } from './store.js'
import { redactSensitive } from './guard.js'

const DSH_ROOT = join(homedir(), '.dsh')
const SESSION_ROOT = join(DSH_ROOT, 'sessions')
const MAGIC = Buffer.from([0x28, 0xb5, 0x2f, 0xfd])
const HEAD_BYTES = 64 * 1024
// 标题只在候选列表里显示，没必要为它把整份 20MB 会话读进内存。
// 标题总在最后几帧（换房改名也是后写），读尾部 4MB 足够；读不到就退回「未命名对话」。
const TITLE_TAIL_BYTES = 4 * 1024 * 1024
const MAX_IMPORT = 20
const JOB_KEEP_MS = 30 * 60 * 1000
const jobs = new Map()
let jobSeq = 0
const titleCache = new Map()

/**
 * 从会话原文里读最后一次 `session/title`。
 *
 * 候选列表只拿得到 zstd 文件，拿不到宿主活会话对象；标题又不在文件名/header 里，
 * 只能解帧找。标题基本都在最后几帧（换房改名也是后写），所以从后往前解，
 * 命中就停；找不到再退回空串，由界面显示「未命名对话」。
 * @param {string} file
 * @param {number} mtime
 * @returns {Promise<string>}
 */
async function titleOfFile(file, mtime) {
  const key = `${file}\u0000${mtime}`
  if (titleCache.has(key)) return titleCache.get(key)
  let title = ''
  try {
    const st = await fsp.stat(file)
    const start = st.size > TITLE_TAIL_BYTES ? st.size - TITLE_TAIL_BYTES : 0
    const len = Math.max(0, st.size - start)
    const buf = Buffer.alloc(len)
    const fh = await fsp.open(file, 'r')
    try {
      await fh.read(buf, 0, len, start)
    } finally {
      await fh.close()
    }
    const offs = []
    for (let i = 0; i + 3 < buf.length; i++) {
      if (buf[i] === MAGIC[0] && buf[i + 1] === MAGIC[1] && buf[i + 2] === MAGIC[2] && buf[i + 3] === MAGIC[3]) offs.push(i)
    }
    for (let i = offs.length - 1; i >= 0; i--) {
      const s = offs[i]
      const e = i + 1 < offs.length ? offs[i + 1] : buf.length
      let frame
      try {
        frame = zstdDecompressSync(buf.subarray(s, e)).toString('utf8')
      } catch {
        continue
      }
      const lines = frame.split(/\r?\n/)
      for (let j = lines.length - 1; j >= 0; j--) {
        const line = lines[j].trim()
        if (!line) continue
        try {
          const ev = JSON.parse(line)
          if (ev?.type !== 'session/title') continue
          const got = String(ev?.data?.title ?? '').trim()
          if (got) { title = got; break }
        } catch {
          // 坏行跳过
        }
      }
      if (title) break
    }
  } catch {
    // 读不到标题不影响导入本身
  }
  if (titleCache.size > 500) titleCache.clear()
  titleCache.set(key, title)
  return title
}


function publicJob(job) {
  return {
    id: job.id,
    batchId: job.batchId,
    status: job.status,
    total: job.total,
    done: job.done,
    imported: job.imported,
    current: job.current,
    currentImported: job.currentImported,
    failed: job.failed.slice(),
    error: job.error,
    startedAt: job.startedAt,
    finishedAt: job.finishedAt,
  }
}

function pruneJobs() {
  const now = Date.now()
  for (const [id, job] of jobs) {
    if (job.status !== 'running' && now - Number(job.finishedAt || 0) > JOB_KEEP_MS) jobs.delete(id)
  }
  if (jobs.size > 20) {
    const done = [...jobs.values()].filter((j) => j.status !== 'running').sort((a, b) => a.startedAt - b.startedAt)
    for (const j of done.slice(0, jobs.size - 20)) jobs.delete(j.id)
  }
}


function isNoise(text) {
  const s = String(text || '').trim()
  return !s || /^(?:<system-reminder>|Current runtime context|Time sampled|Browser time zone|Current time zone|Today's date|Elapsed|The system is waking)/i.test(s)
}

function hasZstdMagic(buf) {
  for (let i = 0; i + 3 < buf.length; i++) {
    if (buf[i] === MAGIC[0] && buf[i + 1] === MAGIC[1] && buf[i + 2] === MAGIC[2] && buf[i + 3] === MAGIC[3]) return true
  }
  return false
}

function framesOf(buf) {
  const out = []
  // Node 20 没有 zstd 解压；这里不假装读到 0 帧，调用方用 hasZstdMagic() 报清楚。
  if (typeof zstdDecompressSync !== 'function') return out
  const offs = []
  for (let i = 0; i + 3 < buf.length; i++) {
    if (buf[i] === MAGIC[0] && buf[i + 1] === MAGIC[1] && buf[i + 2] === MAGIC[2] && buf[i + 3] === MAGIC[3]) offs.push(i)
  }
  for (let i = 0; i < offs.length; i++) {
    const s = offs[i]
    const e = i + 1 < offs.length ? offs[i + 1] : buf.length
    try {
      out.push(zstdDecompressSync(buf.subarray(s, e)))
    } catch {
      // 坏帧跳过；原文文件不动。
    }
  }
  return out
}

function messagesOf(event) {
  if (event.type !== 'user/message' && event.type !== 'assistant/message') return []
  const content = event.data?.message?.content ?? event.data?.content
  if (!Array.isArray(content)) return []
  const out = []
  for (const block of content) {
    if (block?.type === 'text' && block.text) out.push(String(block.text))
  }
  return out
}

const IMPORT_SCENES = new Set(['desk', 'private', 'group', 'external'])

/** 旧会话里的 source 可能藏在 message.source，也可能在 data.source。 */
function sourceOf(event) {
  return event?.data?.message?.source ?? event?.data?.source ?? null
}

/** 只认旧会话明确写过的场次；没写就空着，交给 appendFrame 的会话映射。 */
function sceneOfSource(src) {
  const s = String(src?.scene || '')
  return IMPORT_SCENES.has(s) ? s : ''
}

function speakerOfSource(src) {
  const who = src?.who
  const name = src?.speakerName ?? src?.speaker ?? src?.name ?? (who && typeof who === 'object' ? who.name : who)
  return String(name || '').replace(/\s+/g, ' ').trim().slice(0, 40)
}

function identityOfSource(src, scene) {
  if (!src) return ''
  if (src.guest === true) return 'other'
  if (scene === 'group') return src.owner === true ? 'owner' : 'other'
  if (scene === 'desk' || scene === 'private') return 'owner'
  // 老宿主没有 scene 时，只有明确是桌面打字的（带时区）才敢当主人；
  // 别的来源不猜，留给 appendFrame 按会话落 unknown。
  if (src.kind === 'user' && src.clientTimeZone) return 'owner'
  return ''
}

function speechOfTurn(turns) {
  const out = []
  let scene = ''
  for (const ev of turns) {
    if (ev.type === 'user/message') {
      if (sourceOf(ev)?.kind !== 'user' && ev.data?.source?.kind !== 'user') continue
      const text = messagesOf(ev).join('\n').trim()
      if (!text || isNoise(text)) continue
      const src = sourceOf(ev)
      const s = sceneOfSource(src)
      if (!scene && s) scene = s
      const identity = identityOfSource(src, s)
      const role = identity === 'owner' ? 'owner' : identity === 'other' ? 'other' : 'unknown'
      out.push({ role, speaker: speakerOfSource(src), identity, text })
    } else if (ev.type === 'assistant/message') {
      const text = messagesOf(ev).join('\n').trim()
      if (text) out.push({ role: 'her', speaker: '她', identity: 'her', text })
    }
  }
  return { scene, turns: out }
}

function textOfTurn(turns) {
  const his = []
  const her = []
  for (const ev of turns) {
    if (ev.type === 'user/message') {
      if (ev.data?.message?.source?.kind !== 'user' && ev.data?.source?.kind !== 'user') continue
      const t = messagesOf(ev).join('\n').trim()
      if (!isNoise(t)) his.push(t)
    } else if (ev.type === 'assistant/message') {
      const t = messagesOf(ev).join('\n').trim()
      if (t) her.push(t)
    }
  }
  return [his.join('\n\n'), her.join('\n\n')].filter(Boolean).join('\n\n')
}

function toolsOf(turns) {
  const calls = new Map()
  for (const ev of turns) {
    if (ev.type === 'tool/call') {
      const name = String(ev.data?.name || '')
      let summary = String(ev.data?.arguments || '')
      try {
        const a = JSON.parse(summary)
        summary = String(a?.query ?? a?.text ?? a?.keyword ?? a?.path ?? '')
      } catch {
        // 保留原串，下面截断
      }
      summary = redactSensitive(summary).replace(/\s+/g, ' ').trim().slice(0, 80)
      calls.set(String(ev.data?.callId || ''), { name, ok: true, summary })
    } else if (ev.type === 'tool/result') {
      const id = String(ev.data?.toolCallId || ev.data?.message?.toolCallId || '')
      const rec = calls.get(id)
      if (rec) rec.ok = ev.data?.message?.isError !== true && ev.data?.isError !== true
    }
  }
  return [...calls.values()].slice(0, 20)
}

function turnsOf(events) {
  const out = []
  let cur = null
  let n = 0
  for (const ev of events) {
    if (ev.type === 'turn/start') {
      cur = []
      n++
      continue
    }
    if (cur) cur.push(ev)
    if (ev.type === 'turn/end') {
      const text = cur ? textOfTurn(cur) : ''
      if (text) {
        const refs = [...new Set((cur || []).map((x) => String(x?.id || '')).filter(Boolean))].slice(-12)
        const speech = speechOfTurn(cur || [])
        out.push({
          n,
          // 宿主这一轮 turn/end 事件的 seq：实时写入和导入都拿它当 originSeq。
          endSeq: Number(ev.seq) || 0,
          ts: Number(ev.time) || Date.now(),
          text,
          tools: toolsOf(cur),
          refs,
          scene: speech.scene,
          turns: speech.turns,
        })
      }
      cur = null
    }
  }
  return out
}

function stripPrefix(name) {
  return String(name || '').replace(/^session-/, '')
}

/**
 * 会话原文的根：当前目录 + 所有 `sessions-archive-*`。
 *
 * 为什么连归档一起扫：换电脑、清会话后旧房原文会被搬进归档目录；只扫
 * `~/.dsh/sessions` 会让「归档了也应该能查到」落空。归档只是搬家，文件格式不变。
 * （2026-12-08，用户 m00606）
 */
async function sessionRootsOf() {
  const roots = [SESSION_ROOT]
  let list = []
  try { list = await fsp.readdir(DSH_ROOT, { withFileTypes: true }) } catch { return roots }
  for (const d of list) {
    if (d.isDirectory() && /^sessions-archive-/.test(d.name)) roots.push(join(DSH_ROOT, d.name))
  }
  return roots
}

const headCache = new Map()

/**
 * 会话头的 cwd。
 *
 * 为什么读头而不按目录名猜：工作区槽名是路径转义出来的，跨平台、搬家、旧版本
 * 房间名（`her`、`home`）都不一样；`cwd` 是宿主写进第一帧的原文，按它判断
 * 「是不是鱼家」最准，也不怕目录被改名（归档里就有 `fish-wake-…` 这种名字）。
 * 只读前 64KB，避免为了一个字段把几 MB 原文全读进来。
 * （2026-12-08，用户 m00606）
 */
async function cwdOfSession(file, mtime) {
  const key = `${file}\u0000${mtime}`
  if (headCache.has(key)) return headCache.get(key)
  let cwd = ''
  let fh
  try {
    fh = await fsp.open(file, 'r')
    const buf = Buffer.alloc(HEAD_BYTES)
    const { bytesRead } = await fh.read(buf, 0, HEAD_BYTES, 0)
    const b = buf.subarray(0, bytesRead)
    const offs = []
    for (let i = 0; i + 3 < b.length; i++) {
      if (b[i] === MAGIC[0] && b[i + 1] === MAGIC[1] && b[i + 2] === MAGIC[2] && b[i + 3] === MAGIC[3]) offs.push(i)
    }
    if (offs.length) {
      const end = offs.length > 1 ? offs[1] : b.length
      const text = zstdDecompressSync(b.subarray(offs[0], end)).toString('utf8')
      const line = text.split(/\r?\n/).find((x) => x.trim())
      const ev = line ? JSON.parse(line) : null
      if (ev?.type === 'session' && typeof ev.cwd === 'string') cwd = ev.cwd
    }
  } catch {
    // 读不到头就当不是鱼家会话，宁缺勿错。
  } finally {
    try { await fh?.close() } catch { /* 已经关了 */ }
  }
  if (headCache.size > 2000) headCache.clear()
  headCache.set(key, cwd)
  return cwd
}

/** 路径比较：Windows 不分大小写，Linux/macOS 分。 */
function sameOrUnder(child, parent) {
  const norm = (p) => (process.platform === 'win32' ? p.toLowerCase() : p)
  const c = norm(resolve(child))
  const p = norm(resolve(parent))
  return c === p || c.startsWith(p.endsWith(sep) ? p : p + sep)
}

/**
 * 这条会话是不是鱼家的。
 *
 * 先按当前家的路径判断；换电脑/搬家后会话头里的 cwd 还是旧机器路径，
 * 但路径里仍带 `.dsh-fish` 这一段，所以再按这一段兜底——否则换台机器
 * 读到的旧房全会被筛掉（2026-12-08，用户 m00606）。
 */
function isFishCwd(cwd, root) {
  if (!cwd) return false
  if (sameOrUnder(cwd, root)) return true
  const p = String(cwd).replace(/\\/g, '/').toLowerCase().replace(/\/+$/, '')
  return p.endsWith('/.dsh-fish') || p.includes('/.dsh-fish/')
}

/** @param {string} sessionId @param {{fishRoot?:string}} [opts] */
export async function sessionFileOf(sessionId, opts = {}) {
  const id = stripPrefix(sessionId)
  if (!id) return ''
  const fishRoot = opts.fishRoot ? resolve(opts.fishRoot) : ''
  const roots = await sessionRootsOf()
  let best = ''
  let bestMtime = -1
  // 同一个 id 可能在多个根里各有一份（复制/恢复配置后很常见）。先挑 cwd 在
  // 鱼家根下的那份，否则最新的可能是别的项目的同名会话，导入会被误拒。
  let bestFish = ''
  let bestFishMtime = -1
  for (const root of roots) {
    let scopes = []
    try { scopes = await fsp.readdir(root, { withFileTypes: true }) } catch { continue }
    for (const s of scopes) {
      if (!s.isDirectory()) continue
      let dirs = []
      try { dirs = await fsp.readdir(join(root, s.name), { withFileTypes: true }) } catch { continue }
      for (const d of dirs) {
        if (!d.isDirectory() || stripPrefix(d.name) !== id) continue
        const p = join(root, s.name, d.name, 'session.v4.jsonl.zstd')
        try {
          const st = await fsp.stat(p)
          if (st.mtimeMs > bestMtime) { bestMtime = st.mtimeMs; best = p }
          if (fishRoot && st.mtimeMs > bestFishMtime) {
            const cwd = await cwdOfSession(p, st.mtimeMs)
            if (isFishCwd(cwd, fishRoot)) { bestFishMtime = st.mtimeMs; bestFish = p }
          }
        } catch {
          // 没有原文文件的目录跳过
        }
      }
    }
  }
  return bestFish || best
}

/**
 * 给设置页的「未认领会话」用：按 sessionId 找会话文件，读它的标题。
 *
 * 标题不在文件名里，只在 `session/title` 事件里；和导入候选走同一个
 * `titleOfFile`，所以两处显示的是同一份标题。找不到文件/标题就回空串，
 * 由界面退回「未命名对话」。
 * @param {string} sessionId
 * @returns {Promise<string>}
 */
export async function sessionTitleOf(sessionId) {
  const sid = String(sessionId || '').trim()
  if (!sid) return ''
  const file = await sessionFileOf(sid)
  if (!file) return ''
  let mtime = 0
  try { mtime = (await fsp.stat(file)).mtimeMs } catch { return '' }
  return titleOfFile(file, mtime)
}

/**
 * @param {string} root
 * @param {{limit?:number, fishRoot?:string, sessionRoots?:string[], liveRoot?:string}} [opts]
 */
export async function listImportCandidates(root = rootDir(), opts = {}) {
  const fishRoot = resolve(opts.fishRoot || root)
  const roots = Array.isArray(opts.sessionRoots) && opts.sessionRoots.length
    ? opts.sessionRoots.map((x) => resolve(x))
    : await sessionRootsOf()
  const liveRoot = opts.liveRoot ? resolve(opts.liveRoot) : SESSION_ROOT
  const home = await readJson(join(root, 'home.json'), null)
  const homeSid = stripPrefix(home?.sessionId || '')
  const state = await readJson(join(root, 'archive', 'state.json'), null)
  const imported = state?.imported && typeof state.imported === 'object' ? state.imported : {}
  const byId = new Map()
  for (const rootDir of roots) {
    let scopes = []
    try {
      scopes = await fsp.readdir(rootDir, { withFileTypes: true })
    } catch {
      continue
    }
    for (const s of scopes) {
      if (!s.isDirectory()) continue
      let dirs = []
      try {
        dirs = await fsp.readdir(join(rootDir, s.name), { withFileTypes: true })
      } catch {
        continue
      }
      for (const d of dirs) {
        if (!d.isDirectory()) continue
        const sid = stripPrefix(d.name)
        const file = join(rootDir, s.name, d.name, 'session.v4.jsonl.zstd')
        let st
        try {
          st = await fsp.stat(file)
        } catch {
          continue
        }
        // 只认 cwd 落在鱼家根下的会话：别的项目也在同一个 ~/.dsh/sessions 下，
        // 不筛就会把工作区里所有项目的对话都摆出来（2026-12-08，用户 m00606）。
        const cwd = await cwdOfSession(file, st.mtimeMs)
        if (!isFishCwd(cwd, fishRoot)) continue
        const row = {
          sessionId: sid,
          scope: s.name,
          file,
          mtime: st.mtimeMs,
          bytes: st.size,
          importedSeq: Number(imported[sid] || 0),
          current: sid === homeSid,
          archived: rootDir !== liveRoot,
        }
        const prev = byId.get(sid)
        if (!prev || row.mtime > prev.mtime || (row.mtime === prev.mtime && prev.archived && !row.archived)) byId.set(sid, row)
      }
    }
  }
  // 列表只用于挑一个导入；一次解 100+ 份会话的标题会把请求拖到十几秒，
  // 50 条已经足够翻，翻不到可以再按需要加筛选（2026-12-08，审计 P1）。
  const candidates = [...byId.values()].sort((a, b) => b.mtime - a.mtime).slice(0, Math.max(1, Math.min(200, Number(opts.limit) || 50)))
  // 标题只在要展示候选时读；同一文件+mtime 缓存，刷新列表不重解。
  for (const row of candidates) row.title = await titleOfFile(row.file, row.mtime)
  return { currentHome: homeSid, candidates }
}

/**
 * @param {string} root
 * @param {string} sessionId
 * @param {{file?:string,dryRun?:boolean,scene?:string,batchId?:string,onProgress?:(p:any)=>void,shouldStop?:()=>boolean}} [opts]
 */
export async function importSession(root, sessionId, opts = {}) {
  const sid = stripPrefix(sessionId)
  if (!sid) return { ok: false, sessionId: sid, error: '缺少会话 id' }
  const file = opts.file || await sessionFileOf(sid, { fishRoot: root })
  if (!file) return { ok: false, sessionId: sid, error: '找不到这个会话的原文文件' }
  // 按 id 导入时也过一遍「是不是鱼家」：同一个 ~/.dsh/sessions 下混着别的项目，
  // 不能让一条手填的 id 把工程会话灌进来（2026-12-08，用户 m00606）。
  if (!opts.file) {
    let mtime = 0
    try { mtime = (await fsp.stat(file)).mtimeMs } catch { /* 让 cwdOfSession 自己回空 */ }
    const cwd = await cwdOfSession(file, mtime)
    if (!isFishCwd(cwd, root)) return { ok: false, sessionId: sid, error: '这个会话不是大肥鱼家里的，不导入' }
  }
  let buf
  try {
    buf = await fsp.readFile(file)
  } catch (err) {
    return { ok: false, sessionId: sid, error: String(/** @type {any} */ (err)?.message ?? err) }
  }
  if (typeof zstdDecompressSync !== 'function' && hasZstdMagic(buf)) {
    return { ok: false, sessionId: sid, error: '当前 Node 版本不支持 zstd 解压（需要 Node 22+）；升级 Node 或先解压会话语料再导入' }
  }
  const events = []
  for (const frame of framesOf(buf)) {
    for (const line of frame.toString('utf8').split(/\r?\n/)) {
      if (!line.trim()) continue
      try {
        events.push(JSON.parse(line))
      } catch {
        // 坏行跳过
      }
    }
  }
  const turns = turnsOf(events)
  if (!turns.length) return { ok: true, sessionId: sid, imported: 0, total: 0 }
  if (opts.dryRun) return { ok: true, sessionId: sid, imported: 0, total: turns.length, dry: true }
  let imported = 0
  const skipReasons = []
  for (let i = 0; i < turns.length; i++) {
    if (opts.shouldStop?.()) {
      return { ok: true, sessionId: sid, imported, total: turns.length, cancelled: true }
    }
    const t = turns[i]
    const forcedScene = opts.scene && opts.scene !== 'auto' ? opts.scene : ''
    const frameTurns = forcedScene
      ? (t.turns || []).map((x) => {
        if (x.role === 'her') return x
        if (forcedScene === 'desk' || forcedScene === 'private') return { ...x, role: 'owner', identity: 'owner' }
        if (forcedScene === 'group' || forcedScene === 'external') return { ...x, role: 'other', identity: 'other' }
        return { ...x, role: 'unknown', identity: 'unknown' }
      })
      : t.turns
    const got = await appendFrame(root, {
      sessionId: sid,
      ts: t.ts,
      text: t.text,
      tools: t.tools,
      refs: t.refs,
      scene: forcedScene || t.scene,
      turns: frameTurns,
      source: 'import',
      // 宿主会话格式版本：现在只认 v4，写进帧里，以后换解析器时能追。
      srcV: 'v4',
      originSeq: t.n,
      // 同一件事的另一个名字：外部工具按宿主轮次对齐时读帧上的 originSeq。
      hostSeq: t.endSeq || 0,
      batchId: opts.batchId || '',
      // 写不进去时 appendFrame 的静默 [] 会把「档案没开/被占用」伪装成成功。
      onSkip: (reason) => skipReasons.push(String(reason || 'unknown')),
    })
    if (got.length) imported++
    opts.onProgress?.({
      phase: 'turn',
      sessionId: sid,
      turn: i + 1,
      turns: turns.length,
      imported,
    })
  }
  // 全是「这轮已经导过」才允许报成功；开关没开、来源没接上、写锁被占都不能
  // 混成 imported:0 的成功（2026-12-08，审计 P1）。
  if (turns.length > 0 && imported === 0) {
    const onlyDup = skipReasons.length >= turns.length && skipReasons.every((r) => r === 'duplicate')
    if (!onlyDup) {
      const reason = [...new Set(skipReasons)].join('/') || 'unknown'
      return { ok: false, sessionId: sid, imported: 0, total: turns.length, error: `没写进去：${reason}` }
    }
  }
  return { ok: true, sessionId: sid, imported, total: turns.length, skipped: turns.length - imported }
}

/**
 * @param {string} root
 * @param {string[]} sessionIds
 * @param {{dryRun?:boolean,includeCurrent?:boolean,scene?:string,batchId?:string,onProgress?:(p:any)=>void,shouldStop?:()=>boolean}} [opts]
 */
export async function importSessions(root, sessionIds, opts = {}) {
  const list = [...new Set((Array.isArray(sessionIds) ? sessionIds : []).map(stripPrefix).filter(Boolean))]
  if (!list.length) return { ok: false, error: '没有选会话', results: [] }
  if (list.length > MAX_IMPORT) return { ok: false, error: `一次最多导 ${MAX_IMPORT} 个会话`, results: [] }
  const { config } = await loadConfig(root)
  if (config?.archive?.enabled !== true) return { ok: false, error: '档案没开，先打开对话原文档案', results: [] }
  const provider = await resolveArchiveProvider(root, config)
  if (provider.id !== 'native' || !provider.available) return { ok: false, error: provider.reason || '原文来源还没接上', results: [] }
  const home = await readJson(join(root, 'home.json'), null)
  const homeSid = stripPrefix(home?.sessionId || '')
  const results = []
  for (let i = 0; i < list.length; i++) {
    if (opts.shouldStop?.()) {
      return { ok: false, error: '已取消', cancelled: true, results }
    }
    const sid = list[i]
    opts.onProgress?.({ phase: 'session-start', index: i, total: list.length, sessionId: sid })
    if (sid === homeSid && opts.includeCurrent !== true) {
      results.push({ ok: true, sessionId: sid, skipped: 'current-home' })
      opts.onProgress?.({ phase: 'session-done', index: i + 1, total: list.length, sessionId: sid, done: true })
      continue
    }
    const one = await importSession(root, sid, {
      dryRun: opts.dryRun === true,
      shouldStop: opts.shouldStop,
      scene: opts.scene || 'auto',
      batchId: opts.batchId || '',
      onProgress: (p) => opts.onProgress?.({ ...p, index: i, total: list.length }),
    })
    results.push(one)
    opts.onProgress?.({
      phase: 'session-done',
      index: i + 1,
      total: list.length,
      sessionId: sid,
      imported: Number(one.imported) || 0,
      ok: one.ok !== false,
      error: one.error || '',
    })
    if (one.cancelled || opts.shouldStop?.()) {
      return { ok: false, error: '已取消', cancelled: true, results }
    }
  }
  return { ok: true, results }
}

/** 最近一次导入任务（设置页轮询用）。 */
export function getImportJob(jobId) {
  const job = jobs.get(String(jobId || ''))
  return job ? publicJob(job) : null
}

/** 取消导入：只置标记，当前这一轮写完就停。 */
export function cancelImportJob(jobId) {
  const job = jobs.get(String(jobId || ''))
  if (!job) return null
  if (job.status === 'running') job.cancelRequested = true
  return publicJob(job)
}

/**
 * 后台导入：立即返回 jobId，跑完在 jobs 里更新。
 * 前置校验仍同步做（档案没开、provider 未接、数量不对），避免“任务创建了才失败”。
 * @param {string} root
 * @param {string[]} sessionIds
 * @param {{scene?:string, run?:Function, includeCurrent?:boolean}} [opts]
 */
export async function startImportJob(root, sessionIds, opts = {}) {
  pruneJobs()
  const list = [...new Set((Array.isArray(sessionIds) ? sessionIds : []).map(stripPrefix).filter(Boolean))]
  if (!list.length) return { ok: false, error: '要选至少一个旧会话' }
  if (list.length > MAX_IMPORT) return { ok: false, error: `一次最多导 ${MAX_IMPORT} 个会话` }
  const { config } = await loadConfig(root)
  if (config?.archive?.enabled !== true) return { ok: false, error: '档案没开，先打开对话原文档案' }
  const provider = await resolveArchiveProvider(root, config)
  if (provider.id !== 'native' || !provider.available) return { ok: false, error: provider.reason || '原文来源还没接上' }
  const writer = await ensureArchiveWriter(root, 'import')
  if (!writer.ok) return { ok: false, error: writer.reason || '另一个实例正在写档案；这个实例只读。' }
  const scene = String(opts.scene || 'auto')
  if (!['auto', 'desk', 'private', 'group', 'external', 'unknown'].includes(scene)) {
    return { ok: false, error: '不认识的来源；只能是自动、书房、私聊、群聊、外部或来源不明' }
  }
  const running = [...jobs.values()].find((j) => j.status === 'running')
  if (running) return { ok: false, busy: true, error: '已经有一个导入在跑', job: publicJob(running) }

  const id = `imp_${Date.now().toString(36)}_${++jobSeq}`
  const batchId = `ib_${Date.now().toString(36)}_${jobSeq}`
  const job = {
    id,
    batchId,
    scene,
    status: 'running',
    total: list.length,
    done: 0,
    imported: 0,
    current: '',
    currentImported: 0,
    failed: /** @type {Array<{sessionId:string, error:string}>} */ ([]),
    error: '',
    cancelRequested: false,
    startedAt: Date.now(),
    finishedAt: 0,
  }
  jobs.set(id, job)
  await setBatchStatus(root, batchId, { status: 'running', total: list.length, done: 0, failed: 0 }).catch(() => null)
  const runner = typeof opts.run === 'function' ? opts.run : importSessions
  Promise.resolve()
    .then(() => runner(root, list, {
      includeCurrent: opts.includeCurrent === true,
      scene,
      batchId,
      onProgress: (p) => {
        if (!p || job.status !== 'running') return
        if (p.phase === 'session-start') {
          job.current = String(p.sessionId || '')
          job.currentImported = 0
        } else if (p.phase === 'turn') {
          job.currentImported = Number(p.imported) || 0
        } else if (p.phase === 'session-done') {
          job.done = Number(p.index) || job.done + 1
          job.imported += Number(p.imported) || 0
          if (p.ok === false && p.error) job.failed.push({ sessionId: String(p.sessionId || ''), error: String(p.error) })
          job.current = ''
          job.currentImported = 0
        }
      },
      shouldStop: () => job.cancelRequested,
    }))
    .then(async (result) => {
      if (job.status !== 'running') return
      if (job.cancelRequested || result?.cancelled) {
        job.status = 'cancelled'
        job.error = ''
      } else if (result?.ok === false) {
        job.status = 'failed'
        job.error = String(result.error || '导入失败')
      } else if (job.failed.length) {
        job.status = 'partial'
      } else {
        job.status = 'done'
      }
      job.finishedAt = Date.now()
      await setBatchStatus(root, batchId, {
        status: job.status,
        total: job.total,
        done: job.done,
        failed: job.failed.length,
      }).catch(() => null)
    })
    .catch(async (err) => {
      if (job.status !== 'running') return
      job.status = 'failed'
      job.error = String(/** @type {any} */ (err)?.message ?? err)
      job.finishedAt = Date.now()
      await setBatchStatus(root, batchId, {
        status: 'failed',
        total: job.total,
        done: job.done,
        failed: job.failed.length,
        error: job.error,
      }).catch(() => null)
    })
  return { ok: true, jobId: id, job: publicJob(job) }
}

export const ARCHIVE_IMPORT_MAX = MAX_IMPORT
