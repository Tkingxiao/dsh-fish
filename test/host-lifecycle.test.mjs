import { test } from 'node:test'
import assert from 'node:assert/strict'
import { disposerOf } from '../lib/host-compat/lifecycle.js'
import { registerMake } from '../lib/make.js'
import { registerProactive } from '../lib/proactive.js'
import { registerObserve } from '../lib/observe.js'

test('compound tool registrations withdraw both work tools exactly once', () => {
  const names = new Set()
  let removals = 0
  const ctx = { tools: { register(def) {
    names.add(def.name)
    return () => { removals++; names.delete(def.name) }
  } } }
  const dispose = disposerOf([registerMake(ctx), registerProactive(ctx)])
  assert.deepEqual([...names], ['her_make', 'her_work', 'her_say'])
  dispose()
  dispose()
  assert.equal(names.size, 0)
  assert.equal(removals, 3)
})

test('observer without WebServer still withdraws its session listeners', () => {
  let listeners = 0
  const ctx = { get: () => null, on() { listeners++; return () => { listeners-- } } }
  const observer = registerObserve(ctx, { root: '/unused-host-compat-fixture' })
  assert.ok(listeners > 0)
  observer.dispose()
  observer.dispose()
  assert.equal(listeners, 0)
})
