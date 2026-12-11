/**
 * update.test.mjs —— 「检查更新」的纯逻辑。
 *
 * 这里一条网络都不发：checkUpdate 接受 fetchImpl，测试全用假的；
 * 要测「不传 fetchImpl 落回全局 fetch」的那两条，先把 globalThis.fetch 换成假的再调。
 * 真正联网的行为只能靠人手点一下验证，不适合放进 CI（GitHub 在国内时通时不通）。
 *
 * 守的四件事：
 *   1. 版本号比较（v 前缀、位数、认不出的别谎报）
 *   2. 多源择优（镜像有缓存会滞后，取最大的）
 *   3. 全失败时**不抛**、如实给出原因（设置页不能因为一次网络失败就崩）
 *   4. 没有 fetch 的环境也要优雅返回
 */

import test from 'node:test'
import assert from 'node:assert/strict'

import { checkUpdate, compareVersion, normalizeVersion, REPO, REPO_URL, RELEASES_URL } from '../lib/update.js'

/** 造一个假响应 */
function resp(json, { ok = true, status = 200 } = {}) {
  return { ok, status, json: async () => json }
}

/** 造一个只会说"我这儿是 version"的假 fetch：按 URL 里的特征分辨是谁 */
function fakeFetch(byPart) {
  const seen = []
  const fn = async (url) => {
    seen.push(url)
    for (const [part, make] of Object.entries(byPart)) {
      if (url.includes(part)) {
        const r = make(url)
        if (r instanceof Error) throw r
        return r
      }
    }
    throw new Error('没安排这个源：' + url)
  }
  fn.seen = seen
  return fn
}

test('normalizeVersion：v 前缀、缺位、脏数据', () => {
  assert.equal(normalizeVersion('v0.3.0'), '0.3.0')
  assert.equal(normalizeVersion('0.3.0'), '0.3.0')
  assert.equal(normalizeVersion('  V1.10.2  '), '1.10.2')
  assert.equal(normalizeVersion('0.3'), '')
  assert.equal(normalizeVersion(''), '')
  assert.equal(normalizeVersion(null), '')
  assert.equal(normalizeVersion('hello'), '')
})

test('compareVersion：按数字比，不按字符串比', () => {
  assert.equal(compareVersion('0.3.0', '0.2.0'), 1)
  assert.equal(compareVersion('0.2.0', '0.3.0'), -1)
  assert.equal(compareVersion('0.3.0', 'v0.3.0'), 0)
  // 字符串比较会把 10 判成比 9 小，这里必须是 10 大
  assert.equal(compareVersion('0.10.0', '0.9.0'), 1)
  assert.equal(compareVersion('1.0.0', '0.99.99'), 1)
  // 认不出的当成说不清，返回 0 —— 不要因此谎报有更新
  assert.equal(compareVersion('abc', '0.3.0'), 0)
  assert.equal(compareVersion('0.3.0', ''), 0)
})

test('仓库地址只在一处定义', () => {
  assert.equal(REPO, 'mochi-fish/dsh-fish')
  assert.equal(REPO_URL, 'https://github.com/mochi-fish/dsh-fish')
  assert.equal(RELEASES_URL, REPO_URL + '/releases')
})

test('真有新版：hasUpdate 为 true，并把来源带出来', async () => {
  const fetchImpl = fakeFetch({
    'api.github.com/repos/mochi-fish/dsh-fish/releases/latest': () => resp({ tag_name: 'v0.4.0' }),
  })
  // 其余源全部失败（模拟国内被重置）
  const r = await checkUpdate({ current: '0.3.0', fetchImpl, timeoutMs: 2000 })
  assert.equal(r.ok, true)
  assert.equal(r.latest, '0.4.0')
  assert.equal(r.hasUpdate, true)
  assert.equal(r.source, 'GitHub API')
  assert.equal(r.current, '0.3.0')
  assert.equal(r.repo, REPO_URL)
})

test('已经最新：hasUpdate 为 false', async () => {
  const fetchImpl = fakeFetch({
    'releases/latest': () => resp({ tag_name: 'v0.3.0' }),
  })
  const r = await checkUpdate({ current: '0.3.0', fetchImpl, timeoutMs: 2000 })
  assert.equal(r.ok, true)
  assert.equal(r.hasUpdate, false)
})

test('npm 官方源能连上就以它为准：镜像报更高的假版本也不采信', async () => {
  const fetchImpl = fakeFetch({
    'registry.npmjs.org': () => resp({ version: '0.3.0' }),
    'registry.npmmirror.com': () => resp({ version: '9.9.9' }),
    'releases/latest': () => resp({ tag_name: 'v9.9.9' }),
  })
  const r = await checkUpdate({ current: '0.3.0', fetchImpl, timeoutMs: 2000 })
  assert.equal(r.latest, '0.3.0')
  assert.equal(r.source, 'npm')
  assert.equal(r.hasUpdate, false)
})

test('npm 官方源不可达时镜像兜底：取镜像里最高的稳定版', async () => {
  const fetchImpl = fakeFetch({
    'registry.npmmirror.com': () => resp({ version: '0.4.0' }),
    'releases/latest': () => resp({ tag_name: 'v0.3.0' }),
  })
  const r = await checkUpdate({ current: '0.3.0', fetchImpl, timeoutMs: 2000 })
  // 镜像不能用高于 GitHub 正式 Release 的版本抬高结果。
  assert.equal(r.latest, '0.3.0')
  assert.equal(r.source, 'GitHub API')
  assert.equal(r.hasUpdate, false)
})

test('npm metadata carries dist integrity into the update result', async () => {
  const r = await checkUpdate({ current: '0.3.0', fetchImpl: fakeFetch({
    'registry.npmjs.org': () => resp({ version: '0.4.0', dist: { integrity: 'sha512-abc', shasum: 'deadbeef' } }),
  }) })
  assert.equal(r.integrity, 'sha512-abc')
  assert.equal(r.shasum, 'deadbeef')
})

test('官方源 503：镜像平手、独自兜底或 GitHub 返回摘要均不成为权威摘要', async () => {
  for (const githubAvailable of [true, false]) {
    const fetchImpl = fakeFetch({
      'registry.npmjs.org': () => resp({}, { ok: false, status: 503 }),
      'registry.npmmirror.com': () => resp({ version: '1.3.2', dist: { integrity: 'sha512-mirror', shasum: 'mirror' } }),
      'releases/latest': () => githubAvailable ? resp({ tag_name: 'v1.3.2', dist: { integrity: 'sha512-github', shasum: 'github' } }) : resp({}, { ok: false, status: 503 }),
    })
    const result = await checkUpdate({ current: '1.3.1', fetchImpl })
    assert.equal(result.ok, true)
    assert.equal(result.latest, '1.3.2')
    assert.equal(result.integrity, '')
    assert.equal(result.shasum, '')
  }
})

test('GitHub 被重置时，npm 官方源仍能给出结论（多源不是摆设）', async () => {
  const fetchImpl = fakeFetch({
    'registry.npmjs.org': () => resp({ version: '0.4.0' }),
  })
  const r = await checkUpdate({ current: '0.3.0', fetchImpl, timeoutMs: 2000 })
  assert.equal(r.ok, true)
  assert.equal(r.latest, '0.4.0')
  assert.equal(r.source, 'npm')
  assert.equal(r.hasUpdate, true)
})

test('所有源都失败：不抛，如实说连不上', async () => {
  const fetchImpl = async () => {
    throw new Error('connection reset')
  }
  const r = await checkUpdate({ current: '0.3.0', fetchImpl, timeoutMs: 1000 })
  assert.equal(r.ok, false)
  assert.equal(r.current, '0.3.0')
  assert.equal(r.latest, undefined)
  assert.ok(r.error && r.error.length > 0, '必须给一句人话')
  assert.ok(r.error.includes('连不上 GitHub'), '文案要说清楚是连不上，不是别的错')
})

test('源里有版本号但认不出：当成失败，不谎报', async () => {
  const fetchImpl = fakeFetch({
    'releases/latest': () => resp({ tag_name: 'nightly' }),
    'package.json': () => resp({ version: 'not-a-version' }),
  })
  const r = await checkUpdate({ current: '0.3.0', fetchImpl, timeoutMs: 1000 })
  assert.equal(r.ok, false)
})

test('HTTP 非 200 也算失败', async () => {
  const fetchImpl = fakeFetch({
    'releases/latest': () => resp({}, { ok: false, status: 403 }),
  })
  const r = await checkUpdate({ current: '0.3.0', fetchImpl, timeoutMs: 1000 })
  assert.equal(r.ok, false)
})

/**
 * 把全局 fetch 临时换掉再跑 fn，跑完换回来。
 *
 * checkUpdate 的 fetchImpl 默认值是 globalThis.fetch：不传（或传 undefined）就落到它身上。
 * 原来这里直接传 undefined，于是每跑一次测试都真的去查 7 个源
 * （npm、GitHub API 两个、两个镜像、jsDelivr、raw.githubusercontent.com），
 * 和文件头那句「一条网络都不发」对不上。
 */
async function withGlobalFetch(fake, fn) {
  const desc = Object.getOwnPropertyDescriptor(globalThis, 'fetch')
  Object.defineProperty(globalThis, 'fetch', { value: fake, configurable: true, writable: true, enumerable: true })
  try {
    return await fn()
  } finally {
    if (desc) Object.defineProperty(globalThis, 'fetch', desc)
    else delete globalThis.fetch
  }
}

test('环境里没有 fetch：优雅返回，不炸', async () => {
  // 显式传 null
  const r1 = await checkUpdate({ current: '0.3.0', fetchImpl: null, timeoutMs: 1000 })
  assert.equal(r1.ok, false)
  assert.ok(r1.error.includes('fetch'))

  // 真的没有：全局 fetch 拿掉，fetchImpl 也不传
  const r2 = await withGlobalFetch(undefined, () => checkUpdate({ current: '0.3.0', timeoutMs: 1000 }))
  assert.equal(r2.ok, false)
  assert.ok(r2.error.includes('fetch'))
  assert.equal(r2.current, '0.3.0')
})

test('不传 fetchImpl：用的是全局 fetch，它全拒时照样不抛', async () => {
  const asked = []
  const refuse = async (url) => {
    asked.push(String(url))
    throw new TypeError('fetch failed')
  }
  const r = await withGlobalFetch(refuse, () => checkUpdate({ current: '0.3.0', fetchImpl: undefined, timeoutMs: 1000 }))
  assert.ok(asked.length > 0, '默认值应当落到全局 fetch 上')
  assert.equal(r.ok, false)
  assert.ok(r.error.includes('连不上 GitHub'))
})

test('不传 fetchImpl：全局 fetch 查得到时照常给结果', async () => {
  const fake = fakeFetch({
    'releases/latest': () => resp({ tag_name: 'v0.4.0' }),
  })
  const r = await withGlobalFetch(fake, () => checkUpdate({ current: '0.3.0', timeoutMs: 1000 }))
  assert.equal(r.ok, true)
  assert.equal(r.latest, '0.4.0')
  assert.equal(r.hasUpdate, true)
})

test('当前版本读不到：不下判断，不谎报有新版', async () => {
  const fetchImpl = fakeFetch({
    'releases/latest': () => resp({ tag_name: 'v0.3.0' }),
  })
  const r = await checkUpdate({ current: '', fetchImpl, timeoutMs: 2000 })
  assert.equal(r.ok, true)
  // 拿不到当前版本时 known=false、hasUpdate=false：既不说"有新版"也不说"已最新"
  assert.equal(r.known, false)
  assert.equal(r.hasUpdate, false)
  assert.equal(r.latest, '0.3.0')
})

test('每个请求都带 user-agent（GitHub API 没有 UA 直接 403）', async () => {
  const calls = []
  const fetchImpl = async (url, init) => {
    calls.push({ url, init })
    return resp({ tag_name: 'v0.3.0' })
  }
  await checkUpdate({ current: '0.3.0', fetchImpl, timeoutMs: 2000 })
  assert.deepEqual(calls.map(call => call.url).sort(), [
    `https://api.github.com/repos/${REPO}/releases/latest`,
    'https://registry.npmjs.org/@ssamurias%2Fdsh-fish/latest',
    'https://registry.npmmirror.com/@ssamurias%2Fdsh-fish/latest',
  ].sort(), 'release 并发查三个稳定源，不读取主分支或任意 tag')
  for (const c of calls) {
    assert.equal(c.init.headers['user-agent'], 'dsh-fish-update-check')
  }
})

test('release refuses prerelease, draft and beta version tags even if their number is larger', async () => {
  for (const payload of [{ tag_name: 'v9.0.0-beta.1' }, { tag_name: 'v9.0.0', prerelease: true }, { tag_name: 'v9.0.0', draft: true }]) {
    const result = await checkUpdate({ current: '1.3.1', fetchImpl: async () => resp(payload) })
    assert.equal(result.ok, false)
    assert.equal(result.hasUpdate, undefined)
  }
})

test('beta compares full commit identity and fetches the package at that exact commit', async () => {
  const commit = 'a'.repeat(40), requests = []
  const fetchImpl = async url => { requests.push(url); return resp(url.includes('actions/workflows') ? { workflow_runs: [{ head_sha: commit }] } : { name: '@ssamurias/dsh-fish', version: '1.3.1' }) }
  const newer = await checkUpdate({ current: '1.3.1', channel: 'beta', installed: { channel: 'beta', commit: 'b'.repeat(40) }, fetchImpl })
  assert.equal(newer.hasUpdate, true)
  assert.equal(newer.latest, '1.3.1')
  assert.equal(newer.commit, commit)
  assert.equal(requests[1], 'https://raw.githubusercontent.com/' + REPO + '/' + commit + '/package.json')
  assert.equal((await checkUpdate({ current: '1.3.1', channel: 'beta', installed: { channel: 'beta', commit }, fetchImpl })).hasUpdate, false)
  assert.equal((await checkUpdate({ current: '1.3.1', channel: 'beta', installed: { channel: 'release' }, fetchImpl })).hasUpdate, true)
})

test('switching from beta to release offers the stable release at the same or lower package version', async () => {
  const result = await checkUpdate({ current: '1.4.0', channel: 'release', installed: { channel: 'beta', commit: 'c'.repeat(40) }, fetchImpl: async () => resp({ tag_name: 'v1.3.1' }) })
  assert.equal(result.hasUpdate, true)
  assert.equal(result.latest, '1.3.1')
})

test('结果带上已装通道：从 beta 切回 release 是「切通道」，不是「有新版」', async () => {
  const fetchImpl = fakeFetch({ 'releases/latest': () => resp({ tag_name: 'v1.3.1' }) })
  const r = await checkUpdate({ current: '1.3.2', channel: 'release', installed: { channel: 'beta', commit: 'c'.repeat(40) }, fetchImpl })
  assert.equal(r.installedChannel, 'beta')
  assert.equal(r.channel, 'release')
  assert.equal(r.hasUpdate, true, '允许切回正式版')
  assert.equal(r.latest, '1.3.1', '目标版本可能比当前低：界面要按「切通道」写')
})
