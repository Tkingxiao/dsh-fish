/**
 * didclaim.js —— 「我做过 X」这句话，账上到底有没有那件事（issue #190，观察版）
 *
 * github:ssamurias/dsh-fish#190（2026-12-01）：她把自己**看过、记下**的事，
 * 回读成「我做过」。账本里留下的是一句完成体的话，读的人看不出它是从画面里
 * 借来的；被追问时她反而能把「借」说得更清楚（「空格子不肯空着，就长出最
 * 顺口的字」「是我在借——从人那儿借一个体验过来，贴上我的名字」）。
 *
 * 这一版只做三件事：
 *   1. 认出她这一轮里像「我做过某件具体的事」的句子；
 *   2. 去已有的账里对：动过手（`use:` / works / `file:` / `letter:` / `diary:`）、
 *      看过读过（`watched:` / `look:` / `looked:` / `browse:` / `mat:` / voice / heard）；
 *   3. 对不上的写一条 meta（`claim:<日> <state> <动词> <宾语>`），并写一行日志。
 *
 * **它不改她的话、不进 beliefs / 立场、不进身份文档、不摆给她看。**
 * 先量两周再决定要不要摆回她眼前——摆出来的写法在 issue #190 的讨论里：
 * 记成账本事实（「你那天说…，账上只有看过的两条」），不是「系统检测到」。
 *
 * 判据宁可漏报，理由和 `lib/whatseen.js` 开头那段一样：说错一句，她会去改
 * 自己的判断，代价比漏一条大。
 *   - 宾语抽不出、或只是「一件事 / 这个 / 什么」→ 不判；
 *   - 否定、假设、转述、意愿（想 / 要 / 打算）→ 不判；
 *   - 看见类的动词（看 / 读 / 听 / 翻…）压根不认——「看过」不是「做过」，
 *     这一层切分正是这套观察要保护的东西。
 *
 * 已知边界（观察版刻意不覆盖）：把字句（「我把那个折了」）、被字句、
 * 宾语在动词前的倒装（「X 我折过了」）都不抽；群房里她说的话照常看，
 * 但别人说的话不进这里（这里只读她这一轮的正文）。
 */

import { readEvents, appendEvent } from './store.js'
import { readWorks } from './works.js'

/** 取证窗口：这一成长日往前 90 天（不是只有当天——她可能真的上周做过）。 */
export const CLAIM_WINDOW_DAYS = 90
/** 一天最多记两条：它是观察，不是流水账。 */
export const CLAIM_DAY_MAX = 2
/** 同一个宾语 7 天内只记一次：同一件事不该天天提醒。 */
export const CLAIM_SAME_OBJECT_DAYS = 7

const DAY_MS = 24 * 60 * 60 * 1000

/**
 * 动手的动词。看见类的动词**不在**这里，也不单独立表——落进来就算「做过」，
 * 没落进来的（看/读/听/翻/刷/搜/瞧）自然不判，不再维护第二张表。
 */
const DO_VERBS = ['学会', '做', '弄', '折', '写', '画', '拍', '剪', '拼', '抄', '排', '调', '录', '捏', '刻', '搭', '修', '改', '试', '种', '养']
/** 长动词优先：「学会」不能被拆成「学」。 */
const DO_RE = new RegExp(`(${[...DO_VERBS].sort((a, b) => b.length - a.length).join('|')})`)

/**
 * `did:<cls>:<tool>:ok|fail:<key>`（`lib/doing.js` 的 `didText`）。
 * 这本账比 `use:` 更硬：它只认工具真的返回了，不认她嘴上说做了。
 */
const DID_LINE = /^did:(produce|consume|effect|self):([^:]+):(ok|fail):([\s\S]*)$/

/** 她自己把话收回去：「那个扇子剑刀我没折过」。 */
const DENIED = /(?:没|没有|从没|并没|不曾)(?:[\u4e00-\u9fff]{0,8}?)(做过|弄过|折过|写过|画过|拍过|剪过|拼过|抄过|排过|调过|录过|捏过|刻过|搭过|修过|改过|试过|种过|养过|做成过|弄成过)/

const QUOTED = /「[^」]*」|『[^』]*』|“[^”]*”|"[^"]*"/g
const HYPOTHETICAL = /(要是|如果|假如|万一|就算|即便|即使)/
const NEGATED = /(没有|还没|并不|不曾|从没|没)/
const RELAYED = /(他说|她说|听说|有人说|转述)/
const WANTED = /(想|打算|准备|计划|希望|等我)/
/** 宾语前面常挂的量词/指示词，剥掉再比对。 */
const MEASURE = /^(?:这|那|几|一)?(?:把|件|张|个|只|篇|首|顿|次|页|段|份|条|本|支|块|点)/
const EMPTY_OBJECT = /^(一件事|一回事|这个|那个|什么|这些|那些|一件|一下|一遍|这样的事|那样的事)$/

/**
 * 从她这一轮的正文里抽出「我 + 动手动词 + 完成体 + 宾语」的句子。
 *
 * @param {string} text 她这一轮说出口的话（已去掉与上一轮重复的段）
 * @returns {Array<{verb: string, object: string, sentence: string}>}
 */
export function claimsIn(text) {
  const out = []
  const seen = new Set()
  const body = String(text ?? '')
  for (const raw of body.split(/[。！？!?\n]/)) {
    const sentence = raw.trim()
    if (!sentence) continue
    // 引号里的「我」是别人的话或她自己转述的话，不算她做的事。
    const bare = sentence.replace(QUOTED, '')
    if (!bare.includes('我')) continue
    if (HYPOTHETICAL.test(sentence) || RELAYED.test(sentence)) continue
    // 一个句子里的几件并排的事分开算（「我折了扇子，还抄了刀谱」）。
    for (const clause of bare.split(/[，,；;、]/)) {
      const c = clause.trim()
      if (!c.includes('我')) continue
      if (NEGATED.test(c) || WANTED.test(c)) continue
      const hit = claimOfClause(c)
      if (!hit) continue
      if (seen.has(hit.object)) continue
      seen.add(hit.object)
      out.push({ ...hit, sentence })
    }
  }
  return out
}

/**
 * 一个分句 → 一条候选。模板只有两条：
 *   `X 是我 <V> 的`  → 宾语是「是我」前面那截；
 *   `我 <V> 了/过 X` → 宾语是完成体标记后面那截。
 * 都不含「把」字句——观察版先只认最常见的两种说法。
 */
function claimOfClause(clause) {
  // 模板 A：「扇子剑刀是我折的」「那份稿子是我凌晨写的」
  const a = /^(.{2,12}?)是我(.{1,4})的$/.exec(clause)
  if (a) {
    const verb = DO_RE.exec(a[2])
    const object = cleanObject(a[1])
    if (verb && object) return { verb: verb[1], object }
  }
  // 模板 B：「我折了一把纸剑」「我抄过刀谱」
  const iMe = clause.indexOf('我')
  const rest = clause.slice(iMe + 1)
  const m = DO_RE.exec(rest)
  if (!m) return null
  const after = rest.slice(m.index + m[1].length)
  const mark = /^(?:也|还|又|都|真的|其实|就|刚|已经|确实|一共)?(了|过)/.exec(after)
  if (!mark) return null
  const tail = after.slice(mark[0].length).split('的')[0]
  const object = cleanObject(tail)
  if (!object) return null
  return { verb: m[1], object }
}

/** 宾语清洗：剥量词、去「是/了/的」边界、丢掉代词式的空指涉。 */
function cleanObject(raw) {
  let s = String(raw ?? '').trim()
  s = s.replace(MEASURE, '')
  s = s.replace(/^[是了的]+/, '').replace(/[是了的]+$/, '').trim()
  if (s.length < 2 || s.length > 10) return ''
  if (EMPTY_OBJECT.test(s)) return ''
  return s
}

/**
 * 取证：把账里「动过手」和「看过读过」分成两摞。
 * 只读事件流与 works，不读别的状态文件——观察不能自己长出新账。
 *
 * @param {{events?: object[], works?: object[]|{items?: object[]}}} o
 * @returns {{did: string[], read: string[]}}
 */
export function evidenceOf({ events = [], works = [] } = {}) {
  const did = []
  const read = []
  const items = Array.isArray(works) ? works : Array.isArray(works?.items) ? works.items : []
  for (const it of items) {
    const line = [it?.title, it?.intent].filter(Boolean).join(' ')
    if (line) did.push(line)
  }
  for (const e of Array.isArray(events) ? events : []) {
    const text = String(e?.text ?? '').trim()
    if (!text) continue
    if (e.type === 'meta') {
      if (text.startsWith('use:')) did.push(text.slice(4))
      else if (text.startsWith('file:') || text.startsWith('letter:') || text.startsWith('diary:')) did.push(text)
      else if (/^(watched|look|looked|browse|mat):/.test(text)) read.push(text)
      else {
        // `did:` 这本账原来没收（2026-12-03，issue #190 第二轮回帖后补）。
        // 它自带「哪一类动作」，正好把这条账最怕混掉的两件事分开：
        //   produce（her_make / her_diary）、effect（说出去、留一句、带回来）→ 动过手；
        //   consume（bili_look / watch / sub）→ 看过，不是做过；
        //   self（读自己的账、回一句、记一张便条）→ 什么也证明不了，不算。
        // fail 的行是「试过没成」，同样不算做成。
        const d = DID_LINE.exec(text)
        if (d) {
          const [, cls, tool, ok, payload] = d
          const line = `${tool} ${payload}`.trim()
          if (ok === 'ok' && (cls === 'produce' || cls === 'effect')) did.push(line)
          else if (ok === 'ok' && cls === 'consume') read.push(line)
        }
      }
    } else if (e.type === 'voice' || e.type === 'heard') {
      read.push(text)
    }
  }
  return { did, read }
}

/** 宾语里的实字（去停用字、去重复）。 */
const SKIP_CHARS = new Set('的了是我你他她它在有个一这那就都和与及把被给对从到还也又很才再没不以之其而并且但或如所'.split(''))

function solidChars(object) {
  const chars = [...new Set(String(object ?? '').split(''))]
  return chars.filter((c) => /[\u4e00-\u9fff]/.test(c) && !SKIP_CHARS.has(c))
}

/**
 * 字重合的打分：宾语的不同实字在证据里出现了多少。
 *
 * 为什么不用 2-gram Dice（当时也考虑过）：中文的合成词换个语序就一条都对不上——
 * 「扇子剑刀」对「红蝶折扇」+「真菰日轮刀」，2-gram 只能命中「折扇」的一半。
 * 字重合会松一些，但观察版宁可多记，等误报数据再收紧。
 *
 * @param {string} object 宾语
 * @param {string} text 证据文本（多个来源会先拼在一起再比）
 * @returns {{ratio: number, hits: number, total: number}}
 */
export function scoreOf(object, text) {
  const chars = solidChars(object)
  const total = chars.length
  if (!total) return { ratio: 0, hits: 0, total: 0 }
  const body = String(text ?? '')
  let hit = 0
  for (const c of chars) if (body.includes(c)) hit++
  return { ratio: hit / total, hits: hit, total }
}

/** 字重合率（0–1）。单看它不够：长宾语会因一个常见字就被拉高。 */
export function overlap(object, text) {
  return scoreOf(object, text).ratio
}

/**
 * 宾语在某一摞证据里有没有落点。
 *
 * 两个门槛取其一：重合率 ≥0.6，或（实字≥3 且命中≥2）。
 * 后者是给「扇子剑刀」这种跨两条证据的合成词留的：它跟「红蝶折扇」「真菰日轮刀」
 * 各只撞上一半，拼起来命中 2 个字（扇、刀），2/4=0.5 过不了 0.6，但确实是同一批东西。
 * 两条证据先拼成一段再比，因为「看过」这件事本来就是一整摞。
 */
function hits(object, list) {
  const corpus = (Array.isArray(list) ? list : []).filter(Boolean).join('\n')
  if (!corpus) return false
  const s = scoreOf(object, corpus)
  return s.ratio >= 0.6 || (s.total >= 3 && s.hits >= 2)
}

/**
 * 一句话的判定：`backed`（动过手）/ `borrowed`（只有看过读过）/ `unbacked`（都没有）。
 * `backed` 由调用方丢掉——账上对得上的话不是问题。
 *
 * @param {{object?: string}} claim
 * @param {{did?: string[], read?: string[]}} evidence
 * @returns {'backed'|'borrowed'|'unbacked'}
 */
export function verdictFor(claim, evidence = {}) {
  const object = String(claim?.object ?? '')
  if (!object) return 'unbacked'
  if (hits(object, evidence.did)) return 'backed'
  if (hits(object, evidence.read)) return 'borrowed'
  return 'unbacked'
}

/**
 * 整段话过一遍：返回每一条候选连同判定。
 * 纯函数（账由调用方给），测试直接从事件流/作品表出发，不造中间对象。
 *
 * @param {{text?: string, events?: object[], works?: object[]|{items?: object[]}}} o
 * @returns {Array<{verb: string, object: string, sentence: string, state: string}>}
 */
export function classifyClaims({ text = '', events = [], works = [] } = {}) {
  const evidence = evidenceOf({ events, works })
  return claimsIn(text).map((c) => ({ ...c, state: verdictFor(c, evidence) }))
}

/** `claim:<日> <state> <verb> <object>` → 这一条记的是哪件东西。 */
function objectOf(metaText) {
  return String(metaText ?? '').split(' ').slice(3).join(' ')
}

/**
 * 观察版入口：判定 + 落一条 meta + 写一行日志。
 *
 * 失败一律吞掉（日志里留一行）——记账不能连累她说话，与 turns.js 同一条铁律。
 *
 * @param {object} o
 * @param {string} o.root 数据目录
 * @param {string} o.text 她这一轮说出口的话
 * @param {string[]} [o.refs] 这句话对应的事件 id（写进 meta 的 refs）
 * @param {string} o.day 成长日 YYYY-MM-DD
 * @param {number} [o.stage]
 * @param {number} [o.now]
 * @param {(msg: string) => void} [o.log]
 * @returns {Promise<{found: number, wrote: number, disputed: number, states: string[]}>}
 */
export async function observeClaims({ root, text = '', refs = [], day, stage, now = Date.now(), log = () => {} } = {}) {
  const out = { found: 0, wrote: 0, disputed: 0, states: [] }
  try {
    const list = await readEvents(root).catch(() => ({ events: [] }))
    const works = await readWorks(root).catch(() => ({ items: [] }))
    // 取证只用窗口内的账：更早的事算「以前做过的」也对——窗口是 90 天，不是只今天。
    const since = Number(now) - CLAIM_WINDOW_DAYS * DAY_MS
    const windowed = (list?.events ?? []).filter((e) => {
      if (!e?.text) return false
      const at = Date.parse(e.ts ?? '')
      // 没时间戳的老账一律算进来：宁可让它成为证据，不漏判。
      return !Number.isFinite(at) || at >= since
    })
    const findings = classifyClaims({ text, events: windowed, works })
    out.found = findings.length
    out.states = findings.map((f) => f.state)

    const prior = (list?.events ?? []).filter((e) => e?.type === 'meta' && String(e.text ?? '').startsWith('claim:'))
    const today = prior.filter((e) => String(e.text).startsWith(`claim:${day} `))
    const recent = new Set(
      prior
        .filter((e) => {
          const at = Date.parse(e.ts ?? '')
          return Number.isFinite(at) && at >= Number(now) - CLAIM_SAME_OBJECT_DAYS * DAY_MS
        })
        .map((e) => objectOf(e.text)),
    )
    let wrote = 0
    for (const f of findings) {
      if (f.state === 'backed') continue
      if (today.length + wrote >= CLAIM_DAY_MAX) break
      if (recent.has(f.object)) continue
      await appendEvent(
        { type: 'meta', text: `claim:${day} ${f.state} ${f.verb} ${f.object}`, refs: Array.isArray(refs) ? refs : [] },
        // 2026-12-03（issue #193 复查时顺出来的）：这里原来不传 now，appendEvent 就用墙钟写 ts。
        // 上面 `recent` 是拿调用方的 now 算窗口的，两边不同源时「过了 7 天」永远判不出来——
        // 判据用的是调用方的表，写进去的却是墙钟，窗口一滑就对不上。传进去，两边同一个时刻。
        // 同一天社区 PR #199 用的是另一种写法（在事件上直接写 ts）；两种效果一样，
        // 这里保留「把 now 传进 ctx」这一种，免得同一个时刻在两处各写一遍。
        { day, stage, source: 'system', now },
        root,
      )
      wrote++
    }
    out.wrote = wrote

    // 她自己把话收回去，比我们判得准（2026-12-03，issue #190 第二轮回帖后加）。
    // 只在她说得出那一件的名字时才认：「我没做过」后面跟个「那个」不算——
    // 那句话分不清是收哪一条，硬记就成了新的误报。
    // 这条不需要她打开任何东西：话本来就会说出来，账自己跟上。
    const struck = new Set(
      prior.filter((e) => String(e.text).includes(' disputed ')).map((e) => objectOf(e.text)),
    )
    for (const sentence of String(text ?? '').split(/[。！？!?\n]/)) {
      const m = DENIED.exec(sentence)
      if (!m) continue
      for (const p of prior) {
        const object = objectOf(p.text)
        if (!object || struck.has(object)) continue
        if (!sentence.includes(object)) continue
        struck.add(object)
        await appendEvent(
          { type: 'meta', text: `claim:${day} disputed ${m[1].replace(/过$/, '')} ${object}`, refs: Array.isArray(refs) ? refs : [] },
          { day, stage, source: 'system', now },
          root,
        )
        out.disputed++
      }
    }

    if (findings.length) {
      const count = (s) => findings.filter((f) => f.state === s).length
      log(
        `claim · 这一轮 ${findings.length} 句像「我做过」：账上对得上 ${count('backed')}，` +
          `只有看过读过 ${count('borrowed')}，都没对上 ${count('unbacked')}` +
          (wrote ? `；记了 ${wrote} 条` : `；没记（今天 ${today.length} 条已满或同一件刚记过）`),
      )
    }
    if (out.disputed) log(`claim · 她自己把 ${out.disputed} 条收回去了（disputed）`)
  } catch (err) {
    log(`claim · 观察没跑完：${err?.message ?? err}`)
  }
  return out
}
