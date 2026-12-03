# 仓库设计与工程约束

本文件适用于本仓库的所有代码、测试和文档变更。安装与使用见 `README.md`，贡献流程和注释规范见 `CONTRIBUTING.md`，版本记录见 `CHANGELOG.md` 与 `docs/releases/`。

下列约束属于设计验收条件；测试通过不能替代这些条件。

## 1. 零依赖

`package.json` 的 `dependencies`、`peerDependencies`、`devDependencies` 必须保持 `{}`。

- 使用 Node.js 内置模块：HTTP 使用 `fetch`，签名使用 `crypto`，解压使用 `zlib`，子进程使用 `child_process`。
- 不向插件依赖树引入宿主核心包，避免覆盖宿主运行时的版本或触发不兼容加载。相关故障见 README 中 `tool.js` 与 `unsupported JSON schema` 的说明。
- 测试使用 `node:test` 和 `node:assert`，不引入测试框架。
- 类型检查使用 JSDoc、`jsconfig.json` 和 `lib/types.d.ts`。核心模块保留 `// @ts-check`；CI 临时运行 `tsc --noEmit`，不将其加入 `devDependencies`。
- `lib/client.js` 由 `lib/client/*.js` 和共享压力公式生成。修改源文件后运行 `node scripts/build-client.mjs`，由架构测试及 CI 的 `--check` 验证逐字节一致。
- 星图页面修改位于 `lib/memorymap-page.html`，运行 `node scripts/build-map-html.mjs` 后提交生成模板；CI 以 `--check` 验证同步。观测站维护与读写边界见 `docs/webui.md`。

## 2. 人格与设置边界

不得新增性格滑条、好感度数字、亲密度进度条、人设输入框或情绪标签。设置页只提供作息、配额、联网等环境参数；人格只能通过事件形成。任何允许用户直接指定人格结果的入口都不符合本项目的设计。

以下称谓配置不属于人格设置：

- `owner.pronoun`（0.9.9，issue #127）：`他` / `她` / `TA`，默认 `他`。只影响模型模板中对主人的指代及相关称呼识别，不改变性格或界面文案。允许经 `/config` 和 `ask_pronoun` 修改。
- `self.pronoun`（1.0.1，issue #139）：`他` / `她` / `祂`，默认 `她`。只影响设置页、状态卡、报告和自检中的旁观者固定文案；不进入身份提示词，不改写对话、日记、事件、产品名或文件名。仅经 `/config` 修改，不提供设置页控件。
- `owner.slotName`（1.1.8）：可选的 1 至 12 字称谓，仅决定 `{T}` 的填充值，未设置时使用 `owner.pronoun`。不改变性格、说话方式或称呼识别；称呼识别仍依据 `owner.pronoun` 与事件流，`model.name` 为唯一来源。允许经 `/config` 修改，不提供设置页控件。建议使用昵称，避免填写第三人的姓名而造成身份指代歧义。

允许导入已有个体的交接单，以继承既有起点，但必须同时满足以下条件：

1. 正文只写入 `seed` 事件，不写人格配置；`persona` 键不进入 `/config` 白名单。后续变化通过事件修订。
2. 仅在尚无 `seed` 时接受导入；已有起点返回 409，必须先由用户明确重置。
3. 不迁移成长结果。成长天数从第 1 天开始，判断、疤、拒绝记录和日记不导入。

## 3. 规则与输入防护

规则实现以 `lib/rules.js`、`lib/persona.js` 的 `PRESCRIPTION_BANS` / `HARD_BANS` 为准。

| 约束 | 实现位置 | 验证位置 |
| --- | --- | --- |
| 撒娇卖萌表述为“还不会”，不写成“不许” | `rules.js` 的 `learn-affection` | `test/rules.test.mjs` |
| 不设置好感度或亲密度数字 | `rules.js` 的 `no-relational-score` | `test/rules.test.mjs` |
| 不能读取自身数值与设定，可以读取自己说过的话 | `rules.js` 的 `no-read-self`，`restrict.js` 的 `HER_TOOLS` | `test/rules.test.mjs`、`test/restrict.test.mjs` |
| 不能通过工具修改自身设定 | `rules.js` 的 `no-self-modify`，`capture.js` 的 `growth_commit` 写入口 | `test/rules.test.mjs`、`test/capture.test.mjs` |

物理层与契约层规则不进入提示词（`section: null`），通过路径隔离与工具权限落实，避免在提示词中暴露内部设定位置。

新工具、新接口和外部文本来源必须经过 `lib/guard.js`。重塑人格的指令应在输入层过滤；cookie、token、`sk-`、Bearer 和长 base64 等秘密外发检查不得绕过。

## 4. 文案与称谓

- 界面文案统一使用“你”，不使用独立的“他”；“其他 / 其它”等词素除外。对话和引用原文不受此限制。`test/p5.test.mjs` 检查客户端字符串字面量，不检查注释。
- 模型读取的模板使用 `{T}`（`lib/pronoun.js` 的 `OWNER_SLOT`）指代主人，出口经 `fillOwner(text, pronoun)` 填充。`persona.assemble()` 和 `use.js` 的 `description` / `brief` 已在出口处理。称呼识别正则中的字面字符不属于模板文案。
- 成长机制统一称为“四个阶段 / 三道瓶颈”，不使用“四道门 / 三道门”。
- 立场在四个阶段完成后形成，不属于第五关。原理图保留独立的“立场清单”区块。

涉及文案或原理图时，检查 `test/p5.test.mjs`、`test/pronoun.test.mjs`、`test/principle-zoom.test.mjs`、`test/principle.test.mjs` 和 `test/stance.test.mjs`。

## 5. 事件与数据完整性

`events.jsonl` 是唯一可信源，一行一条，只能追加。不得改写、删除或重排已有记录。

- `state.json` 是派生快照，必须能由 `rebuild()` 从事件流重算。
- 遗忘通过降低召回实现，不删除事件。`persona.js` 的 `foldOlderBeliefs` 折叠较早判断，疤不折叠；原文仍可经 `her_recall` 读取。
- 重置由 `lib/reset.js` 封存旧目录；恢复由 `lib/backup.js` 在替换前将旧数据移至 `dsh-fish-backups/pre-restore-*`。失败时不得丢失旧档。
- 新增事件类型通常不需要提升 `EVENT_SCHEMA_VERSION`，旧读者会跳过未知 `type`。改变字段语义、删除字段或将可选字段改为必填时，必须提升 `v` 并实现迁移；旧程序必须拒绝不支持的新版本。

## 6. 验证要求

在仓库根目录运行完整测试：

```bash
node --test
```

当前基线 **3819 个**，独立进程运行应全部通过。提交前必须查明所有失败原因，包括与本次变更看似无关的失败。

- 默认不传测试路径，由 Node.js 发现测试文件；CI 覆盖 Node.js 20、22、24，并单独运行 Windows 检查。
- 不使用 `node --test "test/*.test.mjs"`：Node.js 20 不展开带引号的 glob。
- 不使用 `node --test test/`：该形式在 Node.js 26 + Windows 上存在兼容问题。
- 受限环境可逐文件运行，或在支持的 Node.js 版本使用 `--test-isolation=none`。后者会让部分 ULID 和 cover 测试因共享进程发生跨文件干扰，应通过逐文件独立运行确认。
- `test/media.test.mjs` 的 `detectFfmpeg` 需要创建子进程。环境禁止 spawn 时应记录验证限制，不得删除断言。

修改人格提示词后检查 `test/persona-golden.test.mjs` 的 14 个固定场景。快照差异必须逐项审查；确认属于预期变更后，才可在 PowerShell 中执行以下命令并再次审查 diff：

```powershell
$env:UPDATE_GOLDEN='1'
node --test test/persona-golden.test.mjs
Remove-Item Env:UPDATE_GOLDEN
```

不得通过削弱断言消除快照失败。

### 6.9 会话压力取数

胶囊请求 `light=1` 只计算当前会话；弹层请求 `composite=1` 才计算历史对照。历史样本来自其他会话，胶囊路径不得承担这部分扫描成本。

## 7. 桥接与第三方能力

IM 协议、登录和收发由独立桥接程序负责，不内置于本插件。推荐通过 HTTP 投递；白名单用于放行独立插件提供的工具。

### 7.1 HTTP 投递与路由

桥接程序优先使用 HTTP，避免为投递消息另起 DSH 进程或直接修改 `instance.json`。桥自建会话的识别见 §10 和 `docs/认人判据.md`。

```http
POST /dsh-fish/say
Content-Type: application/json

{ "text": "…", "channel": "qq-group:987654", "scene": "group", "speaker": "张三", "speakerId": "10001", "owner": true, "title": "群名" }
```

| 字段 | 要求与语义 |
| --- | --- |
| `text` / `image` | 至少提供一个；`image` 为 base64 图片 |
| `channel` | 稳定的渠道键，最多 120 字；不得包含消息 id、时间戳或递增序号 |
| `scene` | `desk`（默认）、`private` 或 `group`；群消息必须明确传 `group` |
| `room` | `house` 合并到书房，`channel` 使用独立渠道会话；默认私聊进书房、群聊独立 |
| `speaker` | 说话人显示名，各场次均写入正文前缀 |
| `speakerId` | 稳定身份 id，最多 120 字；识别优先于昵称，避免重名或改名造成误认 |
| `guest` | `true` 表示外客私聊，不计主人的联系、轮数或书房记录 |
| `relay` | `true` 表示主人转述他人内容；投递前缀使用“（{T}转来的）”，`heard` 带 `flags:['relay']`，召回标注转述。不传时兼容旧行为 |
| `owner` | 群聊中 `true` 表示主人本人，由桥按稳定账号判断，插件不猜昵称 |
| `title` | 侧栏显示名；未提供时使用 `channel` |

`lib/channels.js` 的 `resolveChannel` 负责路由：无 `channel` 使用书房；群聊默认按渠道建房，私聊默认进入书房；`room` 可以显式覆盖布局。

群聊的身份和记录规则：

- 群聊未传 `owner:true` 时按群友处理，不写 `heard`，不记作主人来访。
- 群聊传 `owner:true` 时可按旁听设置写 `heard` + `scene:'group'`，但不写 `seen:`、不涨轮数、不触发书房轮换。
- `people.others.rememberOthers` 默认关闭。启用后可写群友 `voice`，每天最多 5 条、每人每天 1 条、每条 160 字；无法识别说话人时不记录。
- 群房近期对话按 `group:<channelKey>` 分桶；容量达到上限时，较早一半可形成 `voice` + `flags:['digest']` 摘要，每房每天最多一次。摘要明确标为非原话，不进入 beliefs、立场、人物档案或引句池，原事件不删除。

必须区分两条输入路径：`/say` 按显式 `scene` 识别群聊，只传 `speaker` 不足以声明群聊；宿主 prompt 路径的 `classifyMessage()` 会将 `scene:'group'` 或说话人标记识别为群消息。桥应始终传入准确场次和身份，避免依赖回退规则。

私聊默认按主人处理。需要区分好友私聊时，设置 `config.bridge.ownerIds`（最多 20 个字符串、每项最多 120 字，不提供设置页控件）：

```json
{ "bridge": { "ownerIds": ["10001", "10002"] } }
```

名单非空时，私聊的 `speakerId` 必须命中；未提供或未命中一律按外客处理，即使传了 `owner:true`。该名单不改变群聊规则。处理日志带 `speakerId` / `channel`；`/say` 回执的 `as`（`owner` / `member` / `guest`）和 `asNote` 可用于排查。

群房默认 7 天轮换（`rooms.groupRotateDays`，`0` 关闭）。`channels.json` 最多保留 200 条，常规回收仅清理闲置超过 30 天的记录；超出上限时淘汰最久未活跃的记录，下次投递重新建房。

```http
GET /dsh-fish/whoami
```

返回 `plugin`、`version`、`root`、`home`、`sessionId`、`writable`。`writable:false` 表示数据目录由另一实例占用，桥不得再启动竞争实例。

宿主 `/dsh-fish/*` 路由受 `connection.requestRejection()` 的 Host 与会话认证检查保护，外部进程通常返回 401。外部桥推荐启用插件本机投递口：

- `config.bridge.port` 默认 `0`（关闭）；启用后绑定 `127.0.0.1:<port>`，提供 `/say` 与 `/whoami`，字段与宿主路由对应。
- 校验 Host，拒绝带 `Origin` 或不允许的 `Sec-Fetch-Site` 的浏览器请求；写入请求要求 `application/json`。
- `/say` 不额外校验密钥，能访问该端口的本机程序可以投递。修改端口保存后生效；`/whoami` 附带当前 `bridge` 地址。
- `/claim` 与 `/release` 仅在显式启用 `bridge.claim` 后开放，另需 `x-fish-token`，见 §10。

自行生成宿主认证 cookie 依赖 DSH 内部密钥布局，不作为稳定接入契约。独立浏览器直接打开宿主 `/dsh-fish` 路径也不构成有效登录。

### 7.2 消息来源与记账

1. 事件支持可选 `scene`，非 `desk` 时落库。宿主消息的场次写入 `source.scene`。
2. 主人联系记录只由书房或私聊的非外客消息触发。群聊 `heard` 不计联系；本地客户端消息只有在已登记的她的会话内才写 `seen:`，其他 agent 的对话不重置冷落计时。桥接消息继续按来源契约识别。
3. 群聊与外客消息带说话人前缀，外部正文经过 `sanitizeForeign`，避免混淆不同说话人。
4. `source.form` 的 `snapshot`、`notice`、`catalog`、`instructions`、`recall` 属于宿主上下文标记。桥转述人类消息时不使用这些保留值，可省略或使用 `relay`。
5. `sessionController.prompt()` 固定写 `kind:'user'`，将 `requestId` 写入 `source.rpcId`，`clientTimeZone` 可选。插件自己的 `PLUGIN_RPC` 前缀先排除；便条使用 `source.fish:'note'`。桥应提供时区，以兼容 `dsh-time-context`。独立的渠道尾注仅在记账时裁剪，不改会话原文。
6. 桥调用 `prompt()` 前可以按同一 `rpcId` 登记场次，避免将群聊、外客或机器轮次计为主人私聊：

```js
ctx.emit('dsh-fish/source', { rpcId, scene: 'group', owner: true })
```

登记字段为 `rpcId`、`scene`、`owner`、`guest`、`machine`。表最多 200 条，保留 5 分钟；`machine` 判为 `plugin`，`guest` 判为 `group`，群聊主人判为 `group-owner`，其他按登记场次处理。不登记时保留旧桥兼容行为。旁听仅裁剪完整的括号式群聊抬头，见 `lib/hear.js` 的 `stripLeadingHeader()`。

### 7.3 发送工具与交互卡片

当正文由部署自动发送时，不需要设置发送工具。仅在必须调用工具才能发出消息的部署中配置以下选项：

- `proactive.sendTools`：发送工具名，同时加入 `tools.allow`。成功调用记 `proactive-turn:` 并占额度；自主静默记 `proactive-silent:`；调用失败、结果缺失或投递未确认记 `proactive-fail:`，不占开口额度，不按自主静默折叠。仅在返回内容中声明失败、但工具未报错的情况无法自动识别。
- `proactive.idleCountsSeen`：默认关闭；启用后 `seen:` 可中断静默并视为主人回应。依赖 `/say` 或可识别的桥来源，可能扩大联系计数范围，部署方应核对来源。
- `proactive.foldSilent:false`：关闭静默轮历史折叠，保留记账。

其他插件可通过同步事件报告忙碌状态：

```js
ctx.on('dsh-fish/busy', (sessionId) => stillPlaying(sessionId) ? true : undefined)
```

只有 `true` 表示忙碌；不忙返回 `undefined`、`null` 或 `false`，Promise 不按忙碌处理。其他非空值可能阻断后续监听器。忙碌结束后必须撤销标记。调度器自身也检查书房会话是否正在运行。

`ask_owner`、`bring_back` 和规矩申请默认使用会话输入框上方的卡片，界面等待 5 分钟。桥可接收 `dsh-fish/card` 并转发：

```js
// questions 与宿主 userQuestions.ask 同形；detail 是可为空的理由。
ctx.on('dsh-fish/card', (card) => {
  if (!isHers(card.sessionId)) return undefined // 不接收时同步返回，避免阻断其他监听器。
  return relay(card)
})

async function relay(card) {
  await sendSomewhere(render(card)) // 失败抛错，卡片回退到会话。
  remember(card.id) // 持久化 id，以支持延迟回答和宿主重启。
  return { via: 'QQ 私聊' }
}

const result = await ctx.bail('dsh-fish/answer', { id, selected: ['可以'] })
```

- `card` 包含 `id`、`sessionId`、`questions`、`detail`。`bring_back` 来自出门会话，不能只匹配书房。
- 仅 `{ via }` 表示接收；异常或 35 秒超时回退会话卡片。回合取消时不再弹卡，未答请求仍可从观测台处理。`via` 经 `guard.js` 检查。
- 疑似含凭据的卡片不向桥广播，只保留本机会话卡片并记录 id；检查包含截断前原文。
- `selected` 必须匹配选项原文，不接受数字下标。无效或写盘失败返回 `{ ok:false, why }`，不能视为同意；只有成功结算一次。插件未启用时可能返回 `undefined`。
- 回答不自动进入模型对话，桥仍需另行投递人类答复。保留失败的 id 以便重试；有效期由本插件判断：`ask_owner` 一天、规矩申请三天、`bring_back` 不过期。

### 7.4 工具白名单

桥或其他独立插件提供工具时，将实际工具名加入 `config.tools.allow`。例如 qq-bridge 的工具可能为 `qq_send_message`、`qq_get_unread_messages`、`qq_reply`，部署时必须以 registry 为准。

- 白名单与 `HER_TOOLS` 取并集，只增加能力，不用于删除基础工具。
- `toolBrief(extra)` 和 `lib/selfdoc.js` 将额外放行工具写入身份文档。启用收窄时使用 `currentAllowExtra()` 的有效名单；关闭时使用配置名单。
- 设置页保存后通过 `refreshToolRestrict()` 先安装新限制、再释放旧限制，避免权限瞬间全开。手动修改配置文件仍需重启或重新保存。
- `recheckToolRestrict()` 在唤醒前及启动后 4 秒重新核对 registry；dispose 时清理定时器。相同 `knifeKey` 不重复应用。
- 新会话最多等待 3 秒注册：部分到齐时按已注册项收窄（`narrowed-late`），完全无可识别项时才 `deferred` 并依赖守卫。梦与宿主定时工具的说明仍按启动配置生成，修改后需要重启。
- 基础鱼工具不在额外名单中重复说明；`her_dream` 由梦开关控制，不以白名单作为修复入口。

相关验证见 `test/beliefs.test.mjs`。所有 IM 平台均遵循独立桥接与白名单规则；场次只描述消息环境，不创建多套人格。

### 7.5 素材契约

第三方工具可以返回结构化素材，由接入调用方明确送入契约处理。登记来源或放行工具不会自动捕获其返回值。

- `coerceMaterial()` 校验形状，`sourceMaterial()` 按登记来源处理，`renderMaterialText()` 渲染。完整字段与限制见 `docs/素材契约.md`。
- 登记的 `kind` 是分类依据；内置来源同名优先。`fact` 原话缺少 URL 或同条事实项时降为观点；来源不能自行提升证据级别。
- 引文仅裁首尾空白，保留内部字符。超长引文拒绝整条素材，不静默截断为可引用原话。
- 不合规内容回退为普通工具结果，不应使工具调用失败。数量裁剪与整条拒收的区别以契约文档为准。
- 接入方负责渲染、防护及 `meta mat:<source>:<key>` 记账；素材可供召回、引句和统计使用，但不自动成为 beliefs、立场或成长结果，也不占身份文档的固定素材预算。
- 不新增通用 `read_source` 入口。来源清洗分别实现；契约约束内容质量，不控制调用频率。

## 8. 工具能力说明

新增、改名或删除工具时，必须同步能力地图，`test/toolmap.test.mjs` 会按源码 `defineTool` 名称核对。

身份文档中的工具说明按以下顺序组织：

1. 使用处境：描述什么情况下需要这项能力。
2. 动作与结果：说明能做什么、会留下什么。
3. 参数细节仅写在工具 `description`，不在身份文档重复枚举、默认值或分页规则。

“我做过的事”由 `lib/use.js` 的 `withUse` 与 `resumeLines` 根据 `use:` 事件生成，无记录时不显示，不得手工维护。

场景工具只在对应场景提供，不进入书房身份文档；处境说明写在 `description` 首句，并在 `SCENE_TOOLS` 登记 `why`。普通工具登记在 `test/toolmap.test.mjs` 的 `MAP`。

## 9. 私人扩展位置

私人插件必须位于本仓库外，不添加到 `lib/`、`plugin/`、`user-plugins/` 或 `extras/`。

- `lib/` 随主包升级替换，`package.json` 的 `files` 为发布白名单；私人目录不能依赖主包发布或测试基线。
- 使用独立 DSH 插件（`inject = ['tools']`、`ctx.tools.register()`），通过 `dsh plugin --profile <profile> add "link:<目录>"` 安装，再加入 `config.tools.allow`。
- 推荐扩展时只在 README 添加对方仓库链接，不复制代码进入本仓库。
- 需要素材引用时采用 §7.5，不另开通用读取接口。

## 10. 会话身份判据

以会话 id 识别身份。工作目录仅决定未登记会话是否具备等待桥接认领的条件，不能单独作为身份凭据。完整说明见 `docs/认人判据.md`。

- `isHerAgent()`（别名 `isHerHome`）决定身份挂载与工具收窄。
- `isHerAnywhere()` 包含出门场景，只决定身份挂载，出门不沿用书房工具收窄。
- 插件创建会话时使用 `asHerSession()`，返回后登记 id；重启从 `home.json` / `channels.json` 恢复，认回旧窗口时同步登记。
- 桥自动认领需要合格目录、未登记 id 和有效来信。来信满足其一：`source.bridge === true`；非本插件的 `plugin:<名称>` 且无 `fish` 标记；`kind:'user'` 且为群聊、外客或无时区的 `human`。`retry` 与空 kind 不触发认领。
- `classifyMessage()` 将普通 `plugin:` 消息保持为 `context`；仅显式桥标记或与认领时保存的 `via` kind 相符的消息可按人类来源处理。显式 `/claim` 未指定 kind 时不限制 kind；旧记录可补 `source.bridge:true` 或重新认领。
- `~/.dsh-fish/home` 与 `bridge.dirs` 是合格桥目录。无时区、无 rpcId 的直接 `kind:'user'` 投递只在这些目录按桥消息处理；桥会话不由本插件自动轮换，避免桥继续向旧 id 投递。
- `/claim` 需 `bridge.claim:true`、token、活跃 agent 且会话创建不超过 10 分钟。`/release` 撤销身份登记与挂载，但已收窄的工具面需重开会话才能完全恢复。

不得将用户在同目录中创建的普通会话认作她，不得放宽重试消息的认领条件。认领只补挂既有会话，不重建会话；身份惰性读取，工具面可能晚一轮更新。

已知边界：旧宿主缺少会话 id 时，工具收窄可能回退 cwd，而身份不回退；热重载前已存在的 agent 不会重新触发 `agent/created`，不能依赖自动认领，需重启宿主。

## 提交前检查

- [ ] 三个依赖字段保持 `{}`
- [ ] 未新增人格设置入口，新输入口经过 `lib/guard.js`
- [ ] 工具能力地图与场景登记已同步
- [ ] `node --test` 3819 全绿
- [ ] 客户端分片或共享公式修改后，已重建并核对 `lib/client.js`
- [ ] 界面文案与模型模板符合 §4
- [ ] 事件格式变更已实现迁移并更新 CHANGELOG
- [ ] 包名与加载器标识兼容，未添加私人插件目录
- [ ] 升级或迁移脚本变更已同步 README 升级表和相关发布说明
- [ ] 注释与文档符合 CONTRIBUTING，当前测试基线与实际一致

## 包名与安装兼容性

包名为 `@ssamurias/dsh-fish`。安装方式见 README。

1. `lib/client.js` 的 `__ModuleLoader__.load({ id })` 必须等于 `package.json` 的完整包名。客户端按 loader 条目名解析 bundle；不一致会导致设置页不加载。保留 `test/client.test.mjs` 从包元数据读取名称的断言。
2. `cordis.patch.yml` 的 `id` 保持 `dsh-fish`，`name` 使用完整包名。前者关联客户端 bundle URL，后者用于导入。
3. 保留 `lib/selfupdate.js` 的 `normalizeScript()` 和安装脚本的旧键归一化，避免旧 profile 同时注册两份插件并触发 `duplicate factory registration`。
4. `scripts/fix-legacy-link.mjs` 必须兼容源码 `link:`、tgz `file:` 和 `@ssamurias/dsh-fish@x.y.z` 版本安装，见 issue #43 与 `test/fix-legacy-link.test.mjs`。只处理前两类会遗漏旧依赖键与 bundles 条目。
