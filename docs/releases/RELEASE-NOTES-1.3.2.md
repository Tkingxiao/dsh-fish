[← 全部版本](https://github.com/mochi-fish/dsh-fish/blob/main/docs/releases/README.md)

# 1.3.2 · 受众隔离封口、记忆演进校准与独立检索抗劫持

2026-12-11

这一版在 `1.3.1` 基础上集中修了单会话外客写盘隔离、判断确认与立场去重归因，并把便条接续、指代召回与原文-判断互参做成零外挂依赖的独立可用能力；同时接上了 trillion-context 1.1.x 的真实运行状态发现。

---

## 受众与生命体征隔离（P0）

- `growth_commit` 同时检查 `channels.json`、`sceneOf(root, sessionId)` 与 `audienceVerdict`：单会话群聊轮落 `scene: 'group'`，非主人/外客私聊轮落 `scene: 'private'` 与 `guest: true`，且两者均不写入 `seen:`，防止冷落检测被群聊或外客误清零。

## 记忆演进与立场归因修正（P2）

- **`revise` `verdict: 'confirmed'`**：不再把原判断标成 `refined` 或另推新句顶掉它；只叠高目标判断的检验次数与已检验标记，保持原判断 `active`，回执标明「原话照旧站着」，确认事件留在事件流供 `her_recall` 翻阅。
- **`her_stance` 去重计数**：活跃成员与其影子（`refined` 旧句）不再重复叠加 `verified`（每条分支取 `Math.max(m.verified, ...shadows)` 后跨成员求和）；真实 `deriveSelf` 产物按 `mentionHitIds` 去重统计提起次数，同时保留对合成测试夹具的兼容。
- **人物与便条脉络**：`people.js` 的 `changedFrom` 优先按 `c.supersededBy === j.id` 精确匹配旧句，缺少该字段的旧数据才退回时间序；`her_note` 引导换计划或改约时优先用 `done/drop + supersededBy` 接续，14 天未动且至少提过 2 次的便条自动进入 `dormant` 静默，并校验 `supersededBy` 目标合法性。
- **回执不再把旧原话摆出来**：同一话题新写一条时只给旧条编号，不再复述上一次的原文；只有明确 `revise` 时才摆被改的那句，减少顺着旧话往下说。
- **几乎逐字重复的判断不再写第二条**：同一标签下与已认下判断相似度达到 0.85 时，回执指向旧编号并提示用 `revise` 改那条；换了说法补一句仍会正常写入。
- **回看同一件事的多条来路按真实时间排**：`her_stance` 的时间线不再按内部显著性排，跨年也不会把 12 月排到 1 月后面。

## 独立检索与提示抗劫持升级

- **`cue.js` 输入清洗与指代唤醒**：打分前先剥掉代码块、URL 与多行 `>` 引用，防止长粘贴劫持联想；词面未命中但出现明确指代前情词（`ANAPHORA_CUE_RE`）且不在群聊/外客轮时，最多带出 1 条最近未静默的 `open` 便条或 `model.beliefs[0]` 活跃锚。
- **原文与判断互参**：本机 `her_archive` 主人非群聊按词检索末尾追加最多 3 行 `关联便条与当前判断：`，`her_recall` 便条命中显示 `→ 已接续至 <supersededBy>`；`foldedRecallNote` 补齐独立 `her_archive` 指引，并在各检索分支明确「旧摘要或旧印象若与带日子的原话对不上，以原话和最新情况为准」。
- **结构化输出与远端兼容**：`growth_commit`、`her_recall`、`her_note`、`her_people`、`her_stance` 补齐 `items` 结构化输出；`her_archive` 远端 `trillion` 通路补齐敏感信息脱敏、`tooBroad` 提示与折叠摘要过滤；宿主上存在 `context_search` / `context_query` / `context_aggregate` 时自动放行进工具面而不污染 `HER_TOOLS`。

## 宿主适配与收尾（合入 `main`）

- 集中宿主适配层至 `lib/host-compat/`，修复 `her_say` 注销句柄、无 WebServer 时的监听清理与手动收尾漏掉作品工具数组的问题；设置页集中处理凭据，明确登录失效和来源被拒，不自动重放写请求。
- 新增 [宿主适配与接线](https://github.com/mochi-fish/dsh-fish/blob/main/docs/宿主适配与接线.md) 与本地宿主契约烟测；对照 `0.2.3-alpha.4`，整版本兼容状态仍为 unknown。

## 接上 trillion-context 1.1.x 的真实例

1.1.x 把 trillion 的运行状态和以前不一样了：`TRILLION_HOME` 指向的是安装根，状态在 `<home>/state`；新版本把活着的代理写在 `state/instances/*.json` 里，不再只写 `proxy-origin`。1.3.1 只按老位置找，设了 `TRILLION_HOME` 的机器会跳过真正的新代理，静默回落到 XDG 里的旧目录。

这一版把发现逻辑补齐，并用真实 1.1.0 代理跑通了 `search` / `expand`；1.1.1 的历史接口是加法，已按新契约补齐 `includeUnfolded`、`__tail__`、`aggregate`、`tooBroad` 与 `truncated`，实例发现也按 1.1.1 的 `instances` 推荐顺序收口。

- 先找 `$TRILLION_HOME/state`，再保留根目录兼容旧用法；不会再因为只改了一半而连错代理。
- 先读 `state/instances/*.json`，挑 pid 还活着、同 lane 最新、且 `portReleasedAt` 未置位的一条；死进程和正在排空的实例会跳过。
- 没有同 lane 的活实例才回落 `proxy-origin`；JSON 形态的 `proxy-origin` 同样校验 pid/lane/portReleasedAt。没有 dsh 实例时只回落无 lane 的手动 daemon，不会把 claude/codex 的代理当成自己的。
- 历史入口关着（没有 `history-token`）时，回执会明说是入口没开，不冒充「找不到代理」。
- 群聊原文开关关着时，固定群房视角不能从 `sessionId` 漏出去；用房间名指到群房也会被拒绝。
- 旧档案迁移的尾巴补干净了：`archive-migrate --unwrap` 按行首认尾行，`先把话回给…` 和后面的 `growth_commit` 说明拼在同一行也能整段截掉；`只写你自己说的话…`、`哪件小事…`、`回一句给…` 也会剥掉。`--apply` 结束会报 `remainingWrapped`，`state.lastAt` 取全档最大帧时间，不再停在旧日期。
- 开档案之前的那段当前房，现在可以补了：设置页「对话原文」里点「补当前这间房」，先数还差几轮，确认后只补这一间，已经实时写过的轮次按宿主 seq 跳过；另有「打开档案时自动补当前这间房」开关，默认关。群房仍受「群聊房也存原文」拦。当前这间房直接看上下文，换过房、上下文被压缩、或想翻别的房再用 `her_archive`。
- 真实代理的 `search` 返回 `roles` 是集合、`occurredAt` 是 `{lo,hi}` 毫秒；`expand` 返回 `occurredAt:{at}`、`seenAt` 是数字，`ref` 只认 `{start,end}`。适配器都按这个口径处理。
- `expand` 超过 `maxChars` 时会有 `truncated:true`；现在回执会写「原文后面还有，这次只回了前一段」，不把截断当全文。
- `compress.messageTimestamps` 在 1.1.x 默认是 `"inbound"`，消息前会多一行时间；不要时间行设 `false`，每条都带设 `true`。这是 trillion 的配置，dsh-fish 不会自动改。

## 验证

- `node --test`：4356 条全绿（309 个测试文件）。
- `doc-check`、`pack-check`、`build-client --check`、`build-map-html --check` 全过。

## 升级

```bash
dsh plugin --profile desktop add "@ssamurias/dsh-fish@1.3.2"
```

桌面版用 `--profile desktop`，网页版换成 `--profile web`；装之前先关应用。没有配置迁移，数据仍在 `~/.dsh-fish/`。
