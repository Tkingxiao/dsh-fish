/**
 * 素材契约（版本 1）：校验、规范化及渲染可选的结构化来源结果。
 *
 * 来源类别限制证据级别；一级引文必须带 URL 或同条事实项，否则降为观点。
 * canVerify 需要有效事实项，且调用方可显式关闭。渲染不展示内部证据级别。
 *
 * facts 最多 20 项、正文截至 500 字；quotes 最多 40 项，仅裁首尾空白并去重，
 * 超过 500 字的引文拒绝整条素材。接受的总正文不得超过 20000 字，空素材拒收。
 * source/key 等标识与展示字段按各自上限裁剪。详细字段见 docs/素材契约.md。
 *
 * 接入方负责外部文本防护及记账；本模块不自动捕获工具结果，也不调用 debrief。
 */

/** 契约版本。第三方按这个数字声明自己按哪一版返回。 */
export const CONTRACT_VERSION = 1

/** 形状标记：有它就能被认出来，没有也可以按字段判断。 */
export const CONTRACT_MARK = 'dshFishMaterial'

/** 第三方只能声明这三类。 */
export const SOURCE_KINDS = Object.freeze(['fact', 'opinion', 'fiction'])

/** 类别 → 它最多能拿到的级别（数字越小越硬）。 */
export const KIND_GRADE = Object.freeze({ fact: 1, opinion: 2, fiction: 3 })

/** 硬上限。 */
export const LIMITS = Object.freeze({
  body: 20000,
  facts: 20,
  quotes: 40,
  text: 500,
  title: 200,
  source: 40,
  key: 200,
  by: 40,
  kind: 20,
})

const GRADES = new Set([1, 2, 3])

/** 标识及事实字段：裁首尾空白后按长度上限截取，保留内部空白。 */
function clean(v, max) {
  return String(v ?? '').trim().slice(0, max)
}

/** 标题这类展示用字段可以压空白。 */
function flat(v, max) {
  return String(v ?? '').replace(/\s+/g, ' ').trim().slice(0, max)
}

function kindOf(raw, fallback) {
  if (SOURCE_KINDS.includes(raw?.kind)) return raw.kind
  if (SOURCE_KINDS.includes(fallback)) return fallback
  return 'opinion'
}

/**
 * 把第三方返回的对象校验、规范化成一条素材。
 *
 * 校验失败返回 `{ ok: false, material: null, problems }`。
 * 数量和展示字段可裁剪；超长引文或总正文超限时拒收，不产生部分可引用结果。
 *
 * @param {object} raw 第三方返回的对象
 * @param {{ source?: string, kind?: string, now?: number }} [o]
 * @returns {{ ok: boolean, material: object|null, problems: string[] }}
 */
export function coerceMaterial(raw, o = {}) {
  const problems = []
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return { ok: false, material: null, problems: ['not-an-object'] }
  }

  const source = clean(o.source ?? raw.source, LIMITS.source)
  if (!source) problems.push('missing-source')
  const key = clean(raw.key, LIMITS.key)
  if (!key) problems.push('missing-key')
  // source 用于归属，key 用于去重与回查，两者均必填。
  if (!source || !key) return { ok: false, material: null, problems }

  const declared = clean(raw.kind, LIMITS.kind)
  if (declared && !SOURCE_KINDS.includes(declared)) problems.push('bad-kind')
  const kind = kindOf(raw, o.kind)
  const ceiling = KIND_GRADE[kind]

  const facts = []
  const factList = Array.isArray(raw.facts) ? raw.facts : []
  if (factList.length > LIMITS.facts) problems.push('too-many-facts')
  for (const f of factList) {
    if (facts.length >= LIMITS.facts) break
    if (!f || typeof f !== 'object') continue
    const value = clean(f.value, LIMITS.text)
    if (!value) continue
    const label = flat(f.label, LIMITS.by)
    const url = clean(f.url, 500)
    facts.push({ label, value, grade: 1, ...(url ? { url } : {}) })
  }

  const quotes = []
  const seen = new Set()
  const quoteList = Array.isArray(raw.quotes) ? raw.quotes : []
  if (quoteList.length > LIMITS.quotes) problems.push('too-many-quotes')
  for (const q of quoteList) {
    if (quotes.length >= LIMITS.quotes) break
    if (!q || typeof q !== 'object') continue
    const text = String(q.text ?? '').trim()
    if (text.length > LIMITS.text) {
      return { ok: false, material: null, problems: [...problems, 'too-long'] }
    }
    if (!text || seen.has(text)) continue
    seen.add(text)
    // 声明的级别不能比「它说自己是哪一类」更硬：观点不能自称证据。
    let grade = Number.isInteger(q.grade) ? q.grade : ceiling
    if (!GRADES.has(grade)) grade = ceiling
    if (grade < ceiling) {
      grade = ceiling
      problems.push('grade-clamped')
    }
    const url = clean(q.url, 500)
    // 1 级必须有锚：自己的 url，或同条素材里的事实项；否则降回观点。
    if (grade === 1 && !url && facts.length === 0) {
      grade = 2
      problems.push('fact-without-anchor')
    }
    const by = flat(q.by, LIMITS.by) || source
    const qkind = flat(q.kind, LIMITS.kind) || 'body'
    // 0 赞和「没有赞数这个概念」要分开（issue #140）：弹幕根本不带 like，
    // 评论/置顶/不同意见带的是数字，可能是 0。若把 0 也省掉，渲染层就分不清
    // 「确实是 0 赞」和「不适用」，会把 undefined 当赞数递给她。
    const likeRaw = q.like
    const like = Number(likeRaw)
    const hasLike = likeRaw !== undefined && likeRaw !== null && likeRaw !== '' && Number.isFinite(like)
    quotes.push({
      by,
      kind: qkind,
      grade,
      text,
      ...(url ? { url } : {}),
      ...(hasLike ? { like: Math.max(0, like) } : {}),
    })
  }

  if (!facts.length && !quotes.length) {
    problems.push('empty')
    return { ok: false, material: null, problems }
  }

  const total = quotes.reduce((n, q) => n + q.text.length, 0) + facts.reduce((n, f) => n + f.value.length, 0)
  if (total > LIMITS.body) {
    problems.push('too-long')
    return { ok: false, material: null, problems }
  }

  return {
    ok: true,
    problems,
    material: {
      source,
      key,
      at: raw.at ?? o.at ?? null,
      title: flat(raw.title, LIMITS.title),
      kind,
      tags: Array.isArray(raw.tags) ? raw.tags.map((t) => flat(t, 40)).filter(Boolean).slice(0, 12) : [],
      facts,
      quotes,
      // 不看它怎么说，只看有没有事实项。
      canVerify: raw.canVerify === false ? false : facts.length > 0,
      blocked: raw.blocked ?? undefined,
    },
  }
}

/**
 * 工具的返回值（字符串）→ 素材。认不出来就返回 null（调用方按普通文本走）。
 *
 * 只认「整段就是一个 JSON 对象」这一种：不猜、不从散文里抠 JSON，
 * 免得把一段真的在聊天的文本误判成素材。
 */
export function materialFromToolText(text, o = {}) {
  const s = String(text ?? '').trim()
  if (!s || (s[0] !== '{' && s[0] !== '[')) return null
  let raw = null
  try {
    raw = JSON.parse(s)
  } catch {
    return null
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null
  if (!(Array.isArray(raw.quotes) || Array.isArray(raw.facts) || raw[CONTRACT_MARK])) return null
  const r = coerceMaterial(raw, o)
  return r.ok ? r.material : null
}

/**
 * 任意一段文本 → 素材（观点级）。
 *
 * 给「没按契约返回、但内容值得留下」的来源用：它不算证据，但至少能被引用、
 * 能进统计、能在以后被翻出来。正文放 `body`，不硬塞成原话（截断会丢字）。
 */
export function fromPlainText({ source = '', kind = 'opinion', text = '', at = null, key = '' } = {}) {
  const body = String(text ?? '').trim()
  if (!body || !source) return null
  const grade = KIND_GRADE[kind] ?? KIND_GRADE.opinion
  return {
    source: clean(source, LIMITS.source),
    key: clean(key, LIMITS.key) || `${clean(source, LIMITS.source)}:${body.slice(0, 40)}`,
    at,
    title: '',
    kind,
    tags: [],
    facts: [],
    quotes: [],
    body: body.slice(0, LIMITS.body),
    canVerify: false,
    blocked: undefined,
  }
}

/**
 * 一条素材渲染成她能看的几行（给将来的非 B 站来源用；B 站那条仍走 `renderMaterial`）。
 *
 * 只标「谁写的」，不出现「几级」「可信度」这类字——等级是给渲染流程看的，
 * 不是给她看的标签。
 */
export function renderMaterialText(material) {
  if (!material) return ''
  const lines = []
  const title = material.title ? `《${material.title}》` : ''
  const when = material.at ? ` · ${String(material.at).slice(0, 10)}` : ''
  lines.push(`${title}${title ? ' · ' : ''}来源：${material.source}${when}`)
  for (const f of material.facts ?? []) {
    lines.push(`  ${f.label ? `${f.label}：` : ''}${f.value}`)
  }
  if (material.body) lines.push(material.body)
  for (const q of material.quotes ?? []) {
    lines.push(`  ${q.by}：「${q.text}」`)
  }
  return lines.join('\n')
}
