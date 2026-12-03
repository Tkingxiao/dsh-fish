/** Zero-dependency lexical sparse vectors. No model, word list or private data. */
export const BM25_K1 = 1.2
export const BM25_B = 0.75

/** Bounded vocabulary: CJK bigrams and complete Latin identifiers, not whole sentences. */
export function sparseTokens(text) {
  const out = []
  for (const [part] of String(text ?? '').toLowerCase().matchAll(/[\u3400-\u9fff]+|[a-z0-9][a-z0-9_.:/#-]*/g)) {
    if (/^[\u3400-\u9fff]/.test(part)) {
      if (part.length === 1) out.push(part)
      else for (let i = 0; i + 1 < part.length; i++) out.push(part.slice(i, i + 2))
    } else out.push(part)
  }
  return out
}

export function sparseVector(text) {
  const counts = new Map()
  for (const t of sparseTokens(text)) counts.set(t, (counts.get(t) ?? 0) + 1)
  return counts
}

/** Project a document onto query coordinates without tokenizing its unrelated text. */
export function termCounter(terms) {
  const patterns = new Map(terms.filter((t) => /^[a-z0-9]/.test(t)).map((t) => [t,
    new RegExp(`(^|[^a-z0-9_.:/#-])${t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?=$|[^a-z0-9_.:/#-])`, 'g')]))
  return (text, term) => {
    const pattern = patterns.get(term)
    if (pattern) {
      pattern.lastIndex = 0
      let count = 0
      while (pattern.exec(text)) count++
      return count
    }
    let count = 0
    let at = text.indexOf(term)
    while (at >= 0) { count++; at = text.indexOf(term, at + 1) }
    return count
  }
}

export function bm25Tf(tf, length, average, { k1 = BM25_K1, b = BM25_B } = {}) {
  if (!(tf > 0)) return 0
  const norm = average > 0 ? 1 - b + b * length / average : 1
  return tf * (k1 + 1) / (tf + k1 * norm)
}

/** Bounded IDF keeps existing evidence/significance bonuses in their original scale. */
export function idfOf(index, term) {
  const n = index.docCount
  if (n <= 1) return 1
  const df = index.df.get(term) ?? 0
  return 0.6 + 0.4 * Math.log(1 + (n - df + 0.5) / (df + 0.5)) / Math.log(1 + n)
}

export function cosine(a, b) {
  let dot = 0
  let aa = 0
  let bb = 0
  for (const [t, n] of a) { aa += n * n; dot += n * (b.get(t) ?? 0) }
  for (const n of b.values()) bb += n * n
  return aa && bb ? dot / Math.sqrt(aa * bb) : 0
}

/** Diversity is opt-in and applies only after the caller handles constraints and ordering. */
export function mmrSelect(items, limit, { lambda = 0.7 } = {}) {
  if (items.length <= limit) return items
  const pool = items.slice(0, Math.max(limit, Math.min(40, limit * 4)))
  const vectors = new Map(pool.map((item) => [item, sparseVector(item.text)]))
  const max = Math.max(...pool.map((s) => s.rank), 1e-9)
  const chosen = []
  while (chosen.length < limit && pool.length) {
    let bestAt = 0
    let best = -Infinity
    for (let i = 0; i < pool.length; i++) {
      const item = pool[i]
      let duplicate = 0
      for (const c of chosen) {
        // Different sources must keep their own attribution, even when words are equal.
        if (item.ev.type === c.ev.type && String(item.ev.who?.id ?? '') === String(c.ev.who?.id ?? '')) {
          duplicate = Math.max(duplicate, cosine(vectors.get(item), vectors.get(c)))
        }
      }
      const value = lambda * item.rank / max - (1 - lambda) * duplicate
      if (value > best) { best = value; bestAt = i }
    }
    chosen.push(pool.splice(bestAt, 1)[0])
  }
  return chosen
}
