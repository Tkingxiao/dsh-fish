import test from 'node:test'
import assert from 'node:assert/strict'
import {
  PROJECTION_VERSION, beginTurn, recordSections, recordContext, projectionFor, resetProjection,
} from '../lib/projection.js'

test('投影：按轮清空，版本与轮号稳定', () => {
  resetProjection()
  beginTurn('s1')
  recordSections('s1', [{ name: 'fish:identity', order: 8500, text: '甲' }])
  recordContext('s1', { name: 'fish:cue', order: 9000, text: '乙' })
  const first = projectionFor('s1')
  assert.equal(first.projectionVersion, PROJECTION_VERSION)
  assert.equal(first.sessionId, 's1')
  assert.equal(first.turnId, 's1:1')
  assert.deepEqual(first.sections.map(s => [s.name, s.text]), [['fish:identity', '甲']])
  assert.deepEqual(first.context.map(s => [s.name, s.text]), [['fish:cue', '乙']])

  beginTurn('s1')
  const second = projectionFor('s1')
  assert.equal(second.turnId, 's1:2')
  assert.equal(second.sections.length, 0)
  assert.equal(second.context.length, 0)
})

test('投影：同名 context 覆盖，text 函数现求值', () => {
  resetProjection()
  beginTurn('s')
  recordContext('s', { name: 'fish:time', order: 1, text: '上午' })
  recordContext('s', { name: 'fish:time', order: 1, text: () => '晚上' })
  assert.deepEqual(projectionFor('s').context.map(row => row.text), ['晚上'])
})

test('投影：深冻结，适配器改不动', () => {
  resetProjection()
  beginTurn('s')
  recordSections('s', [{ name: 'fish:identity', text: '原文' }])
  const view = projectionFor('s')
  assert.ok(Object.isFrozen(view))
  assert.ok(Object.isFrozen(view.sections))
  assert.ok(Object.isFrozen(view.sections[0]))
  assert.throws(() => { view.sections[0].text = '改了' }, TypeError)
  assert.equal(projectionFor('s').sections[0].text, '原文')
})

test('投影：没有 sessionId 时落到 default，空投影也是合法形状', () => {
  resetProjection()
  const view = projectionFor('')
  assert.equal(view.sessionId, 'default')
  assert.equal(view.turnId, 'default:0')
  assert.deepEqual([...view.sections], [])
  assert.deepEqual([...view.context], [])
})
