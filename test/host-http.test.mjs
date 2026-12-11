import { test } from 'node:test'
import assert from 'node:assert/strict'
import { checkHttpAccess } from '../lib/host-compat/http.js'

const context = services => ({ get: name => services[name] })
const peer = () => ({ signal: new AbortController().signal })

test('HTTP admission uses current Host policy and preserves 401/403/503', () => {
  const req = { headers: { host: 'localhost' } }
  for (const status of [401, 403, 503]) {
    const ctx = context({ connection: { admit: input => {
      assert.equal(input, req)
      return { rejection: status }
    }, requestRejection: () => { throw new Error('old API must not run') } } })
    assert.equal(checkHttpAccess(ctx, req).status, status)
  }
  assert.equal(checkHttpAccess(context({ connection: { admit: () => ({ peer: peer() }) } }), req), null)
  const guest = { signal: new AbortController().signal, principal: { kind: 'guest' } }
  assert.equal(checkHttpAccess(context({ connection: { admit: () => ({ peer: guest }) } }), req).status, 403)
})

test('WebServer admitted Peer avoids duplicate verification; revoked Peer stays denied', () => {
  const ctx = context({ connection: { admit: () => { throw new Error('already admitted') } } })
  const lifetime = new AbortController()
  assert.equal(checkHttpAccess(ctx, {}, { signal: lifetime.signal, principal: { kind: 'owner' } }), null)
  assert.equal(checkHttpAccess(ctx, {}, { signal: lifetime.signal, principal: { kind: 'guest' } }).status, 403)
  // principal 缺失时保持放行：过渡期宿主可能传的不是 Peer
  assert.equal(checkHttpAccess(ctx, {}, { signal: lifetime.signal }), null)
  lifetime.abort()
  assert.equal(checkHttpAccess(ctx, {}, { signal: lifetime.signal }).status, 401)
  assert.equal(checkHttpAccess(ctx, {}, {}).status, 503)
})

test('HTTP adapters fail closed on missing and malformed current services', () => {
  for (const connection of [null, { admit: true }, { admit: () => null }, { admit: () => ({}) },
    { admit: () => ({ peer: {} }) }, { requestRejection: true }]) {
    assert.equal(checkHttpAccess(context({ connection }), {}).status, 503)
  }
})

test('legacy and transitional HTTP adapters remain usable', () => {
  assert.equal(checkHttpAccess(context({ connection: { requestRejection: () => null } }), {}), null)
  assert.equal(checkHttpAccess(context({ connection: {} }), {}), null)
  const refused = checkHttpAccess(context({ connection: { requestRejection: () => ({ status: 418, message: 'legacy' }) } }), {})
  assert.equal(refused.status, 418)
  assert.equal(refused.message, 'legacy')
})

test('legacy Host admission counts as the owner browser, but cannot retain a prefilled peer', async () => {
  const { makeGuarded, ownerDenied } = await import('../lib/observe-http.js')
  const req = { admittedPeer: { principal: { kind: 'owner' } } }
  let denied
  await makeGuarded(context({ connection: { requestRejection: () => null } }), '')(request => { denied = ownerDenied(request) })(req, {})
  assert.equal(req.admittedPeer, undefined)
  assert.equal(req.hostAdmission, 'host-verified')
  assert.equal(denied, null)
  // 没经过宿主准入的请求、或明确不是主人的 Peer，仍然按非主人拒绝。
  assert.equal(ownerDenied({}).code, 403)
  assert.equal(ownerDenied({ admittedPeer: { principal: { kind: 'guest' } } }).code, 403)
})
