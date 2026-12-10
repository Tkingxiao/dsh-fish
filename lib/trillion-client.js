/**
 * trillion-context v1 history 的只读 HTTP 客户端。
 *
 * 为什么单独一层：状态目录、proxy-origin、history-token 都是代理自己的事；
 * archive.js 不该知道端口怎么发现、401 为什么要重读 token。这里只发请求、
 * 把错误码翻译成可读原因，不写任何文件、不碰 DSH 会话。
 *
 * 边界：只走回环；不读代理内部 index.db；不把 search_context 的结果灌进来。
 */
// @ts-check
import fs from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export const TRILLION_DEFAULT_ORIGIN = 'http://127.0.0.1:18787'

export class TrillionError extends Error {
  constructor(message, { code = 'trillion_error', status = 0, body = null } = {}) {
    super(message)
    this.name = 'TrillionError'
    this.code = code
    this.status = status
    this.body = body
  }
}

/** 兼容从 billion-context 升上来的机器：先找 trillion，再找旧目录。 */
export function trillionStateDirs({ env = process.env, home = homedir() } = {}) {
  const dirs = []
  const push = (dir) => {
    const value = String(dir || '').trim()
    if (value && !dirs.includes(value)) dirs.push(value)
  }
  if (env.TRILLION_HOME) push(env.TRILLION_HOME)
  if (env.XDG_STATE_HOME) {
    push(join(env.XDG_STATE_HOME, 'trillion-context'))
    push(join(env.XDG_STATE_HOME, 'billion-context'))
  }
  push(join(home, '.local', 'state', 'trillion-context'))
  push(join(home, '.local', 'state', 'billion-context'))
  return dirs
}

function readText(path) {
  try {
    return fs.readFileSync(path, 'utf8').trim()
  } catch {
    return ''
  }
}

/**
 * 找状态目录、读基地址与口令。
 * proxy-origin 是代理每次启动写的 JSON；读不到时退回 18787，但仍标记 discovered=false，
 * 让上层能说“端口是猜的”，而不是假装看到代理。
 */
export function readTrillionEndpoint({ env = process.env, home = homedir() } = {}) {
  const dirs = trillionStateDirs({ env, home })
  for (const dir of dirs) {
    const originFile = join(dir, 'proxy-origin')
    const tokenFile = join(dir, 'history-token')
    const originText = readText(originFile)
    const token = readText(tokenFile)
    if (!originText && !token) continue
    let origin = TRILLION_DEFAULT_ORIGIN
    let discovered = false
    if (originText) {
      try {
        const parsed = JSON.parse(originText)
        if (typeof parsed?.origin === 'string' && parsed.origin.trim()) {
          origin = parsed.origin.trim().replace(/\/+$/, '')
          discovered = true
        }
      } catch {
        // 写了一半的 JSON 不打断：退回默认端口，让调用方报“端口没读到”。
      }
    }
    return { dir, origin, token, tokenFile, originFile, discovered: discovered && Boolean(token) }
  }
  return {
    dir: dirs[0] || '',
    origin: TRILLION_DEFAULT_ORIGIN,
    token: '',
    tokenFile: dirs[0] ? join(dirs[0], 'history-token') : '',
    originFile: dirs[0] ? join(dirs[0], 'proxy-origin') : '',
    discovered: false,
  }
}

function parseBody(text) {
  if (!text) return null
  try {
    return JSON.parse(text)
  } catch {
    return { raw: text.slice(0, 500) }
  }
}

function errorFrom(res, body) {
  const code = String(body?.error || `http_${res.status}`)
  const reason = body?.reason ? `（${body.reason}）` : ''
  const map = {
    forbidden_audience: 'audience 不是 owner，trillion 拒绝了。',
    method_not_allowed: '请求方法不对。',
    internal_error: 'trillion 内部错误。',
    block_not_found: '这个块已经重折，按 ref 也找不到。',
    index_unavailable: 'trillion 的索引读不了。',
    storage_busy: 'trillion 的存储正忙。',
    unauthorized: 'trillion 口令不对。',
  }
  const text = map[code] || `trillion 返回 ${res.status}${reason}。`
  return new TrillionError(text, { code, status: res.status, body })
}

/**
 * @param {{origin?:string, token?:string, tokenFile?:string, fetchImpl?:Function, timeoutMs?:number}} opts
 */
export function makeTrillionClient({
  origin = TRILLION_DEFAULT_ORIGIN,
  token = '',
  tokenFile = '',
  fetchImpl = globalThis.fetch,
  timeoutMs = 8000,
} = {}) {
  if (typeof fetchImpl !== 'function') {
    throw new Error('当前 Node 没有 fetch；trillion 客户端需要 Node 18+。')
  }
  const base = String(origin || TRILLION_DEFAULT_ORIGIN).replace(/\/+$/, '')
  let currentToken = String(token || '')

  async function request(path, { method = 'GET', body = null, retryAuth = true } = {}) {
    const send = async (tok) => {
      const headers = { 'x-trillion-token': tok }
      if (body != null) headers['content-type'] = 'application/json'
      const res = await fetchImpl(base + path, {
        method,
        headers,
        body: body == null ? undefined : JSON.stringify(body),
        signal: AbortSignal.timeout(timeoutMs),
      })
      const text = await res.text()
      return { res, body: parseBody(text) }
    }
    let out = await send(currentToken)
    if (out.res.status === 401 && retryAuth && tokenFile) {
      const fresh = readText(tokenFile)
      if (fresh && fresh !== currentToken) {
        currentToken = fresh
        out = await send(currentToken)
      }
    }
    if (!out.res.ok) throw errorFrom(out.res, out.body)
    return out.body
  }

  return {
    origin: base,
    hasToken: Boolean(currentToken),
    /** health 的 503 是“还没好”，不是致命错误；这里原样返回 body。 */
    async health() {
      const res = await fetchImpl(base + '/__trillion/v1/history/health', {
        headers: { 'x-trillion-token': currentToken },
        signal: AbortSignal.timeout(timeoutMs),
      })
      const body = parseBody(await res.text())
      if (res.ok || res.status === 503) return { status: res.status, body }
      throw errorFrom(res, body)
    },
    search(searchBody) {
      return request('/__trillion/v1/history/search', { method: 'POST', body: searchBody })
    },
    expand(expandBody) {
      return request('/__trillion/v1/history/expand', { method: 'POST', body: expandBody })
    },
    aggregate(aggBody) {
      return request('/__trillion/v1/history/aggregate', { method: 'POST', body: aggBody })
    },
  }
}
