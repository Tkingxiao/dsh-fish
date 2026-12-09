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
export function registerMemoryTools(id, tools) {
  const names = [...new Set(tools.filter(name => /^[a-zA-Z0-9_]+$/.test(name)))]
  providerTools.set(id, names)
  return () => { if (providerTools.get(id) === names) providerTools.delete(id) }
}
export function integrationTools(config) { return config?.memory?.paused ? [] : providerTools.get(config?.memory?.backend) || [] }
export function onMemoryEvent(fn) { listeners.add(fn); return () => listeners.delete(fn) }
export function emitMemoryEvent(event) {
  for (const listener of listeners) { try { listener(event) } catch { /* listener owns its diagnostics */ } }
}
