import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'

test('browser transport keeps fresh same-origin credentials and never retries writes', async () => {
  const source = await readFile(new URL('../lib/client/00-transport.js', import.meta.url), 'utf8')
  const calls = []
  let status = 401
  const transport = new Function('fetch', 'API', source + '\nreturn { jget, jpost, hostFetch }')(
    async (url, init) => {
      calls.push({ url, init })
      return { status, ok: status === 200, json: async () => ({ error: 'host rejected', needDecision: true }) }
    }, '/mount/dsh-fish',
  )
  await assert.rejects(transport.jget('/state'), err => err.status === 401 && /登录已失效/.test(err.message))
  await assert.rejects(transport.jpost('/config', { enabled: true }), err => err.payload.needDecision && err.status === 401)
  assert.equal(calls.length, 2, 'writes must never be automatically replayed')
  for (const call of calls) {
    assert.equal(call.init.credentials, 'same-origin')
    assert.equal(call.init.cache, 'no-store')
    assert.ok(!('authorization' in call.init.headers))
    assert.ok(call.url.startsWith('/mount/dsh-fish/'))
  }
  status = 403
  await assert.rejects(transport.jget('/state'), /宿主信任的地址/)
  status = 200
  assert.equal((await transport.jget('/state')).needDecision, true)
})
