// trillion v1 契约层的纯函数测试。
// 为什么单独测：这里只做参数翻译和响应归一化，不起代理；契约错了要能在这里红。
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildSearchRequest,
  formatExpandedMessages,
  normalizeSearchResponse,
  remoteRolePlan,
} from '../lib/trillion-history.js'

test('remoteRolePlan：她/你 能映射，名字和场合明确拒绝', () => {
  assert.deepEqual(remoteRolePlan({ speaker: '她' }), { ok: true, roles: ['assistant'], note: '' })
  const you = remoteRolePlan({ speaker: '你' })
  assert.equal(you.ok, true)
  assert.deepEqual(you.roles, ['user'])
  assert.match(you.note, /group|别人|不是她/i)
  assert.equal(remoteRolePlan({ identity: 'her' }).ok, true)
  assert.equal(remoteRolePlan({}).ok, true)
  assert.equal(remoteRolePlan({}).roles.length, 0)

  const named = remoteRolePlan({ speaker: '小月' })
  assert.equal(named.ok, false)
  assert.match(named.error, /小月/)
  assert.match(named.error, /不是档案里没有/)
  assert.equal(remoteRolePlan({ scene: 'group' }).ok, false)
  assert.equal(remoteRolePlan({ identity: 'other' }).ok, false)
  assert.equal(remoteRolePlan({ speaker: '她', identity: 'owner' }).ok, false)
})

test('buildSearchRequest：days/from 取更晚起点，roles 与 includeUndated 只在需要时出现', () => {
  const now = Date.parse('2026-12-09T00:00:00+08:00')
  const body = buildSearchRequest({
    query: '猫',
    conversationIds: ['a', 'a', 'b'],
    days: 7,
    fromMs: now - 10 * 86400000,
    toMs: now - 86400000,
    limit: 99,
    offset: 20,
    includeUndated: true,
    roles: ['user', 'assistant', 'user'],
    now,
  })
  assert.deepEqual(body.conversationIds, ['a', 'b'])
  assert.equal(body.limit, 20)
  assert.equal(body.offset, 20)
  assert.equal(body.includeUndated, true)
  assert.deepEqual(body.roles, ['user', 'assistant'])
  assert.equal(body.since, new Date(now - 7 * 86400000).toISOString())
  assert.equal(body.until, new Date(now - 86400000).toISOString())

  const plain = buildSearchRequest({ conversationIds: ['a'], now })
  assert.equal('since' in plain, false)
  assert.equal('until' in plain, false)
  assert.equal('includeUndated' in plain, false)
  assert.equal('roles' in plain, false)

  assert.throws(() => buildSearchRequest({ conversationIds: [] }), /至少要有 1 个/)
  assert.throws(
    () => buildSearchRequest({ conversationIds: Array.from({ length: 9 }, (_, i) => `s${i}`) }),
    /最多查 8 个/,
  )
  assert.throws(() => buildSearchRequest({ conversationIds: ['a'], offset: 201 }), /offset 最大 200/)
  assert.throws(() => buildSearchRequest({ conversationIds: ['a'], offset: 300 }), /offset 最大 200/)
})

test('normalizeSearchResponse：ref 也接受字符串 m00001', () => {
  const out = normalizeSearchResponse({
    v: 1,
    results: [{ conversationId: 'room-1', blockId: 'b9', ref: 'm00050', summary: '单点命中', expandable: true }],
  }, { offset: 0 })
  assert.equal(out.rows.length, 1)
  assert.deepEqual(out.rows[0].ref, { start: 'm00050', end: 'm00050' })
  assert.equal(out.rows[0].id, 'b9')
})

test('normalizeSearchResponse：去重、occurredAt 回退 seenAt、undated 汇总', () => {
  const json = {
    v: 1,
    results: [
      {
        conversationId: 'room-1',
        blockId: 'b1',
        ref: { start: 'm00010', end: 'm00020' },
        occurredAt: { at: 1000 },
        roles: ['user'],
        score: 1,
        summary: '旧摘要',
        expandable: true,
      },
      {
        conversationId: 'room-1',
        blockId: 'b2',
        ref: { start: 'm00010', end: 'm00020' },
        occurredAt: { at: 1000 },
        roles: ['user'],
        score: 9,
        summary: '新摘要',
        expandable: true,
      },
      {
        conversationId: 'room-2',
        ref: { start: 'm00030', end: 'm00040' },
        occurredAt: null,
        seenAt: { start: 2000, end: 3000 },
        roles: [],
        score: null,
        summary: '',
        expandable: false,
      },
      { conversationId: 'room-2', ref: { start: '' }, summary: '坏 ref' },
    ],
    perConversation: [
      { conversationId: 'room-1', undated: 2, state: 'ready' },
      { conversationId: 'room-2', undated: 3, state: 'degraded' },
    ],
    indexVersion: 'idx-7',
    indexState: 'ready',
    hasMore: true,
    nextOffset: 21,
    truncated: false,
  }
  const out = normalizeSearchResponse(json, { offset: 20 })
  assert.equal(out.rows.length, 2)
  assert.equal(out.rows[0].score, 9)
  assert.equal(out.rows[0].excerpt, '新摘要')
  assert.equal(out.rows[1].ts, 3000)
  assert.equal(out.rows[1].day, '1970-01-01')
  assert.equal(out.undated, 5)
  assert.equal(out.total, 23)
  assert.equal(out.totalKnown, false)
  assert.equal(out.hasMore, true)
  assert.equal(out.nextOffset, 21)
  assert.equal(out.states['room-2'], 'degraded')
  assert.equal(out.indexVersion, 'idx-7')
  assert.equal(out.truncated, false)
})

test('formatExpandedMessages：角色标签和缺失段', () => {
  const text = formatExpandedMessages([
    { role: 'user', ref: 'm00001', text: '在吗' },
    { role: 'assistant', ref: 'm00002', text: '在' },
    { role: 'tool', ref: 'm00003', text: '调用工具' },
    { role: 'user', ref: 'm00004', text: '他：原文已带前缀' },
    { role: 'assistant', ref: 'm00005', text: '她：她自己的话' },
  ], [{ start: 'm00010', end: 'm00012', reason: 'compacted_overwrote' }])
  assert.match(text, /\[m00001\] 对方：在吗/)
  assert.match(text, /\[m00002\] 她：在/)
  assert.match(text, /\[m00004\] 他：原文已带前缀/)
  assert.match(text, /\[m00005\] 她：她自己的话/)
  assert.equal(text.includes('你：她：'), false)
  assert.match(text, /\[m00003\] 工具：调用工具/)
  assert.match(text, /缺：m00010–m00012（compacted_overwrote）/)
})
