/**
 * person.js —— 「人」这个实体的形状（1.1.4，issue #183 第一阶段）
 *
 * 为什么单独一个文件：`schema.js` 要在写入时校验、`people.js` 要在派生时读、
 * `her_person` 要在回执里报 id。三处必须用同一套上限与同一套 nature，
 * 各写一份迟早会漂——漂了以后是一条人写不进去、或者写进去却永远不摆出来。
 *
 * 三条原则（issue #183 与用户 m02105 的裁定）：
 *   1. **只有显式登记才建人**。不从 `topic`、不从正文猜——猜错一次，
 *      她就永远以为那句判断是关于这个人的。
 *   2. **nature 只决定身份段分哪一栏**，不参与「这句判断有什么凭据」。
 *      凭据（`basis`：亲口 / 转述 / 作品 / 别人写的）是另一条线，在 `lib/basis.js`。
 *   3. **同名不猜**：名字命中多个时，调用方要么拿 id，要么被拒；没有「取最近那个」。
 *
 * 事件形状（纯加法，不升 `EVENT_SCHEMA_VERSION`）：
 *   person_add   { pid, name, nature, text: 一句为什么这是个人 }
 *   person_alias { pid, text: 小名 }
 *   person_merge { pid, into, text: 为什么是同一个人 }
 */

/** 一个人算什么。只影响摆在哪一栏，不影响判断能不能挂上来。 */
export const PERSON_NATURES = Object.freeze([
  'real', // 现实里的人：他朋友、家里人
  'fictional', // 作品里的角色
  'author', // 写东西的人：UP 主、作者
  'group', // 群里的人、桥那头的人
  'self', // 她自己——不进「你认识的人」
  'anonymous', // 没有名字的人：评论里那位、某条弹幕的主人
])

/** 名字最长多少个字（与 `schema.js` 的 `WHO_NAME_MAX` 同一个数）。 */
export const PERSON_NAME_MAX = 40
/** 「为什么这是个人」最长多少字。一句话就够，写长了是日记。 */
export const PERSON_NOTE_MAX = 200
/** 显式登记的人最多多少个；满了要她先 merge，不然列表本身就成了负担。 */
export const PERSON_REGISTRY_MAX = 50

/**
 * 「没有名字的人」单独一个名额（1.1.4，用户 m02973）。
 *
 * 为什么单独算：评论里那位、弹幕的主人、群里只说过一句话的人，数量可以很多，
 * 而且她记下它们的理由往往很薄。混进那 50 个实名名额里，会把真正的朋友挤掉；
 * 完全不给名额，又等于逼她永远不记「一个没名字的人」。
 *
 * 20 个，满了也不静默删——`her_person` 会回一句「记满了」并列几个可以腾位置的候选，
 * 由她自己决定放掉谁。
 */
export const PERSON_ANON_MAX = 20

/** 人物 id 的形状：`p_` + 小写字母数字。派生层、工具、测试都按这个认。 */
const PID_RE = /^p_[0-9a-z]{4,20}$/

/** 校验并规整 pid；不合法返回空串（调用方决定是拒还是跳过）。 */
export function normalizePid(v) {
  const s = String(v ?? '').trim().toLowerCase()
  return PID_RE.test(s) ? s : ''
}

/** 名字：压空白、去掉包住它的引号、截到上限。 */
export function normalizePersonName(v) {
  return String(v ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/^[「」『』“”"']+|[「」『』“”"']+$/g, '')
    .trim()
    .slice(0, PERSON_NAME_MAX)
}

/** nature：认不出就退回 `real`——写错一个词不该让整条事件被拒。 */
export function normalizeNature(v) {
  const s = String(v ?? '').trim().toLowerCase()
  return PERSON_NATURES.includes(s) ? s : 'real'
}

/**
 * 生成一个 pid。用毫秒 + 两位随机。
 * 只有 36² = 1296 种尾巴：同一毫秒里建两个人，尾巴有 1/1296 的概率撞上。
 * 所以落库前必须过 `freshPersonId` 查一遍历史，不能把这里的结果直接当唯一键。
 */
export function newPersonId(now = Date.now(), rand = Math.random) {
  const base = Math.max(0, Math.trunc(Number(now) || 0)).toString(36)
  const tail = Math.floor(rand() * 36 ** 2)
    .toString(36)
    .padStart(2, '0')
  return `p_${base}${tail}`
}

/**
 * 生成一个历史里没用过的 pid（issue #222，2026-12-09 晴猫报告）。
 *
 * 为什么必须先查重：pid 是派生名单的唯一键（`lib/people.js` 用 Map 按 id 记人），
 * 同毫秒的两个人一旦撞了尾巴，后写的那条会静默顶掉前一条——名单少一个人，
 * 前一个人名下的判断还会挂到后一个人身上。事件流没坏，但派生结果已经错了。
 *
 * 试满 8 次还撞（只会出现在测试把随机数钉死的场景），就把随机部分换回 `00`
 * 再接递增序号。`used` 是有限集合，这个循环一定停，也不会返回重复 id。
 */
export function freshPersonId(used, now = Date.now(), rand = Math.random) {
  const taken = used && typeof used.has === 'function' ? used : new Set()
  for (let i = 0; i < 8; i += 1) {
    const id = newPersonId(now, rand)
    if (!taken.has(id)) return id
  }
  const base = newPersonId(now, () => 0)
  let n = 0
  while (taken.has(`${base}${n.toString(36)}`)) n += 1
  return `${base}${n.toString(36)}`
}

/** 摆给人看时，nature 怎么念（身份段的分栏标题用）。 */
export const PERSON_NATURE_TEXT = Object.freeze({
  real: '现实里的人',
  fictional: '作品里的角色',
  author: '写东西的人',
  group: '群里的人',
  self: '我自己',
  anonymous: '没有名字的人',
})
