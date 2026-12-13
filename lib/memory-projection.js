// 日常事件的共同部分。只投影调用方已有的事件，不读账本、不决定会话归属。
import { sanitizeForeign, looksLikeSecret } from './guard.js'

export const DAILY_PROJECTION_VERSION = 1
const DAILY_TYPES = new Set(['heard', 'voice', 'utterance', 'answer', 'reunion', 'refusal', 'revise', 'narration', 'scene', 'dream', 'mood'])

/** 同一份只读投影供原生快照和已连接后端使用。房间和迁移权限仍由各入口检查。 */
export function projectDailyEvent(event) {
  if (!DAILY_TYPES.has(event?.type) || typeof event.id !== 'string' || !event.id || typeof event.text !== 'string') return null
  if ((event.scene && event.scene !== 'desk') || event.guest || event.speakerId) return null
  const text = sanitizeForeign(event.text).text
  if (!text || looksLikeSecret(text).hit) return null
  return Object.freeze({
    version: DAILY_PROJECTION_VERSION,
    eventId: event.id,
    refs: Object.freeze(Array.isArray(event.refs) ? event.refs.filter(ref => typeof ref === 'string') : []),
    kind: event.type,
    occurredAt: typeof event.ts === 'string' || typeof event.ts === 'number' ? event.ts : undefined,
    text,
    source: event.type === 'heard' ? 'told' : event.type === 'dream' ? 'imagined' : 'inferred',
  })
}
