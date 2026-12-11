import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import crypto from 'node:crypto'
import { appendEvent, paths, readEvents } from '../lib/store.js'
import { loadConfig } from '../lib/settings.js'
import { rememberHerSession, forgetHerSession } from '../lib/restrict.js'
import { registerMemoryProvider, memoryProviderStatus, memoryContextFor, recallMemory } from '../lib/memory-provider.js'
import { MEMORY_CAPABILITIES } from '../lib/memory-contract.js'

// 主人侧入口不再从模块导出：用注册返回的 owner API，按 root 记住。
const owners = new Map()
async function start(ctx, options = {}) {
  const dispose = await registerMemoryProvider(ctx, options)
  if (dispose?.owner) owners.set(String(options.root), dispose.owner)
  return dispose
}
const setMemoryProvider = (root, options = {}) => {
  const owner = owners.get(String(root))
  const tools = owner.status().providers.find(row => row.id === options.backend)?.tools || []
  return owner.set({ approvedTools: [...tools], ...options })
}
const abandonMemoryProvider = root => owners.get(String(root)).abandon()
const confirmMemoryRequest = (root, id) => owners.get(String(root)).confirm(id)
const denyMemoryRequest = (root, id) => owners.get(String(root)).deny(id)
const resumeMemoryProvider = root => owners.get(String(root)).resume()

test('fish discovers a capability provider, delegates one confirmed connection and keeps source event IDs', async () => {
  const root = await mkdtemp(join(tmpdir(), 'fish-memory-provider-'))
  let dispose
  try {
    const seed = await appendEvent({ type: 'seed', text: 'A beginning.' }, { source: 'system' }, root)
    await writeFile(join(root, 'home.json'), JSON.stringify({ sessionId: 'fish-desk' }))
    rememberHerSession('fish-desk', paths(root).herDir)
    let descriptor, connected = false, projections = 0
    let snapshot
    const hash = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex')
    const manifest = { protocol: 'dsh.memory-integration', version: 1, provider: 'example.memory',
      capabilities: MEMORY_CAPABILITIES }
    const service = { manifest, registerConsumer(value) {
      descriptor = value
      return { manifest, status: () => ({ connected }), bindSession: async () => {}, releaseSession() {},
        read: async () => ({}), write: async () => ({}), update: async () => ({}), ingest: async () => ({}), consolidate: async () => ({}),
        transfer: { exportSnapshot: () => snapshot, backup: async () => 'provider-backup', freeze: async () => { connected = false },
          stage: async value => { snapshot = value; return { hash: hash(value), count: value.entries.length } },
          activate: async () => { connected = true; await descriptor.setEnabled(true) }, removeSource: async () => { snapshot = null } },
        async setConnection({ enabled, confirmed }) { if (enabled && !confirmed) throw new Error('confirmation required'); await descriptor.setEnabled(enabled); connected = enabled },
        async project() { projections++; return { id: 'mem-example', status: 'active' } },
        async recall() { return { files: [{ name: 'mem-example', entry: { title: 'Brass telescope', content: 'Stored in the cabinet.' } }] } },
        dispose() { connected = false } }
    } }
    const ctx = { get: name => name === 'memoryIntegration' ? service : null, on: () => () => {} }
    dispose = await start(ctx, { root })
    assert.equal(memoryProviderStatus(root).detected, true)
    assert.equal(memoryProviderStatus(root).connected, false)
    assert.equal(descriptor.ownerId, seed.id)
    await assert.rejects(setMemoryProvider(root, { backend: 'example.memory' }), /confirmation/)
    await setMemoryProvider(root, { backend: 'example.memory', confirmed: true })
    assert.equal((await loadConfig(root)).config.memory.backend, 'example.memory')
    const event = await appendEvent({ type: 'utterance', text: 'The brass telescope is in the cabinet.', sessionId: 'fish-desk' }, { source: 'system' }, root)
    const recalled = await recallMemory(root, { query: 'telescope' }, { agent: { session: { header: { id: 'fish-desk' } } } })
    assert.equal(recalled.found, true)
    assert.match(recalled.text, /mem-example/)
    assert.ok(projections >= 1)
    assert.equal((await readEvents(root)).events.find(row => row.id === event.id).id, event.id)
    await setMemoryProvider(root, { backend: 'native', confirmed: true })
    assert.equal((await loadConfig(root)).config.memory.backend, 'native')
    assert.equal(memoryProviderStatus(root).connected, false)
    assert.equal(memoryProviderStatus(root).transfer.phase, 'complete')
    forgetHerSession('fish-desk', paths(root).herDir)
  } finally { await dispose?.(); await rm(root, { recursive: true, force: true }) }
})

test('unknown private rooms never acquire the owner desk scope', async () => {
  const root = await mkdtemp(join(tmpdir(), 'fish-memory-context-'))
  try {
    await writeFile(join(root, 'home.json'), JSON.stringify({ sessionId: 'home-room', rotatedFrom: 'previous-room' }))
    await writeFile(join(root, 'channels.json'), JSON.stringify({ list: [{ key: 'qq:group:7', scene: 'group', sessionId: 'group-room' }, { key: 'qq:guest:8', scene: 'private', sessionId: 'guest-room' }] }))
    assert.equal(memoryContextFor(root, 'home-room').channelId, memoryContextFor(root, 'previous-room').channelId)
    assert.notEqual(memoryContextFor(root, 'guest-room').channelId, memoryContextFor(root, 'home-room').channelId)
    assert.notEqual(memoryContextFor(root, 'unknown-room').channelId, memoryContextFor(root, 'home-room').channelId)
    assert.match(memoryContextFor(root, 'group-room').channelId, /^group:/)
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('a missing peer is visible and cannot be enabled by writing configuration through the connection API', async () => {
  const root = await mkdtemp(join(tmpdir(), 'fish-memory-offline-'))
  let dispose
  try {
    await appendEvent({ type: 'seed', text: 'A beginning.' }, { source: 'system' }, root)
    dispose = await start({ get() { return null }, on: () => () => {} }, { root })
    assert.equal(memoryProviderStatus(root).detected, false)
    await assert.rejects(setMemoryProvider(root, { backend: 'memu', confirmed: true }), /unavailable/)
    assert.equal((await loadConfig(root)).config.memory.backend, 'native')
  } finally { await dispose?.(); await rm(root, { recursive: true, force: true }) }
})
