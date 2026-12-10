// Small post-commit/lifecycle bus; storage and claim registries have no backend dependency.
const listeners = new Set()
const humanRequests = new Map()
export function trustHumanRequest(root, requestId, context) {
  for (const [entry, value] of humanRequests) if (Date.now() - value.at >= 300000) humanRequests.delete(entry)
  const key = `${root}\0${requestId}`
  humanRequests.set(key, { ...context, at: Date.now() })
  return () => humanRequests.delete(key)
}
export function trustedHumanRequest(root, requestId) {
  const value = humanRequests.get(`${root}\0${requestId}`)
  return value && Date.now() - value.at < 300000 ? value : null
}
const providerTools = new Map()
/**
 * 后端声明的工具名，先过三道：形状、保留名单、去重。
 *
 * 2026-12-10（PR #223 评审 2）：原来只查字符形状，插件声明 `bash`、`computer_use`
 * 也会原样进她的白名单。协议写的是「仅私有记忆工具」，所以这里要核对归属：
 * 属于 fish 自己的（`FISH_TOOLS`）、属于宿主的通用执行工具（宿主的已知工具名，
 * 以及一份别名清单），一律挡掉。保留名单由调用方给——这一层不认识宿主，也不该
 * 反过来 import `restrict.js`（那会成环）。
 * @param {string[]} tools
 * @param {string[]} [reserved]
 * @returns {string[]}
 */
export function memoryToolNames(tools, reserved = [], namespaces = []) {
  const blocked = new Set((Array.isArray(reserved) ? reserved : []).map(name => String(name)))
  // 协议没有单独的 namespace 字段，就用 provider/backend 的名字当命名空间：
  // 声明必须落在自己名字前缀下（`memu_private_recall` 之于 `memu`），
  // 不能借声明把别人的工具（`ops_bash`、`apply_patch`）塞进她的白名单。
  const prefixes = (Array.isArray(namespaces) ? namespaces : []).filter(Boolean).map(ns => `${String(ns).toLowerCase()}_`)
  const names = (Array.isArray(tools) ? tools : [])
    .filter(name => typeof name === 'string' && /^[a-zA-Z0-9_]{1,48}$/.test(name) && !blocked.has(name))
    .filter(name => !prefixes.length || prefixes.some(prefix => name.toLowerCase().startsWith(prefix)))
  return [...new Set(names)]
}
export function registerMemoryTools(id, tools, reserved = [], namespaces = []) {
  const names = memoryToolNames(tools, reserved, namespaces)
  providerTools.set(id, names)
  return () => { if (providerTools.get(id) === names) providerTools.delete(id) }
}
export function integrationTools(config) { return config?.memory?.paused ? [] : providerTools.get(config?.memory?.backend) || [] }
export function onMemoryEvent(fn) { listeners.add(fn); return () => listeners.delete(fn) }
export function emitMemoryEvent(event) {
  for (const listener of listeners) { try { listener(event) } catch { /* listener owns its diagnostics */ } }
}
