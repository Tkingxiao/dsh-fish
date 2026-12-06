/**
 * clouddrive.test.mjs —— 仓库驱动的写入口（2026-11-16，issue #145）
 *
 * 钉住的是一条很容易再犯的边界：**新建与更新不是同一个 HTTP 方法**。
 *   - Gitee：新建 POST、更新 PUT。之前一律 PUT，空仓库第一份备份必 400「sha is missing」；
 *     而「测一下」只读，所以测得出连得上、测不出写不进去。
 *   - GitHub：两种写法都认，保持 PUT，不要为了修 Gitee 把它改了。
 */

import { test } from 'node:test'
import assert from 'node:assert/strict'
import { git, webdav } from '../lib/clouddrive.js'

const NAME = '大肥鱼-自动-20260101-000000.json'

function mockFetch(handler) {
  const calls = []
  const prev = globalThis.fetch
  globalThis.fetch = async (url, opts = {}) => {
    const call = {
      url: String(url),
      method: String(opts.method || 'GET').toUpperCase(),
      body: opts.body ? String(opts.body) : '',
      headers: opts.headers ?? {},
    }
    calls.push(call)
    const out = handler(call) ?? {}
    const ok = out.ok !== false
    return {
      ok,
      status: out.status ?? (ok ? 200 : 404),
      text: async () => out.text ?? (out.json ? JSON.stringify(out.json) : ''),
      arrayBuffer: async () => out.buf ?? new Uint8Array(0),
    }
  }
  return { calls, restore: () => { globalThis.fetch = prev } }
}

const gitee = { kind: 'git', repo: 'gitee.com/me/repo', token: 'tok', branch: 'main' }
const github = { kind: 'git', repo: 'me/repo', token: 'tok', branch: 'main' }

test('Gitee 新建文件走 POST，不带 sha（issue #145）', async () => {
  const m = mockFetch((c) => {
    if (c.method === 'GET') return { ok: false, status: 404, text: 'not found' }
    return { json: { content: { html_url: 'https://gitee.com/me/repo/blob/main/x.json' } } }
  })
  try {
    const out = await git.put(gitee, NAME, Buffer.from('{}'))
    const write = m.calls.find((c) => c.method !== 'GET')
    assert.equal(write.method, 'POST')
    const body = JSON.parse(write.body)
    assert.equal('sha' in body, false, '新建不能带 sha')
    assert.equal(body.access_token, 'tok')
    assert.equal(body.branch, 'main')
    assert.equal(out.name, NAME)
  } finally {
    m.restore()
  }
})

test('Gitee 覆盖已有文件仍走 PUT，并带上 sha', async () => {
  const m = mockFetch((c) => {
    if (c.method === 'GET') return { json: { sha: 'abc123' } }
    return { json: { content: { html_url: 'https://gitee.com/me/repo/blob/main/x.json' } } }
  })
  try {
    await git.put(gitee, NAME, Buffer.from('{}'))
    const write = m.calls.find((c) => c.method !== 'GET')
    assert.equal(write.method, 'PUT')
    assert.equal(JSON.parse(write.body).sha, 'abc123')
  } finally {
    m.restore()
  }
})

test('GitHub 新建文件仍是 PUT（不要为了 Gitee 改坏它）', async () => {
  const m = mockFetch((c) => {
    if (c.method === 'GET') return { ok: false, status: 404, text: 'not found' }
    return { json: { content: { html_url: 'https://github.com/me/repo/blob/main/x.json' } } }
  })
  try {
    await git.put(github, NAME, Buffer.from('{}'))
    const write = m.calls.find((c) => c.method !== 'GET')
    assert.equal(write.method, 'PUT')
    assert.equal('sha' in JSON.parse(write.body), false)
  } finally {
    m.restore()
  }
})

// ─────────────────────────── issue #212：二进制不能过字符串 ───────────────────────────

const webdavTarget = { kind: 'webdav', url: 'https://dav.example/remote.php/dav', user: 'u', pass: 'p' }

test('WebDAV 取回来的是原字节（issue #212：加密包不能按 UTF-8 解一遍）', async () => {
  // 复现用的那组字节：有 0x00、有 0xff、有孤立的 0x80——任何一段非法 UTF-8 都会变成替换字符。
  const bytes = Buffer.from([0x00, 0xff, 0xfe, 0x80, 0x81, 0x0a, 0x9f, 0x92, 0xc3, 0x28, 0xe2, 0x82])
  const m = mockFetch(() => ({ buf: bytes }))
  try {
    const out = await webdav.get(webdavTarget, NAME)
    assert.ok(Buffer.isBuffer(out), '要拿到 Buffer，不是字符串')
    assert.equal(out.length, bytes.length, '长度不能变（以前 12 字节会胀成一串替换字符）')
    assert.ok(out.equals(bytes), '逐字节相等：加密包坏没坏就靠这一条')
  } finally {
    m.restore()
  }
})

test('WebDAV 取回大一点的随机包也一字不差', async () => {
  const bytes = Buffer.alloc(48_093)
  for (let i = 0; i < bytes.length; i++) bytes[i] = (i * 31 + (i >> 3) * 7) & 0xff
  const m = mockFetch(() => ({ buf: bytes }))
  try {
    const out = await webdav.get(webdavTarget, NAME)
    assert.ok(out.equals(bytes))
  } finally {
    m.restore()
  }
})

// ─────────────────────────── issue #213：GitHub 大文件 / GitLab ───────────────────────────

test('GitHub 文件超过 1MB 时改走 raw 取回（issue #213）', async () => {
  const bytes = Buffer.from('加密字节'.repeat(10), 'utf8')
  const m = mockFetch((c) => {
    if (String(c.headers.accept ?? '').includes('application/vnd.github.raw')) return { buf: bytes }
    // Contents API 对 1–100MB 的文件就是这么回的：content 空，只有 size。
    return { json: { content: '', encoding: 'none', size: bytes.length } }
  })
  try {
    const out = await git.get(github, NAME)
    assert.ok(out.equals(bytes))
    const raw = m.calls.find((c) => String(c.headers.accept ?? '').includes('application/vnd.github.raw'))
    assert.ok(raw, '要带 raw 媒体类型再要一次')
  } finally {
    m.restore()
  }
})

const gitlab = { kind: 'git', repo: 'gitlab.com/me/repo', token: 'tok', branch: 'main' }

test('GitLab 地址按 /projects 拼，不再拼 /repos/…/contents（issue #213）', async () => {
  const m = mockFetch((c) => {
    if (c.method === 'GET') return { ok: false, status: 404, text: 'not found' }
    return { json: { file_url: 'https://gitlab.com/me/repo/-/blob/main/x.json' } }
  })
  try {
    const out = await git.put(gitlab, NAME, Buffer.from('{}'))
    const write = m.calls.find((c) => c.method === 'POST')
    assert.ok(write.url.includes('/projects/me%2Frepo/repository/files/'), write.url)
    const body = JSON.parse(write.body)
    assert.equal(body.encoding, 'base64')
    assert.equal(body.branch, 'main')
    assert.equal(out.name, NAME)
  } finally {
    m.restore()
  }
})

test('GitLab 取回走 raw，拿到原字节', async () => {
  const bytes = Buffer.from([0x00, 0x80, 0xff, 0x41])
  const m = mockFetch(() => ({ buf: bytes }))
  try {
    const out = await git.get(gitlab, NAME)
    assert.ok(out.equals(bytes))
    assert.ok(m.calls[0].url.includes('/repository/files/') && m.calls[0].url.includes('/raw'))
  } finally {
    m.restore()
  }
})

test('GitLab 探测按 visibility 判私有，公开的要拦（issue #213）', async () => {
  for (const [vis, wantOk] of [['private', true], ['public', false], ['internal', false]]) {
    const m = mockFetch(() => ({ json: { visibility: vis, default_branch: 'main' } }))
    try {
      const out = await git.probe(gitlab)
      assert.equal(out.ok, wantOk, `visibility=${vis}`)
      assert.equal(out.public, !wantOk, `visibility=${vis}`)
    } finally {
      m.restore()
    }
  }
})
