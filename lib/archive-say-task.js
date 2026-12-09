/**
 * 旧会话导入时剥掉 say.js 的「## 这次」任务包装。
 *
 * 为什么单独放开：实时写入的 user 消息也会经过 say.js，但她的会话历史里
 * 那条消息本来就是“这一轮的任务”，不是{T}说过的话；导入旧房时如果不剥，
 * `## 这次`、`## 他跟你说话了`、`先把话回给他` 会被当成原话存进档案，
 * 检索时污染原话、也让她把提示词当成谁说过的话。
 *
 * 边界：只剥结构完整的包装（能找到 `## 这次`、第二个“跟你说话了”标题和
 * 尾行/收尾说明），缺一段就原样返回，宁可漏剥也不误伤普通消息。中间的正文
 * 保留；纯图片占位（没写字，只发了张图）返回空串，调用方按“这轮没有他的话”处理。
 */

const HEAD_MARK = '## 这次'
const HEAD_RE = /^## .{1,60}(?:在群里)?跟你说话(?:了)?$/
const TAIL_RES = [
  /^先把话回给.{1,40}。$/,
  /^回一句给群里。?$/,
  /^回一句给这个人。?$/,
  // 1.0.x 的旧格式：没有「先把话回给他」，只有这一句，后面还跟着 growth_commit 的用法。
  /^（你想回就回。可以用 growth_commit.*）$/,
]
/** 尾行之后的工具说明；即使尾行没认出来，也不能把说明当原话。 */
const TAIL_STOP_RES = [
  /^你有一个工具 growth_commit/,
  /^它只能新增，不能修改或删除/,
]

/** 包装里的说明行：不是对话正文，跟着包装一起丢掉。 */
const FRAME_LINE_RES = [
  /^（这是外部群聊[\s\S]*）$/,
  /^（这是外面的人发来的私聊[\s\S]*）$/,
  /^（这是在外部群里跟你说的[\s\S]*）$/,
  /^（你要看就用 read_image[\s\S]*）$/,
  /^（要把它贴进回复[\s\S]*）$/,
  /^（图里如果写着[\s\S]*）$/,
  /^（.{0,40}没写字，只发了张图。）$/,
  // 群聊/外部私聊里只发图时宿主写的是这一句，不再带“没写字”。
  /^（只发了图。）$/,
]

function isFrameLine(line) {
  return FRAME_LINE_RES.some((re) => re.test(line))
}

/**
 * @param {string} text
 * @returns {string} 剥掉包装后的正文；没有可导入的正文时返回空串。
 */
export function unwrapSayTask(text) {
  const raw = String(text || '').replace(/\r\n/g, '\n').trim()
  const lines = raw.split('\n')
  // `## 这次` 不一定在第一行：1.0.x 的消息前面还拼着整段身份提示。
  let headAt = -1
  for (let i = 0; i < lines.length; i++) {
    if (lines[i].trim() === HEAD_MARK || lines[i].trim().startsWith(`${HEAD_MARK} `)) { headAt = i; break }
  }
  if (headAt < 0) return raw

  let head2At = -1
  for (let i = headAt + 1; i < lines.length; i++) {
    if (lines[i].startsWith('## ') && HEAD_RE.test(lines[i].trim())) { head2At = i; break }
  }
  if (head2At < 0) return raw

  let tailAt = -1
  for (let i = head2At + 1; i < lines.length; i++) {
    const line = lines[i].trim()
    if (TAIL_RES.some((re) => re.test(line)) || TAIL_STOP_RES.some((re) => re.test(line))) { tailAt = i; break }
  }

  const body = []
  const end = tailAt < 0 ? lines.length : tailAt
  for (let i = head2At + 1; i < end; i++) {
    const t = lines[i].trim()
    if (!t) continue
    if (isFrameLine(t)) continue
    // 图片路径行本身不是原话；她要看图时那条提示已经丢了，正文里只留字。
    if (/^!\[[^\]]*\]\(.+\)$/.test(t)) continue
    body.push(lines[i])
  }
  const out = body.join('\n').trim()
  if (!out) return ''
  return out
}
