/** Disposable BM25 header. Only statistics/IDs/timestamps, never a second text ledger. */
import { promises as fs } from 'node:fs'
import { join } from 'node:path'
import { createHash, randomUUID } from 'node:crypto'
import { gzipSync, gunzipSync } from 'node:zlib'
import { sparseTokens } from './recall-rank.js'

export const RECALL_INDEX_VERSION = 2
export const RECALL_INDEX_SCHEMA = 'recall-surface-cjk2-latin-v1'
export const indexFile = (root) => join(root, 'index', 'recall-v2.json.gz')

// Hash the entire prefix, not just count/first/last; catches restored or edited middles.
function prefixHash(events, count = events.length) {
  const hash = createHash('sha256')
  for (let i = 0; i < count; i++) hash.update(JSON.stringify(events[i]) ?? 'null').update('\n')
  return hash
}
export const eventsFingerprint = (events) => prefixHash(events).digest('hex')

function emptyIndex(schema) {
  return { v: RECALL_INDEX_VERSION, schema, count: 0, docCount: 0, totalLen: 0,
    avgdl: 0, fingerprint: '', docs: new Map(), df: new Map() }
}
function extend(index, events, surface, hash) {
  for (let i = index.count; i < events.length; i++) {
    const ev = events[i]
    hash.update(JSON.stringify(ev) ?? 'null').update('\n')
    const text = surface(ev)
    if (!text || !ev?.id) continue
    const tokens = sparseTokens(text)
    const ts = Date.parse(String(ev.ts ?? ''))
    if (!Number.isFinite(ts)) continue
    if (index.docs.has(String(ev.id))) throw new TypeError('Duplicate event ID')
    index.docs.set(String(ev.id), { ts, len: tokens.length })
    index.totalLen += tokens.length
    for (const t of new Set(tokens)) index.df.set(t, (index.df.get(t) ?? 0) + 1)
  }
  index.count = events.length
  index.docCount = index.docs.size
  index.avgdl = index.docCount ? index.totalLen / index.docCount : 0
  index.fingerprint = hash.digest('hex')
  return index
}

export function buildIndex(events, { surface, schema = RECALL_INDEX_SCHEMA } = {}) {
  if (typeof surface !== 'function') throw new TypeError('Index requires the scoring surface')
  return extend(emptyIndex(schema), events, surface, createHash('sha256'))
}

/** Also guards optional direct callers from passing a stale header to searchEvents. */
export function indexMatches(index, events, schema = RECALL_INDEX_SCHEMA) {
  return index?.v === RECALL_INDEX_VERSION && index.schema === schema && index.count === events.length
    && index.docs instanceof Map && index.df instanceof Map
    && index.fingerprint === eventsFingerprint(events)
}

export function encodeIndex(index) {
  const payload = { v: index.v, schema: index.schema, count: index.count, totalLen: index.totalLen,
    fingerprint: index.fingerprint, df: [...index.df], docs: [...index.docs].map(([id, d]) => [id, d.ts, d.len]) }
  return gzipSync(Buffer.from(JSON.stringify(payload)), { level: 6 })
}

export function decodeIndex(bytes, schema = RECALL_INDEX_SCHEMA) {
  try {
    const d = JSON.parse(gunzipSync(bytes, { maxOutputLength: 64 * 1024 * 1024 }).toString('utf8'))
    if (d.v !== RECALL_INDEX_VERSION || d.schema !== schema || !Number.isSafeInteger(d.count) || d.count < 0
      || !Number.isSafeInteger(d.totalLen) || d.totalLen < 0 || !/^[a-f0-9]{64}$/.test(d.fingerprint)
      || !Array.isArray(d.df) || !Array.isArray(d.docs) || d.docs.length > d.count) return null
    const index = emptyIndex(schema)
    for (const row of d.docs) {
      if (!Array.isArray(row) || row.length !== 3) return null
      const [id, ts, len] = row
      if (typeof id !== 'string' || !id || !Number.isFinite(ts) || !Number.isSafeInteger(len) || len < 0 || index.docs.has(id)) return null
      index.docs.set(id, { ts, len })
    }
    if ([...index.docs.values()].reduce((n, r) => n + r.len, 0) !== d.totalLen) return null
    for (const row of d.df) {
      if (!Array.isArray(row) || row.length !== 2) return null
      const [t, n] = row
      if (typeof t !== 'string' || !t || !Number.isSafeInteger(n) || n <= 0 || n > index.docs.size || index.df.has(t)) return null
      index.df.set(t, n)
    }
    Object.assign(index, { count: d.count, docCount: index.docs.size, totalLen: d.totalLen,
      avgdl: index.docs.size ? d.totalLen / index.docs.size : 0, fingerprint: d.fingerprint })
    return index
  } catch { return null }
}

/** Read a valid older prefix too: ensureIndex must be able to reach its append branch. */
export async function readIndex(root, { schema = RECALL_INDEX_SCHEMA } = {}) {
  try { return decodeIndex(await fs.readFile(indexFile(root)), schema) } catch { return null }
}
export async function writeIndex(root, index) {
  const file = indexFile(root)
  const tmp = `${file}.${randomUUID()}.tmp`
  await fs.mkdir(join(root, 'index'), { recursive: true })
  try {
    await fs.writeFile(tmp, encodeIndex(index), { mode: 0o600 })
    await fs.rename(tmp, file)
  } finally { await fs.rm(tmp, { force: true }).catch(() => {}) }
  return file
}

/** No global cache or retained ledger. Read-only hosts may opt out of persistence. */
export async function ensureIndex(root, events, { surface, schema = RECALL_INDEX_SCHEMA, persist = true } = {}) {
  if (typeof surface !== 'function') throw new TypeError('Index requires the scoring surface')
  let index = await readIndex(root, { schema })
  let mode = 'rebuild'
  if (index && index.count <= events.length) {
    const hash = prefixHash(events, index.count)
    if (hash.copy().digest('hex') === index.fingerprint) {
      if (index.count === events.length) return { index, mode: 'reuse', persisted: false }
      index = extend(index, events, surface, hash)
      mode = 'append'
    } else index = null
  } else index = null
  if (!index) index = buildIndex(events, { surface, schema })
  let persisted = false
  if (persist) {
    try { await writeIndex(root, index); persisted = true } catch { /* The ledger remains authoritative. */ }
  }
  return { index, mode, persisted }
}
