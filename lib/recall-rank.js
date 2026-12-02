// @ts-check
/**
 * recall-rank.js —— 召回 v2 的排序件（2026-12-03）
 *
 * 与 legacy 完全隔离：`searchEvents` 只在 `ranking:'v2'` 时才用这里的东西，
 * 默认仍是老算法（3637 条测试里有 11 个文件按老排序写断言，不能动它们）。
 *
 * 三件事，都为零依赖的纯函数：
 *   1. 词表分词：内置一份**小**词表（150 个高频词），命中词的权重高于二字组；
 *      词表没覆盖到的，照旧回退到 tokensOf 的二字切片——所以最差等于没加。
 *   2. BM25：tf 饱和 + 文档长度归一化，修「长条目霸榜」。
 *   3. 短语邻近：多词查询里，命中位置相距够近且顺序一致的，额外加分——
 *      修「今天没熬夜」被当成「不想熬夜」。
 *   4. MMR：返回前做一次多样性挑选，避免 8 条里 5 条是同一句的不同说法。
 *
 * 词表为什么这么小：它要能被人一眼看完、随时手改。覆盖不到不是错误，
 * 只是回退到原来的字面匹配；真正的语义召回要等 embedding（见设计文档 §2.4）。
 */

/** BM25 参数：k1 控制 tf 饱和速度，b 控制长度惩罚力度（0=不惩罚，1=全惩罚）。 */
export const BM25_K1 = 1.2
export const BM25_B = 0.75

/** 短语邻近：两个词的位置差小于这个值、且顺序一致，算一次短语命中。 */
export const PHRASE_WINDOW = 12
/** 短语命中每次多给的分（相对一次普通词命中，scale 与 base 同量纲）。 */
export const PHRASE_BONUS = 1.5
/** MMR 的 λ：1 = 只看相关度，0 = 只看多样性。0.7 是常用折中。 */
export const MMR_LAMBDA = 0.7
/** MMR 只在候选足够多时才有意义；少于这个数就直接按分数摆。 */
export const MMR_MIN_CANDIDATES = 6

/**
 * 内置词表（命中即按「一个词」算，权重高于二字切片）。
 * 原则：只收「切开就变味」的词——成语、常用双字词、她话里反复出现的那几个。
 * 宁可少收：多收一个不合适的词，会把「今天」这种高频词抬得比实词还重。
 */
export const ZH_WORDS = Object.freeze([
  // 时间
  '今天', '昨天', '明天', '前天', '后天', '早上', '上午', '中午', '下午', '晚上', '半夜', '凌晨',
  '最近', '以前', '以后', '后来', '现在', '当时', '那天', '每天', '一直', '终于', '刚才', '马上',
  '小时候', '那次', '这次', '下次', '第一次', '最后一次',
  // 人
  '主人', '朋友', '家人', '别人', '自己', '大家', '他们', '我们', '你们', '一个人',
  // 情绪与状态
  '开心', '难过', '生气', '害怕', '担心', '紧张', '委屈', '失望', '后悔', '安心', '舒服', '累',
  '孤独', '温暖', '喜欢', '讨厌', '舍不得', '放不下', '想不通', '受不了',
  // 认知与判断
  '记得', '忘记', '想起', '觉得', '认为', '明白', '知道', '理解', '同意', '反对', '确定', '怀疑',
  '判断', '想法', '看法', '立场', '规矩', '底线', '原则', '习惯', '选择', '决定', '承认', '否认',
  // 事件与动作
  '说过', '做过', '看过', '听过', '写过', '想过', '答应', '拒绝', '道歉', '解释', '吵架', '和好',
  '熬夜', '睡觉', '起床', '吃饭', '出门', '回家', '工作', '学习', '休息', '生病', '吃药', '看病',
  // 事物
  '事情', '东西', '地方', '时候', '样子', '意思', '感觉', '记忆', '日记', '照片', '视频', '评论',
  '弹幕', '故事', '问题', '答案', '原因', '结果', '变化', '改变', '关系', '距离', '时间', '地方',
  // 程度与语气
  '真的', '特别', '非常', '有点', '稍微', '几乎', '完全', '根本', '到底', '究竟', '也许', '大概',
  '可能', '应该', '必须', '可以', '不能', '不要', '不想', '不用', '没关系', '差不多', '一下子',
  // 她这个插件里高频的
  '身份', '成长', '阶段', '瓶颈', '固化', '淡忘', '翻回忆', '唤醒', '叫醒', '换房', '帖子', '素材',
])

const WORD_SET = new Set(ZH_WORDS)

/** 最长匹配优先：从每个位置开始试最长的词（最多 4 字），命中就跳过去。 */
export function segmentWords(lower) {
  const s = String(lower ?? '')
  if (!s) return []
  const out = []
  const MAX = 4
  let i = 0
  while (i < s.length) {
    let hit = ''
    for (let n = Math.min(MAX, s.length - i); n >= 2; n--) {
      const cand = s.slice(i, i + n)
      if (WORD_SET.has(cand)) { hit = cand; break }
    }
    if (hit) { out.push(hit); i += hit.length } else i += 1
  }
  return out
}

/**
 * v2 的分词：tokensOf 的结果 ∪ 词表命中的词。
 * 保持 tokensOf 那套（整串 + 三字以上才切二字）不变，只**加**，不删。
 */
export function v2Tokens(text, tokensOf) {
  const base = typeof tokensOf === 'function' ? tokensOf(text) : []
  const lower = String(text ?? '').toLowerCase()
  const words = segmentWords(lower)
  if (!words.length) return base
  return [...new Set([...base, ...words])]
}

/** 词在串里出现几次（不重叠）。用来算 tf；用 indexOf 循环，避免正则转义。 */
export function countOccurrences(lower, token) {
  const s = String(lower ?? '')
  const t = String(token ?? '')
  if (!s || !t) return 0
  let n = 0
  let at = 0
  while (true) {
    const i = s.indexOf(t, at)
    if (i < 0) break
    n++
    at = i + t.length
  }
  return n
}

/** BM25 的 tf 饱和 + 长度归一化。norm = 1 - b + b·dl/avgdl。 */
export function bm25Tf(tf, norm, k1 = BM25_K1) {
  if (!(tf > 0)) return 0
  const n = Number(norm)
  return (tf * (k1 + 1)) / (tf + k1 * (Number.isFinite(n) && n > 0 ? n : 1))
}

/**
 * 短语命中次数：查询里的相邻词对，在正文里按顺序出现且距离 ≤ window。
 * 只看相邻对——查三个词不看三元组，够用且便宜。
 */
export function phraseHits(lower, pairs, { window = PHRASE_WINDOW } = {}) {
  const s = String(lower ?? '')
  if (!s || !Array.isArray(pairs) || !pairs.length) return 0
  let hits = 0
  for (const [a, b] of pairs) {
    let at = 0
    while (true) {
      const i = s.indexOf(a, at)
      if (i < 0) break
      const from = i + a.length
      const j = s.indexOf(b, from)
      if (j >= 0 && j - from <= window) { hits++; break }
      at = i + 1
    }
  }
  return hits
}

/** 从查询串里拆出相邻词对（去重、保序）。 */
export function phrasePairsOf(tokens) {
  const out = []
  const seen = new Set()
  for (let i = 0; i + 1 < (tokens?.length ?? 0); i++) {
    const a = String(tokens[i] ?? '')
    const b = String(tokens[i + 1] ?? '')
    if (!a || !b) continue
    const key = `${a}\u0000${b}`
    if (seen.has(key)) continue
    seen.add(key)
    out.push([a, b])
  }
  return out
}

/**
 * MMR 挑选：先按分数取前 pool 个，再逐个挑「相关度高、且和已选的不像」的。
 *
 * 为什么需要：同一件事她会用不同说法反复写（「今天没熬夜」「我一点才睡」
 * 「又熬到两点」），它们对查询同样相关，于是 8 条里能占 5 条。MMR 把后 4 条
 * 换成相关但不同的事——这正是「8 条老是那几条」的体感来源。
 *
 * @param {Array<{rank:number, text:string}>} items 已按 rank 降序
 * @param {number} limit
 * @param {(a:string,b:string)=>number} sim 0..1
 */
export function mmrSelect(items, limit, sim, { lambda = MMR_LAMBDA, poolSize = 20 } = {}) {
  const list = Array.isArray(items) ? items : []
  const k = Math.max(0, Math.min(Number(limit) || 0, list.length))
  if (k <= 1 || list.length <= 1) return list.slice(0, k)
  const pool = list.slice(0, Math.max(k, Math.min(poolSize, list.length)))
  const maxRank = Math.max(...pool.map((x) => Number(x.rank) || 0), 1e-9)
  const chosen = []
  const rest = pool.slice()
  while (chosen.length < k && rest.length) {
    let bestAt = 0
    let bestVal = -Infinity
    for (let i = 0; i < rest.length; i++) {
      const rel = (Number(rest[i].rank) || 0) / maxRank
      let dup = 0
      for (const c of chosen) dup = Math.max(dup, sim(rest[i].text, c.text))
      const val = lambda * rel - (1 - lambda) * dup
      if (val > bestVal) { bestVal = val; bestAt = i }
    }
    chosen.push(rest.splice(bestAt, 1)[0])
  }
  return chosen
}
