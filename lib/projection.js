/**
 * projection.js：她这一轮「实际看到的东西」的只读投影。
 *
 * 为什么存在（issue #242，2026-12-14）：外部记忆后端想按「她这一轮看到什么」做
 * 去重和判断，以前只能从事件流猜；猜错就会把同一段旧话再塞一遍。投影把宿主
 * 真正组装出的 fish 段与 runtime-context 段按轮存一份快照，后端只读、不改。
 *
 * 边界：
 * - 只在内存里活一轮。`beginTurn()` 清上一轮；不落盘、不进事件流、不参与派生。
 * - 只收 fish 自己的段（`fish:*` 与四个 context），宿主自己的段不往外递。
 * - 深冻结。后端拿到的是副本，改它不会影响提示词。
 * - 版本号表示形状：新增字段不升，删/改字段语义才升。适配器按版本决定读法。
 */

/** 投影形状版本：适配器拿它判断字段能不能读。 */
export const PROJECTION_VERSION = 1

const slots = new Map()

function keyOf(sessionId) {
  const raw = String(sessionId ?? '').trim()
  return raw || 'default'
}

function slotOf(sessionId) {
  const key = keyOf(sessionId)
  let slot = slots.get(key)
  if (!slot) {
    slot = { turn: 0, startedAt: 0, sections: [], context: [] }
    slots.set(key, slot)
  }
  return slot
}

function textOf(value) {
  try {
    const text = typeof value === 'function' ? value() : value
    return typeof text === 'string' ? text : ''
  } catch {
    return ''
  }
}

function normalize(item) {
  const name = String(item?.name ?? '')
  if (!name) return null
  const order = Number(item?.order)
  return { name, order: Number.isFinite(order) ? order : 0, text: textOf(item?.text) }
}

/**
 * 新的一轮：轮号 +1，清掉上一轮的段。
 * 宿主 `turn/start` 时调（turns.js），与 cue 的开轮同一条边界。
 * @param {string} sessionId
 * @returns {number} 新轮号
 */
export function beginTurn(sessionId) {
  const slot = slotOf(sessionId)
  slot.turn += 1
  slot.startedAt = Date.now()
  slot.sections = []
  slot.context = []
  return slot.turn
}

/**
 * 记下这一轮组装出的 fish system 段（覆盖，不追加）。
 * 一次组装里同样的段只会出现一次；多次组装（工具返回后）取最后一次。
 * @param {string} sessionId
 * @param {Array<{name?: string, order?: number, text?: string|Function}>} sections
 */
export function recordSections(sessionId, sections) {
  const slot = slotOf(sessionId)
  const list = (Array.isArray(sections) ? sections : []).map(normalize).filter(Boolean)
  slot.sections = list
}

/**
 * 记下一条 runtime-context 段（按 name 覆盖）。
 * context 段每步都可能重算，但同一轮内只保留最后一次的值。
 * @param {string} sessionId
 * @param {{name?: string, order?: number, text?: string|Function}} item
 */
export function recordContext(sessionId, item) {
  const one = normalize(item)
  if (!one) return
  const slot = slotOf(sessionId)
  const index = slot.context.findIndex(row => row.name === one.name)
  if (index >= 0) slot.context[index] = one
  else slot.context.push(one)
}

/**
 * 取这一轮的只读投影。没有记录时也返回合法形状（空数组），调用方不用判空。
 * @param {string} sessionId
 * @returns {{projectionVersion: number, sessionId: string, turnId: string, generatedAt: number, sections: ReadonlyArray<object>, context: ReadonlyArray<object>}}
 */
export function projectionFor(sessionId) {
  const key = keyOf(sessionId)
  const slot = slotOf(key)
  return Object.freeze({
    projectionVersion: PROJECTION_VERSION,
    sessionId: key,
    turnId: `${key}:${slot.turn}`,
    generatedAt: Date.now(),
    sections: Object.freeze(slot.sections.map(row => Object.freeze({ ...row }))),
    context: Object.freeze(slot.context.map(row => Object.freeze({ ...row }))),
  })
}

/** 测试用：清掉所有会话的投影。 */
export function resetProjection() {
  slots.clear()
}
