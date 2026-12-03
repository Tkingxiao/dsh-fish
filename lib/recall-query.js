/** Query constraints backed by stored evidence, without an index or ranking knobs. */

const escapeRegex = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

/** Identifiers are complete tokens: 1.2.3 is not 1.2.30 or 1.2.3.bak. */
export function literalPattern(literal) {
  return new RegExp(`(^|[^a-z0-9_.:/#-])${escapeRegex(String(literal))}(?=$|[^a-z0-9_.:/#-])`, 'i')
}

/**
 * Resolve an explicitly named speaker from who, never from a mention in the body.
 * Equal names keep every matching ID; equal IDs retain older names. No guessed identity.
 */
export function speakerScopeOf(events, query) {
  const raw = String(query ?? '').trim()
  const lower = raw.toLowerCase()
  if (!raw) return null
  const ids = new Set()
  const names = new Set()
  const mentions = new Set()
  for (const ev of events) {
    if (!ev?.who || (ev.type !== 'voice' && ev.type !== 'heard' && ev.type !== 'utterance')) continue
    const id = String(ev.who.id ?? '').trim()
    const name = String(ev.who.name ?? '').trim()
    if (id && id !== 'owner' && lower.includes(id.toLowerCase()) && literalPattern(id).test(lower)) {
      ids.add(id)
      mentions.add(id)
    }
    if (name.length < 2) continue
    let from = 0
    while (from < lower.length) {
      const at = lower.indexOf(name.toLowerCase(), from)
      if (at < 0) break
      // A name embedded inside another word is not an explicit speaker request.
      const before = raw.slice(0, at)
      const after = raw.slice(at + name.length)
      if ((!before || /[\s，,:：、（(「“]$/.test(before)) && /^(?:[\s，,:：、）)」”]|[说讲提谈聊的]|$)/.test(after)) {
        if (id) ids.add(id)
        names.add(name)
        mentions.add(name)
        break
      }
      from = at + name.length
    }
  }
  if (mentions.size) {
    let text = raw
    // Long names first, so one nickname cannot consume the start of another.
    for (const mention of [...mentions].sort((a, b) => b.length - a.length)) {
      text = text.replace(new RegExp(escapeRegex(mention), 'gi'), ' ')
    }
    text = text.trim().replace(/^(?:(?:说|讲|提|谈|聊)(?:过|的)?|的)\s*[：:]?\s*/, '').trim()
    return {
      text,
      matches: (ev) => {
        if (ev?.type !== 'voice' && ev?.type !== 'heard' && ev?.type !== 'utterance') return false
        const id = String(ev.who?.id ?? '').trim()
        return id ? ids.has(id) : names.has(String(ev.who?.name ?? '').trim())
      },
    }
  }
  const role = /^(我|自己|他)(?:说过|说的|讲过|讲的|提过|提的|说|讲|提)\s*[：:]?\s*/.exec(raw)
  if (!role) return null
  return {
    // Keep the original words for scoring; the role only constrains attribution.
    text: raw,
    matches: role[1] === '他'
      ? (ev) => ev?.type === 'heard'
      : (ev) => ev?.type === 'utterance' || ev?.type === 'revise',
  }
}
