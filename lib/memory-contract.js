// Public optional service: plugins register providers rather than importing fish internals.
export { DAILY_PROJECTION_VERSION, projectDailyEvent } from './memory-projection.js'

export const MEMORY_PROTOCOL = 'dsh.memory-integration'
export const MEMORY_VERSION = 1
export const MEMORY_DIRECTORY = 'fishMemory'
export const MEMORY_CAPABILITIES = Object.freeze([
  'managed-library', 'session-binding', 'factual-policy', 'recall', 'read', 'write', 'update',
  'projection', 'human-inbound', 'consolidation', 'disconnect', 'portable-transfer',
])
export const providerId = manifest => manifest?.backend || manifest?.provider
export function compatibleProvider(service) {
  const manifest = service?.manifest
  return manifest?.protocol === MEMORY_PROTOCOL && manifest.version === MEMORY_VERSION
    && /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,79}$/.test(providerId(manifest) || '')
    && !/^(native|fish)$/i.test(providerId(manifest) || '')
    && MEMORY_CAPABILITIES.every(capability => manifest.capabilities?.includes(capability))
    && typeof service.registerConsumer === 'function'
}
