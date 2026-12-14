// trillion v1 契约层的纯函数测试。
// 为什么单独测：这里只做参数翻译和响应归一化，不起代理；契约错了要能在这里红。
import test from 'node:test'
import assert from 'node:assert/strict'
import {
  buildExpandRequest,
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

test('展开时按记录角色区分来信里的发送参数、她的拟稿和工具回执', () => {
  const out = formatExpandedMessages([
    { role: 'user', ref: 'm00031', text: '{"chat":"claude:desk","text":"她：改到明天"}' },
    { role: 'assistant', ref: 'm00032', text: '[tool call: im_send] {"chat":"claude:desk","text":"主人：今天见"}' },
    { role: 'tool', ref: 'm00033', text: '[tool result: im_send] {"ok":false,"message":"没发出去"}' },
    { role: 'user', ref: 'm00034', text: '她：这是在引用' },
    { role: 'tool', ref: 'm00035', text: '[tool result: im_send] 已发到 qq:private:10000012。分成 2 条发的。旧版提示' },
    { role: 'user', ref: 'm00036', text: '[tool result: im_send] 已发到 qq:private:10000012。' },
  ])
  assert.match(out, /〔来信里的发送片段〕\[m00031\] 对方：「她：改到明天」/)
  assert.match(out, /〔拟发，未核实发出〕\[m00032\] 她：「主人：今天见」/)
  assert.match(out, /\[m00033\] 工具：没发出去/)
  assert.match(out, /\[m00034\] 对方：「她：这是在引用」/)
  assert.match(out, /\[m00035\] 工具：已发到〔地址略〕。分成 2 条发的。…/)
  assert.doesNotMatch(out, /旧版提示|10000012|qq:private/)
  assert.equal(out.match(/已发到/g)?.length, 1)
})

test('formatExpandedMessages：真 1.1.0 截断时明确标出来', () => {
  const text = formatExpandedMessages([{ role: 'user', ref: 'm00001', text: '很长的一段' }], [], { truncated: true })
  assert.match(text, /原文后面还有/)
})

test('formatExpandedMessages：R6 剥除 acp/路由头/user_message 信封/im_send 与过滤折叠摘要行', () => {
  const out = formatExpandedMessages([
    {
      role: 'user',
      ref: 'm00010',
      text: '<acp tokens="12" type="text">m00010</acp>\n（小树 · qq:private:10000012）<user_message nickname="阿树" qq="10000012" mid="20000012">明天去天文台吗</user_message>',
    },
    {
      role: 'assistant',
      ref: 'm00011',
      text: '[tool call: im_send] {"chat":"qq:private:10000012","text":"去呀，记得带外套"}',
    },
    {
      role: 'tool',
      ref: 'm00012',
      text: '[tool result: im_send] {"ok":true,"mid":"30000012"}',
    },
    {
      role: 'assistant',
      ref: 'm00013',
      text: '[Compressed conversation section]\n早先对话折叠摘要',
    },
    {
      role: 'user',
      ref: 'm00014',
      text: '（群友乙 · qq:group:30000012）顺便带份点心 qq="30000015" mid="30000016" 987654321',
    },
  ], [], { ownerLabel: '阿树', slotName: '阿树', ownerIds: ['10000012'], includeGroup: false })

  assert.match(out, /\[m00010\] 阿树：明天去天文台吗/)
  assert.match(out, /\[m00011\] 她：去呀，记得带外套/)
  assert.match(out, /\[m00014\] 阿树：顺便带份点心/)
  assert.equal(out.includes('<acp'), false)
  assert.equal(out.includes('<user_message'), false)
  assert.equal(out.includes('qq:private:'), false)
  assert.equal(out.includes('qq:group:'), false)
  assert.equal(out.includes('10000012'), false)
  assert.equal(out.includes('20000012'), false)
  assert.equal(out.includes('30000012'), false)
  assert.equal(out.includes('987654321'), false)
  assert.equal(out.includes('qq='), false)
  assert.equal(out.includes('mid='), false)
  assert.equal(out.includes('im_send'), false)
  assert.equal(out.includes('[Compressed conversation section]'), false)

  // 只在明确传入这个称呼时使用它。没有配置时，来信不替双方决定称呼。
  const wrapped = '<user_message nickname="小明" qq="10000012">晚上好</user_message>'
  assert.equal(formatExpandedMessages([{ role: 'user', text: wrapped }]), '对方：晚上好')
  const noSlot = formatExpandedMessages([
    {
      role: 'user',
      ref: 'm00020',
      text: '<user_message nickname="小明" qq="10000012" mid="20000012">晚上好</user_message>',
    },
  ], [], { ownerLabel: '主人', ownerIds: ['10000012'], includeGroup: false })
  assert.equal(noSlot, '[m00020] 主人：晚上好')
})

test('normalizeSearchResponse：透传 tooBroad=true', () => {
  const out = normalizeSearchResponse({
    v: 1,
    results: [],
    tooBroad: true,
    perConversation: [{ conversationId: 'room-1', undated: 0, state: 'ready' }],
  })
  assert.equal(out.tooBroad, true)
})

test('buildExpandRequest：__tail__ 传 blockId 且 >2000 ref 区间钳制到最新 2000 条', () => {
  const tailReq = buildExpandRequest({ sessionId: 's1', blockId: '__tail__', ref: { start: 'm00001', end: 'm02500' } })
  assert.deepEqual(tailReq, { conversationId: 's1', audience: 'owner', excludeGroup: true, blockId: '__tail__' })
  assert.equal('ref' in tailReq, false)

  const clampedReq = buildExpandRequest({ sessionId: 's1', blockId: 'b1', ref: { start: 'm00001', end: 'm02500' } })
  assert.deepEqual(clampedReq, { conversationId: 's1', audience: 'owner', excludeGroup: true, ref: { start: 'm00501', end: 'm02500' } })

  const normalReq = buildExpandRequest({ sessionId: 's1', blockId: 'b1', ref: { start: 'm00010', end: 'm00050' } }, { includeGroup: true })
  assert.deepEqual(normalReq, { conversationId: 's1', audience: 'owner', ref: { start: 'm00010', end: 'm00050' } })
})
