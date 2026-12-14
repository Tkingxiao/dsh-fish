/**
 * 来源登记与契约适配。登记的类别优先于返回内容的声明，同名内置来源优先。
 * bili 由内置抓取流程生成素材；第三方登记仅提供名称、工具名和类别。
 * 调用方需明确调用 sourceMaterial 并完成防护、渲染与记账，不自动捕获工具结果。
 */

import { KIND_GRADE, SOURCE_KINDS, coerceMaterial, fromPlainText } from './contract.js'
import { getMaterialSources } from './capabilities.js'

/** 内置来源。`tool` 为空表示不走外部工具、由本插件自己抓。 */
export const BUILTIN_SOURCES = Object.freeze([{ name: 'bili', kind: 'fact', tool: '' }])

function clean(v, max) {
  return String(v ?? '').trim().slice(0, max)
}

/**
 * 设置里登记的来源 → 干净的清单。
 *
 * 不合规的条目直接跳过（不抛错）：一份设置不该因为写错一个名字就整个失效。
 * 重名取先出现的那个——先登记的那份是用户明确的意图。
 *
 * @param {Array|undefined} list
 * @returns {{ name: string, kind: string, tool: string }[]}
 */
export function normalizeSources(list) {
  const out = []
  const seen = new Set()
  for (const raw of Array.isArray(list) ? list : []) {
    if (!raw || typeof raw !== 'object') continue
    const name = clean(raw.name, 40)
    if (!name || seen.has(name.toLowerCase())) continue
    const kind = SOURCE_KINDS.includes(raw.kind) ? raw.kind : 'opinion'
    const tool = clean(raw.tool, 80)
    seen.add(name.toLowerCase())
    out.push({ name, kind, tool })
  }
  return out
}

/** 按名字找来源（不分大小写）。找不到返回 null。 */
export function findSource(sources, name) {
  const want = String(name ?? '').trim().toLowerCase()
  if (!want) return null
  return (sources ?? []).find((s) => String(s?.name ?? '').toLowerCase() === want) ?? null
}

/** 代码里登记的来源 → 和设置同形的清单。第三方只登记，不改设置。 */
function registeredSources() {
  return getMaterialSources().map((s) => ({
    name: s.id,
    kind: s.sourceKind,
    tool: clean(s.tool, 80),
  }))
}

/** 内置 + 代码登记 + 设置里登记的（同名先到先得，内置优先）。 */
export function allSources(config) {
  const extra = normalizeSources(config?.tools?.sources)
  const seen = new Set()
  const out = []
  for (const source of [...BUILTIN_SOURCES, ...registeredSources(), ...extra]) {
    const key = String(source.name).toLowerCase()
    if (seen.has(key)) continue
    seen.add(key)
    out.push(source)
  }
  return out
}

/**
 * 一次来源读取的结果 → 一条素材。
 *
 * 三种情况：
 *   ① 对象且合规 → 按契约转成素材；
 *   ② 字符串且是契约 JSON → 同上；
 *   ③ 其他字符串 → 包成观点级素材（进得了系统，但不算证据）。
 *
 * 返回 null 表示这条读取没有可用内容。
 *
 * @param {unknown} raw 来源返回的原始结果
 * @param {{ name?: string, kind?: string, now?: number }} [o]
 */
export function sourceMaterial(raw, o = {}) {
  const name = clean(o.name, 40) || 'unknown'
  const kind = SOURCE_KINDS.includes(o.kind) ? o.kind : 'opinion'
  const at = o.now ?? Date.now()

  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    const input = SOURCE_KINDS.includes(o.kind) ? { ...raw, kind } : raw
    const r = coerceMaterial(input, { source: name, kind, now: at })
    return r.ok ? r.material : null
  }
  if (typeof raw === 'string') {
    // 结构化返回走同一道登记类别；不合规的 JSON 不能再包装成普通素材。
    try {
      const object = JSON.parse(raw)
      if (object && typeof object === 'object') return sourceMaterial(object, o)
    } catch { /* 普通文本照旧 */ }
    const text = raw.trim()
    if (!text) return null
    return fromPlainText({ source: name, kind, text, at, key: `${name}:${text.slice(0, 40)}` })
  }
  return null
}

/** 这套来源里，某一类最多能拿到几级（给渲染/统计用，不给她看）。 */
export function gradeCeilingOf(kind) {
  return KIND_GRADE[kind] ?? KIND_GRADE.opinion
}
