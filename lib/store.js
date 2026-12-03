/**
 * store.js —— 状态库读写、事件追加与按文件串行更新。
 *
 * 目录结构（~/.dsh-fish）：
 *   events.jsonl   事件流，一行一条，永远只追加
 *   state.json     派生快照，可由 events.jsonl 重算
 *   owner.json     主人身份（mid / 昵称 / cookie），0644→0600
 *   diary/YYYY-MM-DD.md   她的日记（可见性由设置决定）
 *   out/YYYY-MM-DD.md     刷站报告
 *
 * events.jsonl 只能追加，是唯一可信源；rebuild() 必须能完全重建派生状态。
 *
 * 文件内容以临时文件加 rename 原子替换；事件流使用独立的串行追加路径。
 */

import { randomBytes } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { cleanText } from './clip.js'
import { validateEvent, EVENT_SCHEMA_VERSION } from './schema.js'
import { defaultRoot, readLocationSync, movedTo, MOVED_NOTE } from './locate.js'
import { logLine } from './log.js'
import { bumpConfigStamp } from './configstamp.js'

/**
 * 同步解析状态库根目录，供 paths 等函数的默认参数使用。
 * 优先级：DSH_FISH_HOME、数据目录外的迁移指针、默认 ~/.dsh-fish。
 * 无效指针按未迁移处理。
 */
export function rootDir() {
  return process.env.DSH_FISH_HOME || readLocationSync() || defaultRoot()
}

export function paths(root = rootDir()) {
  return {
    root,
    events: join(root, 'events.jsonl'),
    state: join(root, 'state.json'),
    owner: join(root, 'owner.json'),
    config: join(root, 'config.json'),
    diaryDir: join(root, 'diary'),
    outDir: join(root, 'out'),
    // 工作目录与状态库根分离，避免默认暴露配置和事件文件。
    // 主路径及旧宿主降级路径均使用 home/；身份由 systemPrompt.section 挂载，
    // home/她的身份.md 仅保存副本。目录分离不替代 restrict.js 的工具限制。
    herDir: join(root, 'home'),
  }
}

// 目录创建仅重试可能由 Windows 句柄占用引起的瞬时错误。
// EEXIST/ENOTDIR 等结构性错误直接抛出，由写入路径记录失败。
const ENSURE_WAIT = [0, 20, 60, 120]
const ENSURE_RETRY = new Set(['EPERM', 'EACCES', 'EBUSY', 'ENOTEMPTY', 'EAGAIN'])

async function ensureDir(dir) {
  for (let i = 0; i < ENSURE_WAIT.length; i++) {
    if (ENSURE_WAIT[i]) await new Promise((r) => setTimeout(r, ENSURE_WAIT[i]))
    try {
      await fs.mkdir(dir, { recursive: true })
      return
    } catch (err) {
      if (!ENSURE_RETRY.has(err?.code) || i === ENSURE_WAIT.length - 1) throw err
    }
  }
}

/**
 * 建好（并返回）她自己的工作目录。会话 cwd 用它，不用 root。
 * 幂等：目录已存在就直接返回。
 */
export async function ensureHer(root = rootDir()) {
  const dir = paths(root).herDir
  await ensureDir(dir)
  return dir
}

/**
 * 原子替换的重试策略：Windows 的读取句柄或安全扫描可能暂时阻止 rename。
 * 只重试指定错误码，耗尽重试后清理临时文件并将错误交给调用方。
 */
const RENAME_WAIT = [0, 20, 60, 120, 240]
const RENAME_RETRY = new Set(['EPERM', 'EACCES', 'EBUSY', 'ENOTEMPTY'])

export async function writeAtomic(file, text, mode) {
  await ensureDir(dirname(file))
  // 随机后缀：同一进程同一毫秒的两次写不能共用一个临时文件，否则内容会交错，写出坏 JSON
  const tmp = `${file}.${process.pid}.${Date.now()}.${randomBytes(4).toString('hex')}.tmp`
  await fs.writeFile(tmp, text, 'utf8')
  if (mode) await fs.chmod(tmp, mode).catch(() => {})
  for (let i = 0; i < RENAME_WAIT.length; i++) {
    if (RENAME_WAIT[i]) await new Promise(r => setTimeout(r, RENAME_WAIT[i]))
    try {
      await fs.rename(tmp, file)
      return
    } catch (err) {
      const last = i === RENAME_WAIT.length - 1
      if (!RENAME_RETRY.has(err?.code) || last) {
        await fs.rm(tmp, { force: true }).catch(() => {})
        throw err
      }
    }
  }
}

/**
 * 按规范化路径串行执行进程内的读改写，防止原子替换之间仍发生更新丢失。
 * 同一文件顺序执行，不同文件互不阻塞；fn 失败不影响后续操作。
 * 调用方需将完整读改写放入 fn，且不得在 fn 内递归等待同一文件的 mutateJson。
 * 跨进程互斥需另用 withFileLock。
 */
const jsonQueues = new Map()

function queueKey(file) {
  const p = resolve(String(file))
  return process.platform === 'win32' ? p.toLowerCase() : p
}

export function mutateJson(file, fn) {
  const key = queueKey(file)
  const prev = jsonQueues.get(key) ?? Promise.resolve()
  const run = prev.then(fn, fn)
  const tail = run.then(() => {}, () => {})
  jsonQueues.set(key, tail)
  // 排空了就把这一项拿掉：日记一天一个文件名，不清的话 Map 只增不减。
  tail.then(() => { if (jsonQueues.get(key) === tail) jsonQueues.delete(key) })
  return run
}

// issue #38：手改过的 JSON 常带 UTF-8 BOM（PowerShell 5.1 的
// `Set-Content -Encoding UTF8`、记事本「带 BOM 的 UTF-8」都会写）。
// `JSON.parse` 见到 BOM 直接抛 SyntaxError，于是**内容完好的文件**被下面的
// 坏文件分支改名成 `.corrupt.<时间>`，config.json 退回全默认、owner.json 变 null、
// home.json 直接新建一条会话——用户以为自己的改动丢了。
// 只剥开头这一个字符；不动其余内容，也不改行号之外的任何字节。
function stripBom(text) {
  return typeof text === 'string' && text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
}

export async function readJson(file, fallback = null, { repair = true } = {}) {
  try {
    return JSON.parse(stripBom(await fs.readFile(file, 'utf8')))
  } catch (err) {
    if (err.code === 'ENOENT') return fallback
    // 坏文件不静默吞：留证据，返回 fallback 让上层能用
    if (err instanceof SyntaxError) {
      if (repair) await fs.rename(file, `${file}.corrupt.${Date.now()}`).catch(() => {})
      return fallback
    }
    throw err
  }
}

/** 读全量事件流。坏行跳过但计数（不阻塞启动）。 */
/**
 * 事件里的孤立代理项一律换成 U+FFFD（2026-11-10，外部真机）。
 *
 * 半个 emoji（\ud83d）写进事件流以后，她每次翻到这条、把它带进上下文，服务端都会
 * 400。写的时候拦一次、读的时候也过一次：旧文件里已经有的那几行不动（只追加），
 * 但进内存的字符串必须是合法的。
 */
const cleanStrings = (v) => {
  if (typeof v === 'string') return cleanText(v)
  if (Array.isArray(v)) return v.map(cleanStrings)
  if (v && typeof v === 'object') {
    const out = {}
    for (const [k, x] of Object.entries(v)) out[k] = cleanStrings(x)
    return out
  }
  return v
}

/**
 * 读全量事件流的进程内缓存（2026-11-29，issue #184）。
 *
 * 为什么要有它：设置页首屏一次打开会并发十几条请求，其中 `/state`、`/beliefs`、
 * `/memory`、`/rules`、`/status`、`/templates` 每条都要一份**同一份**事件流。
 * 以前每次都重读整个 events.jsonl 再逐行 JSON.parse、再过一遍 cleanStrings——
 * 两千多条时一次几十毫秒，六条加起来就上百毫秒，全花在把同样的字解析六遍。
 *
 * 失效判据是 `(mtimeMs, size)` 而不是自己记账：写入口只有一个（appendLine），
 * 但还原备份、导入、迁移、别的进程都可能换掉这个文件，只有 stat 看得见。
 * 事件流只追加，所以 size 变了 mtime 一定也变了；反过来某些文件系统 mtime 粒度粗，
 * 同一秒内两次追加靠 size 才分得开——两个一起比才不漏。
 *
 * 缓存**按 root 分开**：同一个进程里测试会开一堆临时 root，串味比慢严重得多。
 * 上限 32 个 root，超了丢最久没读的那个（正常只有一两个）。
 *
 * @type {Map<string, { version: string, result: { events: any[], skipped: number, legacy?: number } }>}
 */
const eventsCache = new Map()
const eventsFlights = new Map()
const EVENTS_CACHE_ROOTS = 32
const eventVersion = (st) => `${st.dev}:${st.ino}:${st.ctimeMs}:${st.mtimeMs}:${st.size}`

/** 测试用：清掉缓存（改完文件又想让下一次读真的回盘）。 */
export function resetEventsCache() {
  eventsCache.clear()
  eventsFlights.clear()
}

export async function readEvents(root = rootDir()) {
  const p = paths(root).events
  const key = queueKey(p)
  let stat = null
  try {
    stat = await fs.stat(p)
  } catch (err) {
    if (err.code !== 'ENOENT') throw err
  }
  if (!stat) {
    const empty = { events: [], skipped: 0 }
    eventsCache.delete(key)
    eventsFlights.delete(key)
    return empty
  }
  const version = eventVersion(stat)
  const hit = eventsCache.get(key)
  if (hit && hit.version === version) {
    // 命中就把它挪到队尾（Map 保插入序，等于 LRU）
    eventsCache.delete(key)
    eventsCache.set(key, hit)
    return hit.result
  }
  const active = eventsFlights.get(key)
  if (active?.version === version) return active.promise
  const flight = { version, promise: null }
  flight.promise = readEventFile(p).then(async (result) => {
    const after = await fs.stat(p).catch(() => null)
    // 读盘途中换过文件，或 reset 过缓存，就不把旧结果挂到新版本上。
    if (eventsFlights.get(key) === flight && after && eventVersion(after) === version) {
      eventsCache.delete(key)
      eventsCache.set(key, { version, result })
      while (eventsCache.size > EVENTS_CACHE_ROOTS) {
        const oldest = eventsCache.keys().next()
        if (oldest.done) break
        eventsCache.delete(oldest.value)
      }
    }
    return result
  }).finally(() => {
    if (eventsFlights.get(key) === flight) eventsFlights.delete(key)
  })
  eventsFlights.set(key, flight)
  return flight.promise
}

async function readEventFile(p) {
  const raw = await fs.readFile(p, 'utf8')
  const events = []
  let skipped = 0
  let legacy = 0
  for (const line of raw.split('\n')) {
    const s = line.trim()
    if (!s) continue
    try {
      const ev = JSON.parse(s)
      if (ev && typeof ev === 'object' && ev.id) {
        // v 字段是 2026-10-25 才加的：更早写的事件没有它，语义就是 v1。
        // 补上再进内存，下游就不用到处写 `ev.v ?? 1`。
        if (!Number.isInteger(ev.v)) {
          ev.v = EVENT_SCHEMA_VERSION
          legacy++
        }
        events.push(cleanStrings(ev))
      } else skipped++
    } catch {
      skipped++
    }
  }
  // legacy：这批事件里有多少条是「加版本号之前」写的。备份与自检会显示它。
  return { events, skipped, legacy }
}

/**
 * 往事件流末尾写一行。文件不以换行结尾时（上次写到一半进程没了、盘满、被截断、
 * 手改时删掉了末尾换行）先补一个换行，和这一行一起一次写进去：只追加，不改已有的字。
 *
 * 不补的话新行会粘在上一行后面：appendEvent 照常返回带 id 的事件，readEvents 却读不回来
 * （和那半行一起算进 skipped）；上一行本身完整、只是缺换行时，连它也一起读不出来。
 * 以前只有出门 / 请神的结算标记（observe.js）在写之前补，这里是唯一写入口，放在这里才全。
 *
 * 每次都看，不在进程里记「上次是我写的」：还原备份、导入、别的进程都可能在两次写之间
 * 换掉这个文件。用同一个句柄看最后一个字节，比直接 appendFile 多一次 fstat 加一次 1 字节的读。
 */
async function appendLine(file, line, root) {
  const fh = await fs.open(file, 'a+')
  let glued = false
  try {
    const { size } = await fh.stat()
    if (size > 0) {
      const last = Buffer.alloc(1)
      const { bytesRead } = await fh.read(last, 0, 1, size - 1)
      glued = bytesRead === 1 && last[0] !== 0x0a
    }
    await fh.appendFile((glued ? '\n' : '') + line + '\n', 'utf8')
  } finally {
    await fh.close()
  }
  if (glued) logLine('warn', ['事件流末尾不是换行（上一行可能没写完），先补了一个换行再写'], root)
}

/**
 * 追加一条事件。唯一写入口。
 * @param {object} raw 未校验的事件
 * @param {object} ctx { day, stage, source }
 */
export async function appendEvent(raw, ctx = {}, root = rootDir()) {
  return mutateJson(paths(root).events, () => appendEventUnlocked(raw, ctx, root))
}

async function appendEventUnlocked(raw, ctx, root) {
  // 迁移写完指针之后、重启之前：这个 root 已经搬走了（老目录改名封存）。
  // 以前这里照写——ensureDir 把老位置重新建出来，写出一份只有新事件的 events.jsonl，
  // 重启后走指针去新位置，这几条就丢了。现在直接拒：没写成要让调用方知道。
  if (movedTo(root)) {
    logLine('warn', [
      '事件没写（数据目录已经迁走，等重启）：',
      `type=${String(raw?.type ?? '') || '?'}`,
      `source=${String(ctx?.source ?? '?')}`,
    ], root)
    const err = new Error(MOVED_NOTE)
    err.code = 'EFISHMOVED'
    throw err
  }
  // 2026-10-27（0.5.8）：把「已有事件的 id 集合」交给校验器，让 refs 能真的查到。
  //
  // 只在写 revise / narration 时才去读一遍全量事件流——这两类才带 refs 义务，
  // 别的写（meta、diary、voice…）占绝大多数，不该为它们多读一次盘。
  // 读失败当「不知道有哪些 id」处理（knownIds = null），退化成 0.5.7 的只查非空，
  // 不能因为查不了就拒收她的正常写入。
  let knownIds = null
  const type = String(raw?.type ?? '')
  if (type === 'revise' || type === 'narration') {
    try {
      const { events } = await readEvents(root)
      knownIds = new Set(events.map((e) => e.id).filter(Boolean))
    } catch {
      knownIds = null
    }
  }
  let ev
  try {
    ev = cleanStrings(validateEvent(raw, { ...ctx, knownIds }))
  } catch (err) {
    // 校验拒收以前也不落盘日志。
    // `capture.js` 只把 err.message 变成给她看的 note（「你不可以写 meta 类事件…」），
    // 现场无痕——她说了写不进去，日志里却什么都没有。
    logLine('warn', [
      '事件被校验拒收：',
      `type=${type || '?'}`,
      // 2026-11-22（外部 issue）：只记 type=? 看不出「是漏了字段还是值写错」。
      // 补上收到的键名（type 缺失时这里就是现场），排查不用再翻会话日志。
      `keys=${raw && typeof raw === 'object' ? Object.keys(raw).join(',') || '（空对象）' : typeof raw}`,
      `source=${String(ctx?.source ?? '?')}`,
      String(err?.message ?? err).slice(0, 300),
    ], root)
    throw err
  }
  const p = paths(root)
  try {
    // ensureDir 原来在 try 外，失败时连一行日志都没有。
    // 放进 try，和 appendLine 共用同一个「事件没写进去」出口；错误继续往上抛。
    await ensureDir(p.root)
    await appendLine(p.events, JSON.stringify(ev), root)
  } catch (err) {
    // 写失败以前是**完全静默**的——磁盘满、权限、文件被独占，
    // 调用方普遍写成 `.catch(() => {})`，于是「她说了但没落盘」这种最典型的故障
    // 在日志里一个字都不留。0.7.4 那三个 appendEvent 参数错位 bug 能潜伏整个 0.6.x，
    // 就是因为这一层没有声音。这里补一行，错误继续往上抛（调用方的语义不变）。
    logLine('error', [
      '事件没写进去：',
      `type=${type || '?'}`,
      `source=${String(ctx?.source ?? '?')}`,
      `${err?.code ?? ''} ${String(err?.message ?? err).slice(0, 300)}`,
    ], root)
    throw err
  }
  return ev
}

export async function writeState(state, root = rootDir()) {
  await writeAtomic(paths(root).state, JSON.stringify(state, null, 2))
}

/**
 * 从 events.jsonl 派生并写入 state.json。test/store.test.mjs 验证删除快照后的重建一致性。
 *
 * @returns {Promise<object>} 写入的 state
 */
export async function rebuild(root = rootDir(), opts = {}) {
  const { events } = await readEvents(root)
  // 惰性 import：避免 store ←→ derive 的静态循环（derive 不依赖 store，但这样更稳）
  const { deriveSelf } = await import('./derive.js')
  const model = deriveSelf(events, opts)
  const state = {
    builtAt: new Date().toISOString(),
    events: events.length,
    day: model.day,
    stage: model.stage,
    stageName: model.stageName,
    stageForced: model.stageForced,
    name: model.name,
    beliefCount: model.beliefCount,
    absenceDays: model.absenceDays,
    // needs 落盘只是为了排查，观测台与提示词都不会返回它（N2）
    needs: model.needs,
  }
  await writeState(state, root)
  return state
}

/** 读派生快照。不存在/坏掉都返回 null（调用方应改用 rebuild）。 */
export async function readState(root = rootDir()) {
  return readJson(paths(root).state, null)
}

/** 主人身份：0600 权限（cookie 在里面） */
export async function readOwner(root = rootDir()) {
  return readJson(paths(root).owner, null)
}

export async function writeOwner(owner, root = rootDir()) {
  await writeAtomic(paths(root).owner, JSON.stringify(owner, null, 2), 0o600)
}

export async function readConfig(root = rootDir()) {
  return readJson(paths(root).config, null)
}

export async function writeConfig(cfg, root = rootDir()) {
  await writeAtomic(paths(root).config, JSON.stringify(cfg, null, 2))
  // 同一进程里连着写两次可能落在同一个 mtime 上（Windows 只到毫秒），
  // 带缓存的读取方（selfpronoun.js）靠这个版本号认出「刚写过」。
  bumpConfigStamp()
}

/**
 * 日记的同日分段符（issue #7）。日记追加到当天文件，以 --- 分隔；
 * 与最后一段相同时不重复追加，仍按日期作为一篇展示。
 * 0.6.4–0.6.27 的 diary/archive/ 旧稿保留。报告为派生内容，按整篇替换。
 */
export const DAILY_JOIN = '\n\n---\n\n'

export async function writeDaily(dirName, dateKey, text, root = rootDir()) {
  const dir = paths(root)[dirName]
  const file = join(dir, `${dateKey}.md`)
  if (dirName === 'diaryDir') {
    // 「读旧稿 → 接一段 → 写回」排队：同一天的两次写并发时，以前后写的那段
    // 接在它读到的旧稿后面，把先写的那段盖掉。
    return mutateJson(file, async () => {
      const prev = await readDaily(dirName, dateKey, root).catch(() => null)
      if (prev !== null) {
        const old = String(prev).replace(/\r\n/g, '\n').trimEnd()
        const body = String(text).replace(/\r\n/g, '\n').trim()
        if (old === body) return file
        await writeAtomic(file, `${old}${DAILY_JOIN}${body}\n`)
        return file
      }
      await writeAtomic(file, text)
      return file
    })
  }
  await writeAtomic(file, text)
  return file
}

export async function readDaily(dirName, dateKey, root = rootDir()) {
  try {
    return await fs.readFile(join(paths(root)[dirName], `${dateKey}.md`), 'utf8')
  } catch (err) {
    if (err.code === 'ENOENT') return null
    throw err
  }
}

/**
 * 按 diary.keepDays 清理超期的顶层 YYYY-MM-DD.md；keepDays <= 0 时永久保留。
 * archive/ 及其他文件不参与清理。使用日期键而非 mtime，避免复制或恢复改变保留期。
 * 调用方在日记写入路径控制清理频率，本函数不设置定时器。
 *
 * @returns {Promise<number>} 删掉几篇
 */
export async function pruneDiary(keepDays, todayKey, root = rootDir()) {
  const days = Number(keepDays)
  if (!Number.isFinite(days) || days <= 0) return 0
  const today = Date.parse(`${String(todayKey).slice(0, 10)}T00:00:00Z`)
  if (!Number.isFinite(today)) return 0
  const cutoff = today - Math.floor(days) * 86400000
  let removed = 0
  let names = []
  try {
    names = await fs.readdir(paths(root).diaryDir)
  } catch (err) {
    if (err.code === 'ENOENT') return 0
    throw err
  }
  for (const name of names) {
    const m = /^(\d{4}-\d{2}-\d{2})\.md$/.exec(name)
    if (!m) continue
    const at = Date.parse(`${m[1]}T00:00:00Z`)
    if (!Number.isFinite(at) || at >= cutoff) continue
    try {
      await fs.unlink(join(paths(root).diaryDir, name))
      removed++
    } catch (err) {
      if (err.code !== 'ENOENT') throw err
    }
  }
  return removed
}

/**
 * 写过日记的日期（新→旧）：diary/ 里现存的文件，并上事件流里每篇写下时留的 `diary:<日期>` 记录。
 *
 * 「日记留多久」只删文件、不动事件流（issue #67），所以被清掉的那些也还算写过；同一天写两次只算一篇。
 * 身份文档的「写过几篇」、her_diary 的「一共写过几篇」、记忆页的篇数都用这一个口径，别各数各的。
 * 纯函数。files 传 listDiary 的结果；它不是数组（读不到目录）时原样返回，调用方自己当「不知道」。
 */
export function diaryDatesWritten(files, events = []) {
  if (!Array.isArray(files)) return files
  const meta = (Array.isArray(events) ? events : [])
    .filter((e) => e?.type === 'meta')
    .map((e) => /^diary:(\d{4}-\d{2}-\d{2})/.exec(String(e.text ?? ''))?.[1])
    .filter(Boolean)
  return [...new Set([...files, ...meta])].sort().reverse()
}

/** 列出已有的日记日期（新→旧） */
export async function listDiary(root = rootDir()) {
  try {
    const names = await fs.readdir(paths(root).diaryDir)
    return names.filter((n) => /^\d{4}-\d{2}-\d{2}\.md$/.test(n)).map((n) => n.slice(0, 10)).sort().reverse()
  } catch (err) {
    if (err.code === 'ENOENT') return []
    throw err
  }
}
