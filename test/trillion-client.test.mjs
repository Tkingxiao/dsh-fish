// trillion v1 客户端：状态目录发现、token 401 重读、错误码翻译。
// 为什么用本地 HTTP：只测协议边界，不需要真代理；不碰用户 ~/.local/state。
import test from 'node:test'
import assert from 'node:assert/strict'
import http from 'node:http'
import fsp from 'node:fs/promises'
import os from 'node:os'
import { join } from 'node:path'
import {
  TrillionError,
  makeTrillionClient,
  readTrillionEndpoint,
  trillionStateDirs,
} from '../lib/trillion-client.js'

async function withServer(handler, fn) {
  const server = http.createServer(handler)
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
  const { port } = server.address()
  try {
    return await fn(`http://127.0.0.1:${port}`)
  } finally {
    await new Promise((resolve) => server.close(resolve))
  }
}

test('trillionStateDirs / readTrillionEndpoint：TRILLION_HOME 优先，读 token 与 origin', async () => {
  const dir = await fsp.mkdtemp(join(os.tmpdir(), 'trillion-client-'))
  await fsp.writeFile(join(dir, 'history-token'), 'tok-1\n')
  await fsp.writeFile(join(dir, 'proxy-origin'), JSON.stringify({ origin: 'http://127.0.0.1:19999/' }))
  assert.equal(trillionStateDirs({ env: { TRILLION_HOME: dir }, home: dir })[0], dir)
  const ep = readTrillionEndpoint({ env: { TRILLION_HOME: dir }, home: dir })
  assert.equal(ep.origin, 'http://127.0.0.1:19999')
  assert.equal(ep.token, 'tok-1')
  assert.equal(ep.discovered, true)
})

test('health 503 原样返回，不抛错', async () => {
  await withServer((req, res) => {
    res.writeHead(503, { 'content-type': 'application/json' })
    res.end(JSON.stringify({ ok: false, state: 'starting' }))
  }, async (origin) => {
    const client = makeTrillionClient({ origin, token: 't' })
    const out = await client.health()
    assert.equal(out.status, 503)
    assert.equal(out.body.state, 'starting')
  })
})

test('401 后重读 tokenFile 再试一次；403 翻译成 forbidden_audience', async () => {
  const dir = await fsp.mkdtemp(join(os.tmpdir(), 'trillion-client-'))
  const tokenFile = join(dir, 'history-token')
  await fsp.writeFile(tokenFile, 'old')
  let calls = 0
  await withServer((req, res) => {
    let raw = ''
    req.on('data', (c) => { raw += c })
    req.on('end', () => {
      calls += 1
      if (req.url === '/__trillion/v1/history/search' && req.headers['x-trillion-token'] === 'old') {
        res.writeHead(401, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: 'unauthorized' }))
        return
      }
      if (req.headers['x-trillion-token'] !== 'new' && req.headers['x-trillion-token'] !== 'old') {
        res.writeHead(403, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: 'forbidden_audience' }))
        return
      }
      const body = JSON.parse(raw || '{}')
      if (body.audience !== 'owner') {
        res.writeHead(403, { 'content-type': 'application/json' })
        res.end(JSON.stringify({ error: 'forbidden_audience' }))
        return
      }
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ v: 1, results: [], perConversation: [] }))
    })
  }, async (origin) => {
    const client = makeTrillionClient({ origin, token: 'old', tokenFile })
    await fsp.writeFile(tokenFile, 'new')
    const out = await client.search({ audience: 'owner', conversationIds: ['a'] })
    assert.equal(out.v, 1)
    assert.equal(calls, 2)

    const bad = makeTrillionClient({ origin, token: 'evil' })
    await assert.rejects(
      () => bad.search({ audience: 'guest', conversationIds: ['a'] }),
      (err) => err instanceof TrillionError && err.code === 'forbidden_audience',
    )
  })
})
