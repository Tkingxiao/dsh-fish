// @ts-check
/**
 * recall-index.js —— 召回的索引头（2026-12-03）
 *
 * 立场：**索引是派生品，可以随时删**。events.jsonl 仍是唯一真相，删掉
 * `index/recall.json` 只会让下一次召回慢一点，不会让记忆少一条——与
 * `state.json` 同一条规矩（store.js 头注释）。
 *
 * 它只存三样「算过一次就不该再算」的东西：
 *   1. 全库的 df / 词数 / 平均长度（用来算 idf，且**不随查询窗口漂移**）；
 *   2. 每条事件的解析后时间戳（原来每条要 Date.parse 好几次）；
 *   3. refCounts / latestRevisions（引用计数与改口关系）。
 *
 * 它**不存**正文。正文字段由调用方（recall.js）现算：那样索引文件小一个量级，
 * 也不会出现「索引里的原文和事件流里的原文对不上」这种第二真相源。
 *
 * 为什么要有这个文件（实测，2 万条合成事件）：
 *   - `searchEvents` 单次约 30ms，其中裸扫描只占 3ms，`Date.parse` 全量 5.2ms，
 *     打分排序约 20ms；
 *   - idf 原来用「本次候选集」算，同一个词在「只看今天」和「翻全部」两种问法下
 *     权重能差 25%（0.915 ↔ 0.732）。
 * 前者是性能，后者是**准确度**——索引把 df 变成全库口径，两个都修。
 */

import { promises as fs } from 'node:fs'
import { join } from 'node:path'

/** 索引格式版本。形状变了就升，读到旧版直接重建（不做迁移：它是派生品）。 */
export const RECALL_INDEX_VERSION = 1

/** 超过这么多条就全量重建，不再尝试增量——超过这个量级，重建本身也够快。 */
export const REBUILD_AFTER_NEW = 5000

export function indexDir(root) {
  return join(root, 'index')
}

export function indexFile(root) {
  return join(indexDir(root), 'recall.json')
}

/**
 * 事件流的指纹：条数 + 首尾 id。
 *
 * 为什么不用整份文件的哈希：那要把所有事件再序列化一遍，比省下来的还贵。
 * append-only 的前提下，「条数 + 首尾」已经能识别出「被别人换了/截断了」——
 * 还原备份、手改、导入都会改到首或尾。真遇到中间被改（不该发生），
 * 索引里的 df 会略微失真，但正文仍然来自事件流，不会读出错的话。
 */
export function eventsFingerprint(events) {
  const n = events?.length ?? 0
  if (!n) return '0::'
  return `${n}:${String(events[0]?.id ?? '')}:${String(events[n - 1]?.id ?? '')}`
}

/**
 * 建索引（全量）。
 *
 * @param {object[]} events
 * @param {{tokenize:(text:string)=>string[], now?:number}} opts
 *   tokenize 由调用方给：分词口径必须和召回打分用的是同一份，否则 df 与打分
 *   各算一套，词的分量就成了猜的（recall.js 里那条注释说的就是这个坑）。
 */
export function buildIndex(events, { tokenize, now = Date.now() } = {}) {
  if (typeof tokenize !== 'function') throw new TypeError('buildIndex 需要 tokenize')
  const index = emptyIndex(now)
  extendIndex(index, events, { tokenize })
  index.fingerprint = eventsFingerprint(events)
  index.builtAt = now
  return index
}

/** 空索引。 */
export function emptyIndex(now = Date.now()) {
  return {
    v: RECALL_INDEX_VERSION,
    fingerprint: '0::',
    count: 0,
    totalLen: 0,
    avgdl: 0,
    df: new Map(),
    /** id → { ts, len } */
    docs: new Map(),
    /** id → 被引用次数 */
    refs: new Map(),
    /** id → { verdict, ts } */
    revisions: new Map(),
    builtAt: now,
  }
}

/**
 * 增量：只处理 index.count 之后的事件。append-only，所以没有删除要处理。
 *
 * 事件流被截断/替换时由调用方先比对指纹，用 buildIndex 重建——这里不做判断，
 * 只管「往后长」。
 */
export function extendIndex(index, events, { tokenize }) {
  const all = Array.isArray(events) ? events : []
  const from = Math.min(Number(index.count) || 0, all.length)
  const refTypes = new Set(['test', 'answer', 'revise'])
  for (let i = from; i < all.length; i++) {
    const ev = all[i]
    if (!ev) continue
    const id = String(ev?.id ?? '')
    if (!id) continue
    const text = String(ev?.text ?? '').trim()
    // 时间戳解析一次存下来：原来 collect / when / refs / revisions 各 parse 一遍。
    const ts = Date.parse(String(ev?.ts ?? ''))
    const toks = text ? tokenize(text) : []
    // 长度用**字符数**，不用词数：BM25 的长度归一化只关心相对长短，而词数
    // 依赖分词口径（词表一改就全体漂移）。字符数是稳定量，也省一次遍历。
    const len = text.length
    index.docs.set(id, { ts: Number.isFinite(ts) ? ts : 0, len })
    index.totalLen += len
    for (const t of new Set(toks)) index.df.set(t, (index.df.get(t) ?? 0) + 1)
    if (refTypes.has(String(ev?.type ?? '')) && Array.isArray(ev?.refs)) {
      for (const r of ev.refs) {
        const key = String(r)
        if (key) index.refs.set(key, (index.refs.get(key) ?? 0) + 1)
      }
    }
    if (String(ev?.type ?? '') === 'revise' && Array.isArray(ev?.refs)) {
      for (const r of ev.refs) {
        const key = String(r)
        if (!key || key === id) continue
        const prev = index.revisions.get(key)
        if (!prev || !(Number(prev.ts) > (Number.isFinite(ts) ? ts : 0))) {
          index.revisions.set(key, { verdict: String(ev?.verdict ?? ''), ts: Number.isFinite(ts) ? ts : 0 })
        }
      }
    }
  }
  index.count = all.length
  index.avgdl = index.count ? index.totalLen / index.count : 0
  index.fingerprint = eventsFingerprint(all)
  return index
}

/**
 * 从盘上读。指纹或版本不符就当没有（返回 null），由调用方重建。
 * 坏档不抛：索引坏了只是慢一次，不该让召回失败。
 */
export async function readIndex(root, events) {
  try {
    const raw = await fs.readFile(indexFile(root), 'utf8')
    const data = JSON.parse(raw)
    if (!data || data.v !== RECALL_INDEX_VERSION) return null
    if (String(data.fingerprint ?? '') !== eventsFingerprint(events)) return null
    const index = emptyIndex(Number(data.builtAt) || Date.now())
    index.count = Number(data.count) || 0
    index.totalLen = Number(data.totalLen) || 0
    index.avgdl = Number(data.avgdl) || 0
    index.df = new Map(Object.entries(data.df ?? {}))
    index.docs = new Map((data.docs ?? []).map(([id, ts, len]) => [String(id), { ts: Number(ts) || 0, len: Number(len) || 0 }]))
    index.refs = new Map(Object.entries(data.refs ?? {}).map(([k, v]) => [k, Number(v) || 0]))
    index.revisions = new Map(Object.entries(data.revisions ?? {}).map(([k, v]) => [k, { verdict: String(v?.verdict ?? ''), ts: Number(v?.ts) || 0 }]))
    index.fingerprint = String(data.fingerprint)
    return index
  } catch {
    return null
  }
}

/** 落盘（原子写：先写 tmp 再 rename，与 store.js 同一套）。 */
export async function writeIndex(root, index) {
  const file = indexFile(root)
  const tmp = `${file}.tmp`
  const payload = {
    v: RECALL_INDEX_VERSION,
    fingerprint: index.fingerprint,
    count: index.count,
    totalLen: index.totalLen,
    avgdl: index.avgdl,
    df: Object.fromEntries(index.df),
    docs: [...index.docs].map(([id, d]) => [id, d.ts, d.len]),
    refs: Object.fromEntries(index.refs),
    revisions: Object.fromEntries([...index.revisions].map(([k, v]) => [k, { verdict: v.verdict, ts: v.ts }])),
    builtAt: index.builtAt,
  }
  await fs.mkdir(indexDir(root), { recursive: true })
  await fs.writeFile(tmp, JSON.stringify(payload), 'utf8')
  await fs.rename(tmp, file)
  return file
}

/**
 * 取索引：指纹对得上就复用（必要时补增量），否则重建并写回。
 *
 * @param {string} root
 * @param {object[]} events
 * @param {{tokenize:(t:string)=>string[], persist?:boolean}} opts
 */
export async function ensureIndex(root, events, { tokenize, persist = true } = {}) {
  const fp = eventsFingerprint(events)
  let index = await readIndex(root, events)
  if (index && index.fingerprint === fp) return { index, rebuilt: false, persisted: false }
  if (index) {
    // 指纹不符：可能是长了（append），也可能被换了。形状能对上就增量，否则重建。
    const grew = Number(index.count) > 0 && events.length >= index.count
    if (grew) {
      extendIndex(index, events, { tokenize })
    } else {
      index = buildIndex(events, { tokenize })
    }
  } else {
    index = buildIndex(events, { tokenize })
  }
  let persisted = false
  if (persist) {
    try {
      await writeIndex(root, index)
      persisted = true
    } catch {
      /* 写不进去只是下次再算，不影响这次召回 */
    }
  }
  return { index, rebuilt: !index.fingerprint || index.count === events.length, persisted }
}

/** BM25 的词权重：与 recall.js 的 IDF_FLOOR/CEIL 同一量纲，便于和显著性加成共存。 */
export const BM25_K1 = 1.2
export const BM25_B = 0.75

/**
 * 归一化 idf（[IDF_FLOOR, IDF_CEIL]）：BN25 的原始 idf 能大到 log(N)，
 * 直接加会把 +4/+3 那套显著性压没，所以压回原来那个区间。
 */
export function idfOf(index, token, { floor = 0.6, ceil = 1.0 } = {}) {
  const n = Number(index?.count) || 0
  if (n <= 1) return 1
  const df = Number(index?.df?.get?.(token) ?? 0)
  const raw = Math.log(1 + (n - df + 0.5) / (df + 0.5)) / Math.log(1 + n)
  return Math.min(ceil, Math.max(floor, floor + (ceil - floor) * raw))
}

/** 文档长度归一化系数（BM25 的 tf 饱和 + 长度惩罚）。 */
export function lengthNorm(index, docLen, b = BM25_B) {
  const avg = Number(index?.avgdl) || 0
  if (!(avg > 0)) return 1
  return 1 - b + b * (docLen / avg)
}
