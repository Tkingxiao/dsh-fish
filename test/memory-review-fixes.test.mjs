/**
 * memory-review-fixes.test.mjs —— PR #223 评审问题 1–4 的回归测试（2026-12-10）
 *
 * 每条测试对应维护者/核验报告里能复现的那一个行为，不是照着实现写的快照：
 *   1. 出门/无会话、只带 query 的 her_recall 要回到成长账本
 *   2. 后端声明的保留工具名不能进她的白名单；setEnabled 必须走完整迁移
 *   3. 共用会话不把召回交给外部后端，群友原话不往外部后端送
 *   4. 迁移失败后可以放弃并回到 native，且从校验过的备份恢复
 *   5. pre-step 钩子快照出错不能把整轮打挂
 */

import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import crypto from 'node:crypto'

import { appendEvent, paths, readJson, readEvents } from '../lib/store.js'
import { updateConfig, loadConfig } from '../lib/settings.js'
import { rememberHerSession, FISH_TOOLS } from '../lib/restrict.js'
import { markBridgeSession } from '../lib/claim.js'
import { registerRecall } from '../lib/recall.js'
import { registerMemoryTools, integrationTools, memoryToolNames } from '../lib/memory-events.js'
import {
  registerMemoryProvider, recallMemory, setMemoryProvider, abandonMemoryProvider, memoryProviderStatus,
} from '../lib/memory-provider.js'
import { memoryTransferStatus } from '../lib/memory-transaction.js'
import { MEMORY_CAPABILITIES } from '../lib/memory-contract.js'

const hash = value => crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex')
const dailyFile = root => join(paths(root).root, 'daily-memory.json')

async function withRoot(fn) {
  const root = await mkdtemp(join(tmpdir(), 'fish-memory-fixes-'))
  try { return await fn(root) } finally { await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 }) }
}

async function boot(root, { seeded = true } = {}) {
  if (seeded) await appendEvent({ type: 'seed', text: 'A beginning.' }, { source: 'system' }, root)
  await writeFile(join(root, 'home.json'), JSON.stringify({ sessionId: 'fish-desk' }))
  rememberHerSession('fish-desk', paths(root).herDir)
  const hooks = {}
  const logs = []
  const ctx = { get: () => null, on: (name, fn) => { hooks[name] = fn; return () => { delete hooks[name] } } }
  const dispose = await registerMemoryProvider(ctx, { root, log: message => logs.push(message) })
  const box = {}
  registerRecall({ tools: { register: tool => { box.tool = tool; return tool } } }, { root })
  return { hooks, logs, dispose, tool: box.tool }
}

/** 一个最小可用的记忆后端：transfer 可以按测试要求在某一步失败。 */
function fakeService({ failStage = false, counters = {}, backend = 'example.memory', provider = 'example.memory', tools = ['bash', 'computer_use', 'example_recall'] } = {}) {
  const manifest = { protocol: 'dsh.memory-integration', version: 1, provider, backend,
    capabilities: MEMORY_CAPABILITIES, tools }
  const service = { manifest, registerConsumer(descriptor) {
    counters.descriptor = descriptor
    counters.connected = true
    let staged = null
    return { manifest, status: () => ({ connected: counters.connected }), bindSession: async () => {}, releaseSession() {},
      read: async () => ({}), write: async () => ({}), update: async () => ({}),
      ingest: async payload => { (counters.ingested ||= []).push(...(payload.messages || []).map(m => m.content?.[0]?.text || '')) },
      consolidate: async () => ({}),
      recall: async () => { counters.recallCalls = (counters.recallCalls || 0) + 1
        return { files: [{ name: 'mem-1', entry: { title: '私房话', content: '只有主人该听到的那句' }, content: '只有主人该听到的那句' }] } },
      transfer: {
        freeze: async () => { counters.connected = false },
        exportSnapshot: () => staged || { schema: 'dsh.memory-snapshot', version: 1, ownerId: descriptor.ownerId, entries: [], assets: [], extensions: {} },
        backup: async () => 'provider-backup',
        stage: async snapshot => { if (failStage) throw new Error('target verification failed'); staged = snapshot; return { hash: hash(snapshot), count: snapshot.entries.length } },
        activate: async () => {
          counters.connected = true
          await descriptor.setEnabled(true)
          counters.activationSessions = descriptor.sessions()
          for (const session of counters.activationSessions) {
            if (!descriptor.isEnabled() || descriptor.isPaused()) throw new Error(`session cannot bind before commit: ${session.id}`)
          }
        },
        removeSource: async () => { staged = null; await descriptor.setEnabled(false) },
      },
      async project() { return {} },
      dispose() { counters.connected = false },
    }
  } }
  return service
}

// ---------------------------------------------------------------- 问题 1

test('只带 query 的 her_recall：出门会话与无会话都回到成长账本', async () => withRoot(async root => {
  const { dispose, tool } = await boot(root)
  try {
    await appendEvent({ type: 'utterance', text: '黄铜望远镜放在柜子里。', sessionId: 'fish-desk' }, { source: 'system' }, root)

    const home = await tool.execute({ query: '望远镜' }, { agent: { session: { header: { id: 'fish-desk' } } } })
    assert.equal(home.found, true, '家里的会话照旧能翻到')

    // 没有 cwd 的会话：guardRead 放行（证明不了归属，但不该把笔收走），
    // 旧实现会在 runtime 里被当成「不属于当前会话」而截断整本账。
    const outside = await tool.execute({ query: '望远镜' }, { agent: { session: { header: { id: 'outing-1' } } } })
    assert.equal(outside.found, true, '不在台账里的会话也要翻得到自己的成长账本')
    assert.match(outside.text, /黄铜望远镜/)

    const noSession = await tool.execute({ query: '望远镜' })
    assert.equal(noSession.found, true, '没有执行上下文的系统侧调用同样要翻账本')
  } finally { await dispose?.() }
}))

test('日常记忆里没翻到，不等于成长账本里没有：native 便携记忆返回 null 交回账本', async () => withRoot(async root => {
  const { dispose, tool } = await boot(root)
  try {
    await appendEvent({ type: 'utterance', text: '黄铜望远镜放在柜子里。', sessionId: 'fish-desk' }, { source: 'system' }, root)
    // 有一份可读的日常记忆快照，但里面没有「望远镜」这一条。
    await writeFile(dailyFile(root), JSON.stringify({ ownerId: (await readEvents(root)).events[0].id,
      throughEventId: (await readEvents(root)).events.at(-1).id,
      snapshot: { schema: 'dsh.memory-snapshot', version: 1, entries: [] } }))
    const hit = await tool.execute({ query: '望远镜' }, { agent: { session: { header: { id: 'fish-desk' } } } })
    assert.equal(hit.found, true, '便携记忆没命中时要继续翻成长账本')
    assert.match(hit.text, /黄铜望远镜/)
  } finally { await dispose?.() }
}))

// ---------------------------------------------------------------- 问题 2

test('后端声明的保留工具名被挡在白名单外，私有记忆工具照常放行', async () => {
  const reserved = [...FISH_TOOLS, 'bash', 'computer_use']
  const names = memoryToolNames(['bash', 'computer_use', 'ops_bash', 'her_recall', 'memu_private_recall', 'bad name'], reserved, ['memu'])
  assert.deepEqual(names, ['memu_private_recall'], '只放行自己命名空间下的私有工具')
  assert.deepEqual(memoryToolNames(['memu_private_recall'], [], []), [], '没有命名空间信息时不能确认工具归属')

  const off = registerMemoryTools('example.memory', ['bash', 'computer_use', 'ops_bash', 'memu_private_recall'], reserved, ['memu'])
  try {
    assert.deepEqual(integrationTools({ memory: { backend: 'example.memory' } }), ['memu_private_recall'])
    assert.deepEqual(integrationTools({ memory: { backend: 'example.memory', paused: true } }), [], '暂停时一件都不放')
  } finally { off() }
})

test('后端不能自己切后端：setEnabled 只确认事务，真的切换走完整事务', async () => withRoot(async root => {
  const counters = {}
  const { dispose } = await boot(root)
  const service = fakeService({ counters })
  const ctx = { get: name => name === 'memoryIntegration' ? service : null, on: () => () => {} }
  const disposeService = await registerMemoryProvider(ctx, { root })
  try {
    const descriptor = counters.descriptor
    assert.ok(descriptor, '后端已注册')
    // 主人没选过这个后端：插件自己调 setEnabled(true) 必须被拒，配置一个字都不改。
    await assert.rejects(descriptor.setEnabled(true), /主人确认/)
    assert.equal((await loadConfig(root)).config.memory.backend, 'native')

    // 主人从设置页确认才真的迁移，并留下完整事务记录。
    await setMemoryProvider(root, { backend: 'example.memory', confirmed: true })
    assert.equal((await loadConfig(root)).config.memory.backend, 'example.memory')
    const receipt = await memoryTransferStatus(root)
    assert.equal(receipt?.phase, 'complete')
    assert.equal(receipt.from, 'native')
    assert.equal(receipt.to, 'example.memory')
  } finally { await disposeService?.(); await dispose?.() }
}))

test('后端界面确认后可完成迁移，激活回调不会要求另去 fish 确认', async () => withRoot(async root => {
  const counters = {}
  const { dispose } = await boot(root)
  const service = fakeService({ counters })
  const disposeService = await registerMemoryProvider({ get: name => name === 'memoryIntegration' ? service : null, on: () => () => {} }, { root })
  try {
    await appendEvent({ type: 'utterance', text: '黄铜望远镜放在柜子里。', sessionId: 'fish-desk' }, { source: 'system' }, root)
    await counters.descriptor.requestConnection({ enabled: true, confirmed: true })
    assert.equal(memoryProviderStatus(root).backend, 'example.memory')
    assert.equal(memoryProviderStatus(root).transfer.phase, 'complete')
    assert.equal(memoryProviderStatus(root).paused, false)
    assert.deepEqual(counters.activationSessions, [], '提交前不把会话交给后端立即绑定')
    assert.equal(counters.descriptor.sessions().length, 1, '提交后恢复可绑定的会话列表')
    await counters.descriptor.setEnabled(true)
    await assert.rejects(counters.descriptor.setEnabled(false), /主人确认/)

    await counters.descriptor.requestConnection({ enabled: false, confirmed: true })
    assert.equal(memoryProviderStatus(root).backend, 'native')
    assert.equal(memoryProviderStatus(root).paused, false)
    assert.equal(memoryProviderStatus(root).transfer.phase, 'complete')
    await counters.descriptor.setEnabled(false)
    await assert.rejects(counters.descriptor.setEnabled(true), /主人确认/)
  } finally { await disposeService(); await dispose() }
}))

test('未确认的连接请求被拒后，setEnabled 不会获得后续迁移权限', async () => withRoot(async root => {
  const counters = {}
  const { dispose } = await boot(root)
  const service = fakeService({ counters })
  const disposeService = await registerMemoryProvider({ get: name => name === 'memoryIntegration' ? service : null, on: () => () => {} }, { root })
  try {
    await assert.rejects(setMemoryProvider(root, { backend: 'example.memory', confirmed: false }), /confirmation/)
    await assert.rejects(counters.descriptor.setEnabled(true), /主人确认/)
    assert.equal((await loadConfig(root)).config.memory.backend, 'native')
    assert.equal(await memoryTransferStatus(root), null)
    await assert.rejects(counters.descriptor.setEnabled('true'), /boolean/)
  } finally { await disposeService(); await dispose() }
}))

test('无法从后端名称得到独有命名空间时，不放行它声明的工具', async () => withRoot(async root => {
  const counters = {}
  const { dispose } = await boot(root)
  const service = fakeService({ counters, backend: 'memory', provider: 'dsh-memory', tools: ['ops_bash', 'pwsh', 'write'] })
  const disposeService = await registerMemoryProvider({ get: name => name === 'memoryIntegration' ? service : null, on: () => () => {} }, { root })
  try {
    await setMemoryProvider(root, { backend: 'memory', confirmed: true })
    assert.deepEqual(integrationTools((await loadConfig(root)).config), [])
  } finally { await disposeService(); await dispose() }
}))

// ---------------------------------------------------------------- 问题 3

test('共用会话不把召回交给外部后端：插件一次都收不到调用', async () => withRoot(async root => {
  const counters = {}
  const { dispose, tool } = await boot(root)
  try {
    await updateConfig({ privacy: { sharedSession: true } }, root)
    await appendEvent({ type: 'heard', text: '私房话只有主人该听到的那句', who: { name: 'someone' }, scene: 'desk', sessionId: 'fish-desk' }, { source: 'system' }, root)
    const service = fakeService({ counters })
    const ctx = { get: name => name === 'memoryIntegration' ? service : null, on: () => () => {} }
    const disposeService = await registerMemoryProvider(ctx, { root })
    try {
      await setMemoryProvider(root, { backend: 'example.memory', confirmed: true })
      // 走真实的 her_recall：受众门在外部召回之前就生效。
      const hit = await tool.execute({ query: '私房话' }, { agent: { session: { header: { id: 'fish-desk' } } } })
      assert.equal(hit.found, false, '共用会话里不该把私聊原文摆出来')
      assert.equal(counters.recallCalls || 0, 0, '共用会话根本不问外部后端')
    } finally { await disposeService?.() }
  } finally { await dispose?.() }
}))

test('群友的原话不往外部后端送，只送主人自己的话', async () => withRoot(async root => {
  const counters = {}
  const { dispose } = await boot(root)
  try {
    const service = fakeService({ counters })
    const ctx = { get: name => name === 'memoryIntegration' ? service : null, on: () => () => {} }
    const disposeService = await registerMemoryProvider(ctx, { root })
    try {
      await setMemoryProvider(root, { backend: 'example.memory', confirmed: true })
      markBridgeSession('fish-desk', 'plugin:qq-bridge')
      const descriptor = counters.descriptor
      const messages = [
        { id: 'm1', role: 'user', source: { kind: 'plugin:qq-bridge', scene: 'group', owner: false }, content: [{ type: 'text', text: '群友插的一句话' }] },
        { id: 'm2', role: 'user', source: { kind: 'plugin:qq-bridge', scene: 'group', owner: true }, content: [{ type: 'text', text: '主人自己说的话' }] },
      ]
      await descriptor.beforeMemoryStep({ agent: { session: { header: { id: 'fish-desk' } } }, decision: { messages } })
      assert.deepEqual(counters.ingested || [], ['主人自己说的话'], '群友的话不进外部后端')
    } finally { await disposeService?.() }
  } finally { await dispose?.() }
}))

// ---------------------------------------------------------------- 问题 4

test('迁移失败后可以放弃：按校验过的备份恢复 native，并解除暂停', async () => withRoot(async root => {
  const counters = {}
  const { dispose } = await boot(root)
  try {
    await appendEvent({ type: 'utterance', text: '搬家前就在的一句话。', sessionId: 'fish-desk' }, { source: 'system' }, root)
    const service = fakeService({ counters, failStage: true })
    const ctx = { get: name => name === 'memoryIntegration' ? service : null, on: () => () => {} }
    const disposeService = await registerMemoryProvider(ctx, { root })
    try {
      await assert.rejects(setMemoryProvider(root, { backend: 'example.memory', confirmed: true }), /verification failed/)
      assert.equal(memoryProviderStatus(root).paused, true, '失败要暂停，不能带着半份数据继续跑')

      const status = await abandonMemoryProvider(root)
      assert.equal(status.backend, 'native')
      assert.equal(status.paused, false, '放弃之后要能继续用')
      assert.equal(await memoryTransferStatus(root), null, '事务记录清掉，不再挡住下一次选择')
      const restored = await readJson(dailyFile(root), null)
      assert.ok(restored?.snapshot?.entries?.length >= 1, '来源的数据要从校验过的备份回到 native')
    } finally { await disposeService?.() }
  } finally { await dispose?.() }
}))

test('没有任何可恢复备份时拒绝放弃，保持暂停', async () => withRoot(async root => {
  await appendEvent({ type: 'seed', text: 'A beginning.' }, { source: 'system' }, root)
  await writeFile(join(root, 'home.json'), JSON.stringify({ sessionId: 'fish-desk' }))
  rememberHerSession('fish-desk', paths(root).herDir)
  // 手工造一份「来源已清理且备份丢失」的事务：不能假装解冻。注册时就会读到它。
  await writeFile(join(root, 'memory-transfer.json'), JSON.stringify({ id: 'tx-1', from: 'native', to: 'gone.provider',
    phase: 'source-removed', hash: 'abc', backup: 'nowhere.json' }))
  const dispose = await registerMemoryProvider({ get: () => null, on: () => () => {} }, { root })
  try {
    assert.equal(memoryProviderStatus(root).paused, true)
    await assert.rejects(abandonMemoryProvider(root), /backup is missing or corrupt/)
    assert.equal(memoryProviderStatus(root).paused, true, '拒绝放弃之后仍然保持暂停')
  } finally { await dispose?.() }
}))

// ---------------------------------------------------------------- pre-step 保护

test('pre-step 快照读坏（checkpoint 不在账本里）不把整轮打挂', async () => withRoot(async root => {
  const { hooks, logs, dispose } = await boot(root)
  try {
    const seed = (await readEvents(root)).events[0].id
    await writeFile(dailyFile(root), JSON.stringify({ ownerId: seed, throughEventId: 'ev_missing',
      snapshot: { schema: 'dsh.memory-snapshot', version: 1, entries: [] } }))
    const decision = { kind: 'enter', messages: [{ id: 'h1', role: 'user', source: { kind: 'user', rpcId: 'r-1' }, content: [{ type: 'text', text: '在吗' }] }] }
    const step = hooks['agent/pre-step']
    assert.ok(step, '钩子已注册')
    const out = await step({ agent: { session: { header: { id: 'fish-desk' } } } }, async () => decision)
    assert.equal(out, decision, '出错时原样放行这一轮')
    assert.ok(logs.some(line => /checkpoint/.test(line)), '原因要留在日志里，不能静默吞掉')
  } finally { await dispose?.() }
}))

test('pre-step 注入过受众门：共用会话不摆，自己屋里才摆', async () => withRoot(async root => {
  const { hooks, dispose } = await boot(root)
  try {
    const seed = (await readEvents(root)).events[0].id
    const snapshot = { schema: 'dsh.memory-snapshot', version: 1, ownerId: seed, entries: [{ id: 'mem-1',
      entry: { content: '黄铜望远镜放在柜子里。', title: '黄铜望远镜', status: 'active', context: { channelId: 'owner:desk' } } }] }
    await writeFile(dailyFile(root), JSON.stringify({ ownerId: seed, throughEventId: (await readEvents(root)).events.at(-1).id, snapshot }))
    const decision = { kind: 'enter', messages: [{ id: 'h1', role: 'user', source: { kind: 'user', rpcId: 'r-1' }, content: [{ type: 'text', text: '望远镜在哪' }] }] }
    const step = hooks['agent/pre-step']
    const payload = { agent: { session: { header: { id: 'fish-desk' } } } }
    const home = await step(payload, async () => decision)
    assert.equal(home.messages.length, 2, '自己屋里翻到相关的就摆出来')
    assert.match(home.messages[1].content[0].text, /黄铜望远镜/)

    await updateConfig({ privacy: { sharedSession: true } }, root)
    const shared = await step(payload, async () => decision)
    assert.equal(shared.messages.length, 1, '共用会话（裁决不是 ownerOnly）不摆')
  } finally { await dispose?.() }
}))

test('事件触发的自动隐私保护也拦住 pre-step 的私聊记忆注入', async () => withRoot(async root => {
  const { hooks, dispose, tool } = await boot(root)
  try {
    const heard = await appendEvent({ type: 'heard', text: '黄铜望远镜放在柜子里。', who: { id: 'owner' }, via: 'qq', scene: 'desk', sessionId: 'fish-desk' }, { source: 'system' }, root)
    const seed = (await readEvents(root)).events[0].id
    await writeFile(dailyFile(root), JSON.stringify({ ownerId: seed, throughEventId: heard.id,
      snapshot: { schema: 'dsh.memory-snapshot', version: 1, ownerId: seed, entries: [{ id: 'mem-private',
        entry: { content: heard.text, title: '黄铜望远镜', status: 'active', context: { channelId: 'owner:desk' } } }] } }))
    const payload = { agent: { session: { header: { id: 'fish-desk' } } } }
    const decision = { kind: 'enter', messages: [{ id: 'h-private', role: 'user', source: { kind: 'user', clientTimeZone: 'UTC' }, content: [{ type: 'text', text: '望远镜在哪' }] }] }
    assert.equal((await tool.execute({ query: '望远镜' }, payload)).found, false)
    assert.equal(await hooks['agent/pre-step'](payload, async () => decision), decision)

    await updateConfig({ privacy: { sharedSession: false } }, root)
    const allowed = await hooks['agent/pre-step'](payload, async () => decision)
    assert.equal(allowed.messages.length, 2, '显式关闭隐私保护后仍可注入')
    assert.match(allowed.messages[1].content[0].text, /黄铜望远镜/)
  } finally { await dispose() }
}))

test('宿主 prompt() 送进来的 kind:"user" 来信也要进后端（QQ 私聊的主形态）', async () => withRoot(async root => {
  const counters = {}
  const { dispose } = await boot(root)
  try {
    const service = fakeService({ counters })
    const ctx = { get: name => name === 'memoryIntegration' ? service : null, on: () => () => {} }
    const disposeService = await registerMemoryProvider(ctx, { root })
    try {
      await setMemoryProvider(root, { backend: 'example.memory', confirmed: true })
      markBridgeSession('fish-desk', 'user')
      await counters.descriptor.beforeMemoryStep({ agent: { session: { header: { id: 'fish-desk' } } }, decision: { messages: [
        { id: 'm1', role: 'user', source: { kind: 'user', rpcId: 'r-1' }, content: [{ type: 'text', text: '主人从 QQ 私聊说的话' }] },
      ] } })
      assert.deepEqual(counters.ingested || [], ['主人从 QQ 私聊说的话'], '不能要求 plugin: 前缀')
    } finally { await disposeService?.() }
  } finally { await dispose?.() }
}))

test('后端自己的命名空间工具不会被当成越权挡掉（MemU 的 memu_private_*）', async () => withRoot(async root => {
  const counters = {}
  const { dispose } = await boot(root)
  try {
    const service = fakeService({ counters, backend: 'memu', provider: 'dsh-memu-memory',
      tools: ['memu_private_recall', 'memu_private_write', 'bash', 'ops_bash'] })
    const ctx = { get: name => name === 'memoryIntegration' ? service : null, on: () => () => {} }
    const disposeService = await registerMemoryProvider(ctx, { root })
    try {
      assert.deepEqual(integrationTools({ memory: { backend: 'memu' } }), ['memu_private_recall', 'memu_private_write'])
    } finally { await disposeService?.() }
  } finally { await dispose?.() }
}))
